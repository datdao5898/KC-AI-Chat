// Writes what was found as the text the answering AI reads, and puts the same text on each product,
// so the reply judge checks the answer against exactly what it was written from.
const { deviceName } = require('./devices');
const { productEvidence } = require('./evidence');
const { LABELS, priceRange } = require('./retrieve');

const money = value => `${Number(value).toLocaleString('vi-VN')}đ`;

function priceLabel(row = {}) {
  const { parsePriceNumber } = require('../rag');
  const price = parsePriceNumber(row.price || row.compare_at_price || row.gia || '');
  return price ? money(price) : 'chưa có giá, nhân viên báo';
}

function stockLabel(row = {}) {
  const { stockStatus } = require('../rag');
  const { status, hcm, hn } = stockStatus(row);
  const label = value => (value === 'in_stock' ? 'còn hàng' : value === 'out_of_stock' ? 'hết hàng' : '');
  const branches = [hcm ? `HCM ${label(hcm)}` : '', hn ? `Hà Nội ${label(hn)}` : ''].filter(Boolean).join(', ');
  return [label(status), branches ? `(${branches})` : ''].filter(Boolean).join(' ') || 'chưa rõ còn hàng không, nhân viên kiểm tra';
}

// Every version sold on the page with its own price and stock.
function versionLines(row = {}, max = 10) {
  const { variantData, productAsVariant } = require('../productVariant');
  const base = { ...row, name: row.base_product_name || row.name };
  const versions = variantData(row);
  if (versions.length < 2) return [];
  const lines = versions.slice(0, max).map(version => `${version.title}: ${priceLabel({ price: version.price })}, ${stockLabel(productAsVariant(base, version))}`);
  if (versions.length > max) lines.push(`và ${versions.length - max} bản khác`);
  return lines;
}

// The version the customer means: by their link, else by name, else by a link earlier in the chat.
function customerVersion(row, text = '', earlierTexts = []) {
  const { applyAskedVariant, applyLinkedVariant, linkedVariantFor, namesVariant } = require('../productVariant');
  if (linkedVariantFor(row, text)) return applyLinkedVariant(row, text);
  if (namesVariant(row, text)) return applyAskedVariant(row, text);
  const linked = earlierTexts.find(item => linkedVariantFor(row, item));
  return linked ? applyLinkedVariant(row, linked) : applyAskedVariant(row, text);
}

// Prices and stock states the text for the AI mentions, for the reply validator.
function statedFacts(row, doc, depth) {
  const { parsePriceNumber, stockStatus } = require('../rag');
  const { variantData, productAsVariant } = require('../productVariant');
  const base = { ...doc.row, name: doc.row.base_product_name || doc.row.name };
  const versions = depth === 'full' ? variantData(doc.row).map(version => productAsVariant(base, version)) : [];
  const { min, max } = priceRange(doc);
  const prices = [row, ...versions].flatMap(item => [item.price, item.compare_at_price, item.gia]).map(value => parsePriceNumber(value || '')).concat(min, max);
  const states = [row, ...versions].flatMap(item => { const { status, hcm, hn } = stockStatus(item); return [status, hcm, hn]; });
  return { evidence_prices: [...new Set(prices.filter(value => value > 0))], evidence_stock: [...new Set(states.filter(Boolean))] };
}

const clip = (text, max) => (text.length <= max ? text : `${text.slice(0, max).replace(/\s+\S*$/, '')} …`);

