// Read-only tools the reply agent can call. Every result is built from the catalog / FAQ
// data the old flow already used. Stock is a status only (in / out per branch): exact
// quantities never reach the model.
const {
  searchProducts,
  loadProducts,
  stockStatus,
  stockStatusText,
  normalize,
  parsePriceNumber,
  matchesRequiredCategory,
  queryWords
} = require('./rag');
const {
  applyAskedVariant,
  applyLinkedVariant,
  linkedVariantFor,
  namesVariant,
  productAsVariant,
  slugFromUrl,
  variantData
} = require('./productVariant');
const { modelNote } = require('./modelMatch');
const { CATEGORY_RULES } = require('./taxonomy');
const { POLICY_TOPICS, policySectionText, storeIntroLines } = require('./policyAnswers');
const { getVerifiedContact } = require('./storeContacts');
const { productForAgent, ragEngine, searchForAgent } = require('./knowledge');

const CATEGORY_IDS = CATEGORY_RULES.map(rule => rule.id);
const POLICY_IDS = POLICY_TOPICS.map(topic => topic.id);

const TOOLS = [
  {
    type: 'function',
    function: {
      name: 'search_products',
      description: 'Tìm sản phẩm trong danh mục của shop. Dùng khi khách hỏi về sản phẩm, giá, còn hàng, gợi ý mẫu, so sánh. Có thể gọi nhiều lần với điều kiện khác nhau. Kết quả gồm tên, hãng, giá, tình trạng hàng theo chi nhánh (không có số lượng), link.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Từ khóa tìm: tên/model/đặc điểm sản phẩm, ví dụ "MT-38", "micro không dây type-c", "đèn led quay phim". Có thể để trống nếu chỉ lọc theo loại/hãng.' },
          category: { type: 'string', enum: ['', ...CATEGORY_IDS], description: 'Loại sản phẩm nếu biết.' },
          include_brands: { type: 'array', items: { type: 'string' }, description: 'Chỉ lấy các hãng này.' },
          exclude_brands: { type: 'array', items: { type: 'string' }, description: 'Bỏ các hãng này (khách nói "ngoài/trừ/không lấy X").' },
          min_price: { type: 'number', description: 'Giá tối thiểu (VND).' },
          max_price: { type: 'number', description: 'Giá tối đa (VND), ví dụ 1000000 cho "dưới 1 triệu".' },
          in_stock: { type: 'string', enum: ['any', 'yes', 'hcm', 'hn'], description: 'Lọc còn hàng: yes = còn ở ít nhất một nơi, hcm / hn = còn ở chi nhánh đó.' },
          limit: { type: 'number', description: 'Số kết quả tối đa (1-10, mặc định 8).' }
        }
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'get_product',
      description: 'Xem chi tiết một sản phẩm (mô tả, thông số, biến thể, tình trạng hàng theo chi nhánh) bằng SKU hoặc link. Khách gửi link sản phẩm của shop thì gọi công cụ này với nguyên link khách gửi (giữ cả phần ?variant=).',
      parameters: {
        type: 'object',
        properties: {
          sku: { type: 'string' },
          url: { type: 'string' }
        }
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'get_policy',
      description: 'Lấy nguyên văn chính sách của shop. Dùng cho câu hỏi về VAT/hóa đơn, bảo hành, đổi trả, hoàn tiền, giao hàng, thanh toán, trả góp, đặt hàng.',
      parameters: {
        type: 'object',
        properties: { topic: { type: 'string', enum: POLICY_IDS } },
        required: ['topic']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'get_store_info',
      description: 'Lấy giới thiệu shop, địa chỉ, hotline, giờ làm việc của các chi nhánh (đã xác thực).',
      parameters: { type: 'object', properties: {} }
    }
  },
  {
    type: 'function',
    function: {
      name: 'handoff_to_staff',
      description: 'Báo nhân viên vào hỗ trợ cuộc chat này. Dùng khi khách muốn mua/chốt đơn, báo giá sỉ, gửi thông tin chuyển khoản/xuất hóa đơn, khiếu nại, hỏi đơn hàng, hoặc khi dữ liệu không đủ để trả lời chắc chắn.',
      parameters: {
        type: 'object',
        properties: { reason: { type: 'string', description: 'Lý do ngắn gọn cho nhân viên.' } },
        required: ['reason']
      }
    }
  }
];

function brandMatches(product, brand) {
  const b = normalize(brand);
  return b && normalize(`${product.vendor || ''} ${product.brand || ''} ${product.name || ''}`).includes(b);
}

function productUrl(product = {}) {
  return String(product.url || product.link || product.product_url || '').trim();
}

