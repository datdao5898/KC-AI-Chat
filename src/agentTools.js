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
const { applyAskedVariant } = require('./productVariant');
const { CATEGORY_RULES } = require('./taxonomy');
const { POLICY_TOPICS, policySectionText, storeIntroLines } = require('./policyAnswers');
const { getVerifiedContact } = require('./storeContacts');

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
      description: 'Xem chi tiết một sản phẩm (mô tả, thông số, biến thể, tình trạng hàng theo chi nhánh) bằng SKU hoặc link lấy từ search_products.',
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

function productSummary(product = {}) {
  const { status, hcm, hn } = stockStatus(product);
  return {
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

function searchCatalog(args = {}, sourceKey = '') {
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
  return { total_found: unique.length, brands_in_results: brands, products: unique.slice(0, limit).map(product => productSummary(applyAskedVariant(product, query))) };
}

function findProduct(args = {}, sourceKey = '') {
  const sku = normalize(args.sku || '');
  const url = String(args.url || '').trim().replace(/\/+$/, '');
  const product = loadProducts({ sourceKey }).find(p => (sku && normalize(p.sku || '') === sku)
    || (url && productUrl(p).replace(/\/+$/, '') === url));
  if (!product) return { found: false };
  return {
    found: true,
    ...productSummary(applyAskedVariant(product)),
    variants: String(product.variants || '').slice(0, 800),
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
function runTool(name, args = {}, { sourceKey = '', state }) {
  switch (name) {
    case 'search_products': {
      const result = searchCatalog(args, sourceKey);
      result.products.forEach(p => state.products.set(p.url || p.sku, p));
      return result;
    }
    case 'get_product': {
      const result = findProduct(args, sourceKey);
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