function productText(item, reading, { depth, maxChars, text, earlierTexts }) {
  const { doc, note } = item;
  const row = customerVersion(doc.row, text, earlierTexts);
  const chosen = row.selected_variant || row.asked_variants || '';
  const evidence = productEvidence(doc.row, reading, { doc, depth, maxChars });
  const head = [
    row.name || row.title || row.sku,
    row.vendor || row.brand ? `Hãng: ${row.vendor || row.brand}` : '',
    `Giá: ${priceLabel(row)}`,
    `Tình trạng: ${stockLabel(row)}`,
    `Link: ${row.url || row.link || row.product_url || 'chưa có'}`
  ].filter(Boolean).join(' | ');
  const lines = [];
  if (note) lines.push(`Lưu ý: ${note}.`);
  if (chosen) lines.push(`Giá và tình trạng trên là của bản khách chọn: ${clip(String(chosen), 160)}.`);
  if (depth === 'full') {
    const versions = versionLines(doc.row);
    if (versions.length) lines.push(`Các bản bán trên trang này${chosen ? '' : ' (khách chưa chọn bản; giá ở trên là của bản mặc định)'}: ${versions.join('; ')}.`);
    if (evidence.lines.length) lines.push(`Trang sản phẩm ghi về điều khách hỏi:\n${evidence.lines.map(line => `  - ${line}`).join('\n')}`);
    if (evidence.specs.length) lines.push(`Thông số khác: ${evidence.specs.join('; ')}.`);
    evidence.compat.forEach(answer => lines.push(`Tương thích: ${answer.text}`));
    if (evidence.missing.length) lines.push(`Trang sản phẩm KHÔNG ghi: ${evidence.missing.join(', ')}. Không đoán; nói để nhân viên kiểm tra.`);
  } else {
    const { min, max } = priceRange(doc);
    if (!chosen && min && max > min * 1.02) lines.push(`Trang có nhiều bản, giá từ ${money(min)} đến ${money(max)}.`);
    const facts = [...evidence.lines, ...evidence.specs];
    if (facts.length) lines.push(`Trang sản phẩm ghi: ${clip(facts.join('; '), 330)}`);
  }
  return { row, head, lines };
}

// What to do with what was found.
function guidance(found) {
  const { reason, reading, items } = found;
  const codes = (reading.unknown || []).filter(item => item.kind === 'code').map(item => item.text.toUpperCase());
  const foreign = (reading.brands || []).filter(brand => !brand.sold).map(brand => brand.label);
  const types = [...new Set((reading.wanted || []).map(item => LABELS[item.type] || item.type))].join(', ');
  switch (reason) {
    case 'linked':
    case 'exact':
      return 'Trả lời theo đúng sản phẩm khách hỏi ở phần ĐÚNG MẪU.';
    case 'other_version':
      return 'Shop chỉ có bản khác của mẫu khách nêu. Nói rõ khác ở điểm nào, không nói đây là đúng mẫu khách hỏi.';
    case 'model_not_found':
      return `Danh mục KHÔNG có ${codes.length ? `mẫu ${codes.join(', ')}` : 'đúng mẫu khách hỏi'}. Nói hiện chưa thấy mẫu này trong danh mục và đã nhờ nhân viên kiểm tra. Có thể gợi ý mẫu bên dưới, phải nói rõ là mẫu khác.`;
    case 'brand_not_sold':
      return `Shop không có hàng ${foreign.join(', ') || 'hãng khách hỏi'}. Nói rõ điều đó; có thể gợi ý mẫu của hãng khác bên dưới nếu hợp nhu cầu.`;
    case 'alternatives':
      return 'Khách muốn xem mẫu khác với mẫu đang nói. Gợi ý 2–4 mẫu hợp nhất bên dưới kèm giá và link.';
    case 'category':
      return `Khách cần ${types || 'loại hàng này'}, chưa nêu mẫu cụ thể. Gợi ý 2–4 mẫu hợp nhất bên dưới kèm giá và link, nêu ngắn vì sao hợp; hỏi thêm nhu cầu nếu còn thiếu.`;
    case 'compare':
      return 'Khách đang chọn giữa các sản phẩm đã nói tới trong cuộc chat (bên dưới). Đọc lịch sử để biết đúng những mẫu nào, trả lời thẳng nên chọn mẫu nào theo nhu cầu khách, kèm 2–3 điểm khác nhau lấy từ dữ liệu. Không giới thiệu mẫu ngoài danh sách.';
    case 'discussed':
      return 'Tin nhắn mới không nêu tên sản phẩm. Bên dưới là sản phẩm đang được nói tới trong cuộc chat: đọc lịch sử để chắc khách hỏi về nó rồi trả lời đúng câu hỏi. Không giới thiệu lại, không liệt kê mẫu khác khi khách không hỏi.';
    case 'needs_context':
      return 'Tin nhắn không nêu sản phẩm nào và chưa có sản phẩm nào chắc chắn trong cuộc chat. Câu hỏi cần biết sản phẩm (giá, còn hàng, thông số) thì hỏi lại tên mẫu hoặc xin link, một câu ngắn. Không cần biết sản phẩm (chính sách, giao hàng, hóa đơn, hẹn giờ…) thì trả lời thẳng ý khách. Nếu lịch sử cho thấy nhân viên đang bàn dở đơn hàng, báo giá hoặc lỗi máy với khách thì KHÔNG hỏi lại tên mẫu hay thông tin khách đã gửi: ghi nhận đúng yêu cầu mới và nói nhân viên đang phụ trách sẽ phản hồi. Không đoán sản phẩm.';
    case 'not_found':
      return `Danh mục không có sản phẩm khớp${types ? ` (${types})` : ''}. Nói chưa thấy trong danh mục và đã nhờ nhân viên kiểm tra, không giới thiệu hàng không liên quan.`;
    default:
      return items.length ? '' : 'Tin nhắn này không hỏi sản phẩm. Trả lời đúng ý khách theo lịch sử, chính sách; không giới thiệu hay liệt kê sản phẩm.';
  }
}