// The variant the customer means: the one their latest link selects, else the one the search
// words or their message name, else the one a link earlier in the chat selected. Without this
// a link to XM8 (33.300.000đ) was answered with the page's first price, XM2 (8.320.000đ).
function customerVariant(product, words = '', { customerText = '', earlierTexts = [] } = {}) {
  if (linkedVariantFor(product, customerText)) return applyLinkedVariant(product, customerText);
  for (const text of [words, customerText]) {
    if (text && namesVariant(product, text)) return applyAskedVariant(product, text);
  }
  const linked = [words, ...earlierTexts].find(text => linkedVariantFor(product, text));
  return linked ? applyLinkedVariant(product, linked) : applyAskedVariant(product, words);
}

// Every variant with its own price and stock, so the model never has to guess which version a
// price belongs to.
function variantLines(product = {}, max = 12) {
  const base = { ...product, name: product.base_product_name || product.name };
  const variants = variantData(product);
  if (variants.length < 2) return undefined;
  const lines = variants.slice(0, max).map(variant => {
    const price = parsePriceNumber(variant.price);
    return `${variant.title}: ${price ? `${Number(price).toLocaleString('vi-VN')}đ` : 'chưa có giá'}, ${stockStatusText(productAsVariant(base, variant))}`;
  });
  if (variants.length > max) lines.push(`... và ${variants.length - max} phiên bản khác`);
  return lines;
}

function productSummary(product = {}, { maxVariants = 8 } = {}) {
  const { status, hcm, hn } = stockStatus(product);
  const versions = variantLines(product, maxVariants);
  return {
    ...(versions ? {
      price_and_stock_are_for: product.selected_variant || product.asked_variants || 'phiên bản mặc định, khách CHƯA chọn phiên bản',
      all_versions: versions
    } : {}),
    sku: product.sku || '',
    name: product.name || product.title || '',
    brand: product.vendor || product.brand || '',
    price: parsePriceNumber(product.price || product.compare_at_price || '') || null,
    stock: stockStatusText(product),
    in_stock: status === 'in_stock' ? true : status === 'out_of_stock' ? false : null,
    in_stock_hcm: hcm ? hcm === 'in_stock' : null,
    in_stock_hn: hn ? hn === 'in_stock' : null,
    url: productUrl(product),
    about: String(product.ai_summary || product.description || '').replace(/\s+/g, ' ').trim().slice(0, 200)
  };
}

function stockOk(product, mode = 'any') {
  if (!mode || mode === 'any') return true;
  const s = stockStatus(product);
  if (mode === 'yes') return s.status === 'in_stock';
  if (mode === 'hcm') return s.hcm === 'in_stock';
  if (mode === 'hn') return s.hn === 'in_stock';
  return true;
}

// The search's kinds of goods behind the categories the agent may ask for.
const CATEGORY_TYPES = {
  gimbal: ['gimbal'], tripod: ['tripod', 'selfie_stick'], headphones: ['headphone', 'intercom'], microphone: ['mic'], webcam: ['webcam'], light: ['light', 'flash'],
  lens: ['lens', 'phone_lens'], filter: ['filter'], monitor: ['monitor', 'selfie_monitor'], bag: ['bag'], fog_machine: ['fog'], livestream: ['switcher', 'mixer', 'wireless_video']
};
const MATCH_LABELS = {
  exact: 'đúng mẫu tìm', variant: 'bản khác của mẫu tìm, không phải đúng bản đó', near: 'KHÔNG phải mẫu tìm, chỉ gần giống', category: 'cùng loại hàng đang tìm'
};

// RAG_ENGINE=v2: the same search and page facts as the main reply flow (src/knowledge).
function searchKnowledge(args = {}, sourceKey = '', customer = {}) {
  const query = String(args.query || '').trim();
  const { items, total } = searchForAgent({
    query, sourceKey,
    include: (args.include_brands || []).filter(Boolean),
    exclude: (args.exclude_brands || []).filter(Boolean),
    maxPrice: Number(args.max_price) || 0,
    minPrice: Number(args.min_price) || 0,
    types: CATEGORY_TYPES[args.category] || [],
    stockOk: product => stockOk(product, args.in_stock),
    limit: Math.max(1, Math.min(Number(args.limit) || 8, 10))
  });
  return {
    total_found: total,
    brands_in_results: [...new Set(items.map(item => item.doc.row.vendor || item.doc.row.brand).filter(Boolean))].slice(0, 15),
    products: items.map(item => ({
      match: item.note || MATCH_LABELS[item.kind] || MATCH_LABELS.near,
      ...productSummary(customerVariant(item.doc.row, query, customer))
    }))
  };
}

function findKnowledge(args = {}, sourceKey = '', customer = {}) {
  const found = productForAgent({ sku: args.sku, url: args.url, question: customer.customerText || '', sourceKey });
  if (!found) return { found: false };
  return {
    found: true,
    ...productSummary(customerVariant(found.row, String(args.url || ''), customer), { maxVariants: 20 }),
    description: found.facts || 'Trang sản phẩm không có mô tả.'
  };
}

function searchCatalog(args = {}, sourceKey = '', customer = {}) {
  if (ragEngine() === 'v2') return searchKnowledge(args, sourceKey, customer);
  const query = String(args.query || '').trim();
  const category = CATEGORY_IDS.includes(args.category) ? args.category : '';
  const include = (args.include_brands || []).filter(Boolean);
  const exclude = (args.exclude_brands || []).filter(Boolean);
  const limit = Math.max(1, Math.min(Number(args.limit) || 8, 10));
  // Brands to include are part of what to look for; excluded brands must not steer the search.
  const searchText = [query, ...include].filter(Boolean).join(' ');
  let pool = searchText ? searchProducts(searchText, 80, { sourceKey }) : [];
  if (!pool.length) {
    const words = queryWords(query);
    pool = loadProducts({ sourceKey }).filter(p => !words.length
      || words.some(w => normalize(`${p.name || ''} ${p.vendor || ''}`).includes(w)));
  }
  const filtered = pool.filter(p => (!category || matchesRequiredCategory(p, category))
    && (!include.length || include.some(b => brandMatches(p, b)))
    && !exclude.some(b => brandMatches(p, b))
    && (!args.max_price || (parsePriceNumber(p.price) || Infinity) <= Number(args.max_price))
    && (!args.min_price || (parsePriceNumber(p.price) || 0) >= Number(args.min_price))
    && stockOk(p, args.in_stock));
  const seen = new Set();
  const unique = filtered.filter(p => {
    const key = productUrl(p) || p.sku || p.name;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  // In-stock first, keep search relevance otherwise.
  unique.sort((a, b) => (stockStatus(b).status === 'in_stock') - (stockStatus(a).status === 'in_stock'));
  const brands = [...new Set(unique.map(p => p.vendor || p.brand).filter(Boolean))].slice(0, 15);
  return { total_found: unique.length, brands_in_results: brands, products: unique.slice(0, limit).map(product => {
    const names = [product.name || product.title || '', ...variantData(product).map(variant => variant.title)];
    return { ...modelNote(query, names), ...productSummary(customerVariant(product, query, customer)) };
  }) };
}

function findProduct(args = {}, sourceKey = '', customer = {}) {
  if (ragEngine() === 'v2') return findKnowledge(args, sourceKey, customer);
  const sku = normalize(args.sku || '');
  // By page, not by exact link: links from chat carry ?variant= and tracking parameters.
  const slug = slugFromUrl(args.url);
  const product = loadProducts({ sourceKey }).find(p => (sku && normalize(p.sku || '') === sku)
    || (slug && slugFromUrl(productUrl(p)) === slug));
  if (!product) return { found: false };
  return {
    found: true,
    ...productSummary(customerVariant(product, String(args.url || ''), customer), { maxVariants: 20 }),
    description: String(product.description || '').replace(/\s+/g, ' ').trim().slice(0, 1800)
  };
}

function storeInfo(sourceKey = '') {
  const contact = getVerifiedContact(sourceKey);
  return {
    intro: storeIntroLines(sourceKey).join(' '),
    // Branch addresses, hotlines and opening hours, verbatim from the FAQ contact section.
    contact_lines: (contact?.entries || []).map(e => e.text).filter(Boolean)
  };
}

// Runs one tool call. `state` collects products shown to the model (allowed links) and handoff.
function runTool(name, args = {}, { sourceKey = '', state, customer = {} }) {
  switch (name) {
    case 'search_products': {
      const result = searchCatalog(args, sourceKey, customer);
      result.products.forEach(p => state.products.set(p.url || p.sku, p));
      return result;
    }
    case 'get_product': {
      const result = findProduct(args, sourceKey, customer);
      if (result.found) state.products.set(result.url || result.sku, result);
      return result;
    }
    case 'get_policy': {
      const text = policySectionText(sourceKey, args.topic);
      state.policies.add(args.topic);
      return text ? { topic: args.topic, text } : { topic: args.topic, text: '', note: 'Dữ liệu chưa có mục chính sách này.' };
    }
    case 'get_store_info':
      state.usedStoreInfo = true;
      return storeInfo(sourceKey);
    case 'handoff_to_staff':
      state.handoff = { needed: true, reason: String(args.reason || 'AI agent chuyển nhân viên').slice(0, 200) };
      return { ok: true, note: 'Đã báo nhân viên. Nói với khách là nhân viên sẽ hỗ trợ, không hứa thời gian cụ thể.' };
    default:
      return { error: `unknown tool ${name}` };
  }
}

module.exports = { TOOLS, runTool, searchCatalog, findProduct, storeInfo };