const NAMED = new Set(['exact', 'discussed']);

// { text, products }: `products` are catalog rows (price and stock of the version asked for) with
// `evidence`, `match_type`, `match_note`.
function presentFound(found, { text = '', earlierTexts = [], maxChars = 5200 } = {}) {
  const { reading, items, group } = found;
  const named = items.filter(item => NAMED.has(item.kind));
  const others = items.filter(item => !NAMED.has(item.kind));
  const products = [];
  const sections = [];
  let used = 0;
  let number = 0;
  const show = (item, options) => {
    if (used > maxChars) return '';
    const { row, head, lines } = productText(item, reading, { ...options, text, earlierTexts });
    const evidence = lines.join('\n');
    products.push({ ...row, score: Number((item.score || 0).toFixed(3)), match_type: item.kind === 'related' ? 'near' : item.kind, match_note: item.note || '', evidence, ...statedFacts(row, item.doc, options.depth) });
    const block = `${++number}. ${head}${evidence ? `\n${evidence}` : ''}`;
    used += block.length;
    return block;
  };
  const full = Math.min(named.length, named.length > 3 ? 2 : 3);
  const mains = named.map((item, n) => show(item, n < full ? { depth: 'full', maxChars: full === 1 ? 1900 : 1200 } : { depth: 'brief' })).filter(Boolean);
  if (mains.length) sections.push(`${found.kind === 'discussed' ? `SẢN PHẨM ĐANG NÓI TỚI trong cuộc chat${group?.old ? ' (khách hỏi từ mấy hôm trước, chưa chắc còn đúng ý)' : ''}` : 'ĐÚNG MẪU khách hỏi'}:\n${mains.join('\n')}`);
  const room = mains.length ? 4 : 8;
  const rest = others.slice(0, room).map((item, n) => show(item, !mains.length && n === 0 && item.kind !== 'category' ? { depth: 'full', maxChars: 900 } : { depth: 'brief' })).filter(Boolean);
  if (rest.length) {
    const title = found.reason === 'category' || found.reason === 'alternatives' ? 'SẢN PHẨM PHÙ HỢP trong danh mục'
      : mains.length ? 'SẢN PHẨM KHÁC (không phải mẫu khách hỏi)' : 'KHÔNG PHẢI MẪU KHÁCH HỎI (chỉ để gợi ý)';
    sections.push(`${title}:\n${rest.join('\n')}`);
  }
  // Not about goods, but the chat was: one line, so "đơn hàng", "cái này" can be understood.
  if (!items.length && group) {
    const names = group.docs.slice(0, 2).map(doc => `${doc.row.name} | Giá: ${priceLabel(doc.row)} | Tình trạng: ${stockLabel(doc.row)} | Link: ${doc.row.url}`);
    sections.push(`Sản phẩm nhắc tới trước đó (chỉ dùng nếu khách đang nói về nó): ${names.join('; ')}`);
    group.docs.slice(0, 2).forEach(doc => products.push({ ...doc.row, score: 0, match_type: 'background', match_note: '', evidence: '', ...statedFacts(doc.row, doc, 'brief') }));
  }
  const devices = found.reading.devicesFrom === 'chat' ? `Thiết bị khách đã nói trước đó: ${found.reading.devices.map(deviceName).join(', ')}.` : '';
  const links = found.otherSites?.length ? `Khách gửi link ngoài website của shop (${found.otherSites.slice(0, 2).join(', ')}): không mở được link này, không đoán trong đó có gì; cần xem thì nói nhờ nhân viên xem.` : '';
  return { text: [guidance(found), links, devices, ...sections].filter(Boolean).join('\n\n'), products };
}

module.exports = { customerVersion, guidance, presentFound, priceLabel, stockLabel, versionLines };
