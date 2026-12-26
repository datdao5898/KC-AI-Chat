const fs = require('fs');
const { sapoStockStatus } = require('./sapoStock');
const path = require('path');
const { applyAskedVariant, isUnaskedAddon, variantPriceText } = require('./productVariant');
const {
  DATA_DIR,
  SOURCES_DIR,
  getSourceCandidates,
  readFirstExistingText,
  readSourceConfig
} = require('./sourceRegistry');

const STOPWORDS = new Set([
  'anh', 'chi', 'em', 'ban', 'minh', 'toi', 'cho', 'can', 'tim', 'mua', 'gia', 'bao', 'nhieu',
  'duoi', 'tren', 'san', 'pham', 'hang', 'link', 'gui', 'kem', 'xem', 'tham', 'khao', 'muon', 'tu',
  'van', 'giup', 'voi', 'co', 'khong', 'nay', 'do', 'la', 'cai', 'mot', 'cac', 'va', 'hoac', 'chiec',
  'sp', 'shop', 'kingcom', 'hien', 'tai', 'trong', 'he', 'thong', 'du', 'lieu', 'chua', 'khop',
  'chinh', 'xac', 'model', 'ma', 'thi', 'sao', 'vay',
  'please', 'pls', 'i', 'im', 'i-m', 'am', 'looking', 'look', 'for', 'need', 'want', 'to', 'buy',
  'one', 'a', 'an', 'the', 'of', 'with', 'me', 'my', 'your', 'you'
]);

const IDENTITY_STOPWORDS = new Set([
  ...STOPWORDS,
  'dang', 'ban', 'gi', 'nao', 'mau', 'loai', 'dong', 'hang', 'con', 'stock', 'thi', 'sao',
  'den', 'led', 'light', 'ring', 'rgb', 'tube', 'video', 'fill',
  'mic', 'micro', 'microphone', 'thu', 'am',
  'tripod', 'chan', 'may', 'gia', 'do',
  'lens', 'ong', 'kinh', 'camera', 'filter', 'gimbal', 'tui', 'bag'
]);

const ACCESSORY_WORDS = new Set([
  'dung', 'dich', 'binh', 'chua', 'case', 'bag', 'tui', 'cap', 'nap',
  'cable', 'adapter', 'mount', 'holder', 'clip', 'cover', 'protector',
  'battery', 'pin', 'charger', 'sac', 'remote', 'filter'
]);

const QUERY_UTILITY_WORDS = new Set([
  'thong', 'so', 'ky', 'thuat', 'chi', 'tiet', 'cau', 'hinh',
  'huong', 'dan', 'cach', 'su', 'dung', 'ket', 'noi', 'setup',
  'manual', 'guide', 'spec', 'specs', 'specification', 'specifications',
  'link', 'mua', 'gia', 'bao', 'nhieu'
]);

function parseCsvText(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  const input = String(text || '');

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (quoted) {
      if (ch === '"' && input[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') {
        quoted = false;
      } else {
        cell += ch;
      }
      continue;
    }

    if (ch === '"') {
      quoted = true;
    } else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\n') {
      row.push(cell);
      if (row.some(value => String(value || '').trim() !== '')) rows.push(row);
      row = [];
      cell = '';
    } else if (ch !== '\r') {
      cell += ch;
    }
  }

  row.push(cell);
  if (row.some(value => String(value || '').trim() !== '')) rows.push(row);
  return rows;
}

function normalize(s) {
  return String(s || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[đĐ]/g, 'd')
    .replace(/[^a-z0-9\s\-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeAccent(s) {
  return String(s || '')
    .toLowerCase()
    .normalize('NFC')
    .replace(/[^\p{L}0-9\s\-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// Shorthand customers type that is not a product model: "ip18prm", "16 pro max", "len 2x".
// "18prm" read as a model code found no product ("Telesin 18PRM is not in our catalog").
const IPHONE_SUFFIX = { prm: 'pro max', promax: 'pro max', pm: 'pro max', 'pro max': 'pro max', pro: 'pro', plus: 'plus', pl: 'plus', mini: 'mini', max: 'max' };
function expandCustomerShorthand(text) {
  const raw = String(text || '');
  if (!raw) return raw;
  const suffix = s => IPHONE_SUFFIX[String(s || '').toLowerCase().replace(/\s+/g, ' ')] || '';
  return raw
    // "ip18prm", "iphone 16pm", "ip 15 pro max", "ip13"
    .replace(/\b(?:ip|iphone|ifone)\s*(\d{1,2})\s*(pro\s*max|promax|prm|pm|pro|plus|pl|mini|max)?\b/gi,
      (m, n, sfx) => `iphone ${n}${sfx ? ` ${suffix(sfx)}` : ''}`)
    // "18prm", "15promax" without "ip": only the unambiguous Pro Max forms ("12pm" may be a time).
    .replace(/\b(1[1-9])\s*(prm|promax)\b/gi, (m, n) => `iphone ${n} pro max`)
    // "len 2x", "len macro": lens written without the s ("lên" keeps its accent and is not touched).
    .replace(/\blen\b(?=\s*(?:\d+(?:[.,]\d+)?\s*x\b|macro|tele|wide|fisheye|anamorphic|chan dung|góc rộng|chân dung))/gi, 'lens')
    .replace(/(\b(?:\d+(?:[.,]\d+)?x|macro|tele|wide|fisheye)\s+)len\b/gi, '$1lens');
}

function queryWords(query) {
  return normalize(expandCustomerShorthand(query))
    .split(/\s+/)
    .filter(w => w.length > 1 && !STOPWORDS.has(w));
}

function significantQueryWords(query) {
  return queryWords(query)
    .filter(w => w.length >= 3 || /[a-z]+\d|\d+[a-z]+/i.test(w))
    .filter(w => !IDENTITY_STOPWORDS.has(w))
    .filter(w => !QUERY_UTILITY_WORDS.has(w));
}

function queryLooksForMainProduct(queryWordsList) {
  if (!queryWordsList.length) return false;
  return !queryWordsList.some(word => ACCESSORY_WORDS.has(word));
}

function accentQueryWords(query) {
  return normalizeAccent(query)
    .split(/\s+/)
    .filter(w => w.length > 1 && !STOPWORDS.has(normalize(w)));
}

function hasAccentWord(text, word) {
  return new RegExp(`(^|\\s)${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=\\s|$)`, 'i').test(text);
}

function hasAnyWord(text, words) {
  return words.some(word => hasAccentWord(text, word));
}

function isTrueLightProduct({ nameNorm, nameAccent }) {
  const accessoryName = /\b(tai nghe|headphone|headset|microphone|micro|mic|audio interface|adapter|tui|bag|case|pin|battery|cap|cable|sac|charger|chan den|light stand|stand|diffuser|softbox|op tan sang|tan sang)\b/i.test(nameNorm);
  const explicitLightName = /\b(led light|video light|fill light|ring light|tube light|panel light|den led|monolight|mono light|led panel|video panel)\b/i.test(nameNorm)
    || hasAccentWord(nameAccent, 'đèn');
  return explicitLightName && (!accessoryName || /\b(led light|video light|fill light|ring light|tube light|panel light|monolight|mono light|led panel|video panel)\b/i.test(nameNorm));
}

function isLensAccessory({ nameNorm, nameAccent }) {
  return /\b(adapter|mount adapter|cleaning|kit|cap|hood|filter|bag|case|converter|support|holder|cloth|wrap|protector|cover)\b/i.test(nameNorm)
    || /\b(khan|bao ve|nap|gia do|thanh ho tro|tui dung|lam sach|thoi khi|chuyen doi)\b/i.test(nameNorm)
    || hasAnyWord(nameAccent, ['ngàm', 'ngoàm']);
}

function isTrueLensProduct({ nameNorm, nameAccent }) {
  const looksLens = /\blens\b/i.test(nameNorm)
    || nameNorm.includes('ong kinh')
    || nameAccent.includes('ống kính');
  return looksLens && !isLensAccessory({ nameNorm, nameAccent });
}

function isMobileOrActionLensProduct({ nameNorm, descNorm = '' }) {
  const text = `${nameNorm} ${descNorm}`;
  return /\b(smartphone|dien thoai|iphone|android|osmo pocket|dji pocket|action camera)\b/i.test(text);
}

function isLandscapeLensCandidate({ nameNorm, descNorm = '' }) {
  const text = `${nameNorm} ${descNorm}`;
  return /\b(phong canh|landscape|goc rong|wide angle|ultra wide|sieu rong|kien truc|thien van|cityscape)\b/i.test(text)
    || /\b(?:9|10|11|12|13|14|15|16|17|18|19|20|21|22|23|24|25|26|27|28|30|32|35)\s*mm\b/i.test(nameNorm);
}

function parsePriceNumber(v) {
  const raw = String(v || '').trim();
  if (!raw) return 0;
  const cleaned = raw.replace(/[^\d.,-]/g, '');
  let normalized = '';

  if (/^-?\d+[.,]\d{1,2}$/.test(cleaned)) {
    normalized = cleaned.replace(',', '.');
  } else if (/^-?\d{1,3}(?:[.,]\d{3})+[.,]\d{1,2}$/.test(cleaned)) {
    normalized = cleaned.replace(/[.,]\d{1,2}$/, '').replace(/[.,]/g, '');
  } else {
    normalized = cleaned.replace(/[^\d-]/g, '');
  }

  const n = Number(normalized);
  return Number.isFinite(n) ? n : 0;
}

function extractMaxPrice(query) {
  const norm = normalize(query);
  const m1 = norm.match(/(?:duoi|toi da|max|nho hon|be hon)\s*(\d+(?:[\.,]\d+)?)\s*(trieu|tr|m|k|nghin|ngan)?/);
  const m2 = norm.match(/(\d+(?:[\.,]\d+)?)\s*(trieu|tr|m|k|nghin|ngan)\s*(?:tro xuong|do lai|do ve|quay dau)/);
  const m = m1 || m2;
  if (!m) return null;
  const val = Number(m[1].replace(',', '.'));
  const unit = m[2] || '';
  if (['trieu', 'tr', 'm'].includes(unit)) return Math.round(val * 1000000);
  if (['k', 'nghin', 'ngan'].includes(unit)) return Math.round(val * 1000);
  return val > 10000 ? Math.round(val) : Math.round(val * 1000000);
}

const FILE_ROWS_CACHE = new Map();

function fileRows(file) {
  if (!fs.existsSync(file)) {
    FILE_ROWS_CACHE.delete(file);
    return [];
  }
  const stat = fs.statSync(file);
  const cached = FILE_ROWS_CACHE.get(file);
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
    return cached.rows;
  }
  const rows = parseCsvText(fs.readFileSync(file, 'utf8'));
  if (rows.length < 2) return [];
  const headers = rows[0].map(h => h.trim());
  const normalizedRows = rows.slice(1).map(vals => {
    const obj = {};
    headers.forEach((h, i) => { obj[h] = vals[i] || ''; });
    return normalizeProductRow(obj);
  });
  FILE_ROWS_CACHE.set(file, { mtimeMs: stat.mtimeMs, size: stat.size, rows: normalizedRows });
  return normalizedRows;
}

function firstValue(row, keys = []) {
  for (const key of keys) {
    const value = row[key];
    if (value !== undefined && value !== null && String(value).trim() !== '') {
      return String(value).trim();
    }
  }
  return '';
}

function normalizeProductRow(row = {}) {
  const normalized = { ...row };

  normalized.sku = firstValue(row, ['sku', 'SKU', 'Mã SKU', 'Ma SKU', 'Mã sản phẩm', 'Ma san pham', 'Mã', 'Ma']) || normalized.sku || '';
  normalized.name = firstValue(row, ['name', 'Name', 'title', 'Title', 'Tên sản phẩm', 'Ten san pham', 'Tên', 'Ten']) || normalized.name || normalized.title || '';
  normalized.title = normalized.title || normalized.name || '';
  normalized.vendor = firstValue(row, ['vendor', 'Vendor', 'brand', 'Brand', 'Thương hiệu', 'Thuong hieu', 'Hãng', 'Hang']) || normalized.vendor || normalized.brand || '';
  normalized.brand = normalized.brand || normalized.vendor || '';
  normalized.price = firstValue(row, ['price', 'Price', 'gia', 'Giá', 'Gia', 'Giá bán', 'Gia ban']) || normalized.price || normalized.gia || '';
  normalized.gia = normalized.gia || normalized.price || '';
  normalized.url = firstValue(row, ['url', 'URL', 'link', 'Link', 'product_url', 'Product URL', 'Đường dẫn', 'Duong dan']) || normalized.url || normalized.link || normalized.product_url || '';
  normalized.link = normalized.link || normalized.url || '';
  normalized.product_url = normalized.product_url || normalized.url || '';
  normalized.description = firstValue(row, ['description', 'Description', 'Mô tả sản phẩm', 'Mo ta san pham', 'Mô tả', 'Mo ta', 'content', 'Content', 'details', 'Details']) || normalized.description || normalized.content || normalized.details || '';
  normalized.tags = firstValue(row, ['tags', 'Tags', 'tag', 'Tag', 'Danh mục', 'Danh muc', 'Loại', 'Loai']) || normalized.tags || '';
  normalized.stock = firstValue(row, ['stock', 'Stock', 'Kho', 'Tồn kho', 'Ton kho']) || normalized.stock || '';

  const normalizedDescription = firstValue(row, ['description', 'Description', 'description_text', 'Description Text', 'content', 'Content', 'details', 'Details']) || normalized.description || '';
  normalized.ai_summary = firstValue(row, ['ai_summary', 'AI Summary', 'AI_SUMMARY', 'summary', 'Summary', 'Tom tat AI']) || normalized.ai_summary || normalized.summary || '';
  normalized.description = [normalizedDescription, normalized.ai_summary]
    .filter(Boolean)
    .join('\n')
    .trim();
  normalized.inventory_quantity = firstValue(row, ['inventory_quantity', 'Inventory Quantity', 'inventory', 'Inventory', 'So luong ton']) || normalized.inventory_quantity || normalized.inventory || '';
  normalized.stock_hcm = firstValue(row, ['stock_hcm', 'Stock HCM', 'stock_hcm_quantity', 'Ton HCM']) || normalized.stock_hcm || normalized.stock_hcm_quantity || '';
  normalized.stock_hn = firstValue(row, ['stock_hn', 'Stock HN', 'stock_hn_quantity', 'Ton HN']) || normalized.stock_hn || normalized.stock_hn_quantity || '';
  normalized.stock_total = firstValue(row, ['stock_total', 'Stock Total', 'total_stock', 'Tong ton']) || normalized.stock_total || normalized.total_stock || '';
  normalized.availability = firstValue(row, ['availability', 'Availability', 'available', 'Available', 'Trang thai']) || normalized.availability || normalized.available || '';
  normalized.stock = normalized.stock || normalized.stock_total || normalized.inventory_quantity || '';

  return normalized;
}

function dedupeProducts(products) {
  const seen = new Set();
  const out = [];
  for (const p of products) {
    const key = normalize([p.sku, p.url || p.link || p.product_url || '', p.name || p.title || ''].join('|'));
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(p);
  }
  return out;
}

// Catalog used for the "common" source and messages without a source (admin stats, search).
const DEFAULT_CATALOG_SOURCE = String(process.env.DEFAULT_CATALOG_SOURCE || 'website/kingcom').trim();

const BRANDS_CACHE = new WeakMap();

function getKnownProductBrands() {
  const rows = fileRows(path.join(DATA_DIR, 'products.csv'));
  if (!BRANDS_CACHE.has(rows)) {
    BRANDS_CACHE.set(rows, [...new Set(rows.map(p => normalize(p.vendor || p.brand || '')).filter(Boolean))]);
  }
  return BRANDS_CACHE.get(rows);
}

// "2c", "20sp", "3cai", "2pcs" usually mean a quantity ("2 chiếc"), not a model code.
// Some real models look the same (Nanlite PavoTube II 6C, Alien 150C), so such a token
// stays a model code only when a catalog product actually carries it.
const QUANTITY_TOKEN = /^\d{1,3}(c|cai|chiec|sp|bo|cap|pcs|con|cay)$/i;
const CATALOG_CODES_CACHE = new WeakMap();

function catalogModelCodeSet(rows) {
  if (!Array.isArray(rows)) return new Set();
  if (!CATALOG_CODES_CACHE.has(rows)) {
    const codes = new Set();
    for (const p of rows) {
      const { hard, soft } = modelCodes(`${p.name || p.title || ''} ${p.sku || ''}`);
      hard.forEach(code => codes.add(code));
      soft.forEach(code => codes.add(code));
    }
    CATALOG_CODES_CACHE.set(rows, codes);
  }
  return CATALOG_CODES_CACHE.get(rows);
}

function isQuantityToken(token, products = null) {
  const compact = compactCode(token);
  if (!QUANTITY_TOKEN.test(compact)) return false;
  if (products && catalogModelCodeSet(products).has(compact)) return false;
  if (catalogModelCodeSet(fileRows(path.join(DATA_DIR, 'products.csv'))).has(compact)) return false;
  const defaultFile = sourceCatalogFile(path.join(SOURCES_DIR, ...DEFAULT_CATALOG_SOURCE.split('/')));
  if (catalogModelCodeSet(fileRows(defaultFile)).has(compact)) return false;
  return true;
}

function isScopedFacebookSource(sourceKey) {
  return /^facebook\/(?!default$)[a-z0-9-]+$/i.test(String(sourceKey || '').trim());
}

// A catalog synced from the store API (products.synced.csv, untracked by git) takes
// precedence over the manually maintained products.csv of the same source.
function sourceCatalogFile(dir) {
  const synced = path.join(dir, 'products.synced.csv');
  return fs.existsSync(synced) && fileRows(synced).length ? synced : path.join(dir, 'products.csv');
}

// Stock is exposed as a status only (in stock / out of stock, per branch when known):
// exact quantities must never reach customers or the model context.
function quantityStatus(value) {
  const text = String(value ?? '').trim();
  if (!text || !Number.isFinite(Number(text))) return '';
  return Number(text) > 0 ? 'in_stock' : 'out_of_stock';
}

function stockStatus(product = {}) {
  // Ton Sapo theo chi nhanh (app dong bo, ~30 phut) uu tien hon ton tren website.
  const sapo = sapoStockStatus(product);
  if (sapo) return sapo;
  const availability = normalize(product.availability || '').replace(/\s+/g, '_');
  const total = quantityStatus(product.stock_total || product.inventory_quantity || product.stock);
  let status = '';
  if (['in_stock', 'low_stock', 'available'].includes(availability)) status = 'in_stock';
  else if (['out_of_stock', 'sold_out', 'unavailable'].includes(availability)) status = 'out_of_stock';
  else status = total;
  const hcm = quantityStatus(product.stock_hcm);
  const hn = quantityStatus(product.stock_hn);
  if (!status && (hcm || hn)) status = hcm === 'in_stock' || hn === 'in_stock' ? 'in_stock' : 'out_of_stock';
  return { status, hcm, hn };
}

function stockStatusText(product = {}) {
  const { status, hcm, hn } = stockStatus(product);
  const label = value => (value === 'in_stock' ? 'con hang' : value === 'out_of_stock' ? 'het hang' : '');
  const branches = [hcm ? `HCM ${label(hcm)}` : '', hn ? `HN ${label(hn)}` : ''].filter(Boolean).join(', ');
  return [label(status), branches ? `(${branches})` : ''].filter(Boolean).join(' ') || 'chua ro, can nhan vien kiem tra';
}

// Variants of the same page the customer did not ask about that can be sold now; offered when
// the model asked about is sold out.
function inStockAlternatives(product = {}, max = 2) {
  return (product.other_variants || [])
    // A softbox is no alternative to a sold-out light.
    .filter(variant => variantPriceText(variant.price) && !isUnaskedAddon(variant, new Set())
      && stockStatus({ sku: variant.sku, availability: variant.available === false ? 'out_of_stock' : 'in_stock' }).status === 'in_stock')
    .slice(0, max);
}

// The file a source's products come from, and its rows.
function sourceRows(options = {}) {
  const sourceKey = options.sourceKey || '';
  if (isScopedFacebookSource(sourceKey)) {
    let file = sourceCatalogFile(path.join(SOURCES_DIR, ...String(sourceKey).split('/')));
    // A page without its own catalog may reuse another source's (e.g. NewLite page -> website/newlite).
    const shared = String(readSourceConfig(sourceKey).sharesDataWith || '').trim();
    if (!fs.existsSync(file) && shared) file = sourceCatalogFile(path.join(SOURCES_DIR, ...shared.split('/')));
    return { file, rows: fs.existsSync(file) ? fileRows(file) : [] };
  }

  for (const candidate of getSourceCandidates(sourceKey)) {
    const file = candidate === 'common'
      ? path.join(SOURCES_DIR, 'common', 'products.csv')
      : candidate
        ? sourceCatalogFile(path.join(SOURCES_DIR, ...candidate.split('/')))
        : '';
    if (!file) continue;
    const rows = fileRows(file);
    if (rows.length) return { file, rows };
  }

  // No source-specific or common catalog: use the default store's synced catalog
  // (live prices/stock) before the old hand-maintained data/products.csv.
  const defaultFile = sourceCatalogFile(path.join(SOURCES_DIR, ...DEFAULT_CATALOG_SOURCE.split('/')));
  const defaultRows = fileRows(defaultFile);
  if (defaultRows.length) return { file: defaultFile, rows: defaultRows };

  const legacyFile = path.join(DATA_DIR, 'products.csv');
  return { file: legacyFile, rows: fs.existsSync(legacyFile) ? fileRows(legacyFile) : [] };
}

function loadProducts(options = {}) {
  return dedupeProducts(sourceRows(options).rows);
}

const UNIQUE_ROWS = new WeakMap();

// loadProducts() as one array per version of the file, so an index built from it can be kept
// (src/knowledge/catalog.js). Not to be changed or sorted by the caller.
function catalogSource(options = {}) {
  const { file, rows } = sourceRows(options);
  if (!UNIQUE_ROWS.has(rows)) UNIQUE_ROWS.set(rows, dedupeProducts(rows));
  return { file, rows: UNIQUE_ROWS.get(rows) };
}

function productsWithPrice(options = {}) {
  return loadProducts(options)
    .map(p => ({ ...p, _price: parsePriceNumber(p.price || p.compare_at_price || p.gia || '') }))
    .filter(p => p._price > 0);
}

function getPriceExtremes(options = {}) {
  const products = productsWithPrice(options).sort((a, b) => b._price - a._price);
  return {
    mostExpensive: products[0] || null,
    cheapest: [...products].sort((a, b) => a._price - b._price)[0] || null
  };
}

function isPriceExtremeQuery(query) {
  const norm = normalize(query);
  return /((mac|dat|cao|re|thap).{0,20}nhat|gia cao nhat|gia thap nhat)/i.test(norm);
}

function requestedPriceExtremes(query) {
  const norm = normalize(query);
  const expensive = /((mac|dat|cao).{0,20}nhat|gia cao nhat)/i.test(norm);
  const cheap = /((re|thap).{0,20}nhat|gia thap nhat)/i.test(norm);
  return { expensive, cheap };
}

function extractExactPrice(query) {
  // Numbers inside a link (?variant=1158320616) are ids, not prices.
  const matches = String(query || '').replace(/https?:\/\/\S+/gi, ' ').match(/\d{1,3}(?:[.,]\d{3})+|\d{5,}/g) || [];
  const prices = matches.map(v => parsePriceNumber(v)).filter(v => v >= 10000);
  return prices[0] || null;
}

function canonicalProductUrl(value) {
  try {
    const url = new URL(String(value || '').trim());
    return `${url.hostname.toLowerCase()}${url.pathname.toLowerCase().replace(/\/+$/, '')}`;
  } catch {
    return '';
  }
}

function productSlugFromUrl(value) {
  try {
    const url = new URL(String(value || '').trim());
    if (!/\/products?\//i.test(url.pathname)) return '';
    const parts = url.pathname.toLowerCase().replace(/\/+$/, '').split('/').filter(Boolean);
    const productIndex = parts.findIndex(part => /^products?$/.test(part));
    return productIndex >= 0 ? (parts[productIndex + 1] || '') : '';
  } catch {
    return '';
  }
}

function extractProductPageUrls(text) {
  return (String(text || '').match(/https?:\/\/[^\s<>"')\]]+/gi) || [])
    .filter(url => /\/products?\//i.test(url));
}

function findProductsByExactPrice(query, limit = 5, options = {}) {
  const price = extractExactPrice(query);
  if (!price) return [];
  return productsWithPrice(options)
    .filter(p => p._price === price)
    .slice(0, limit);
}

function matchesRequiredCategory(product = {}, category = '') {
  const name = normalize(product.name || product.title || '');
  const normalizedCategory = normalize(category);
  if (!normalizedCategory) return true;
  if (normalizedCategory === 'livestream') {
    const coreDevice = /\b(thiet bi live|thiet bi quay phat truc tiep|live stream chuyen nghiep|livestream chuyen nghiep|video switcher|switcher|capture card|console pad|livepro)\b/i.test(name);
    const accessory = /\b(chan de|gia do|kep|tripod|micro|mic|den|light|webcam|cap|cable|adapter|mount|holder)\b/i.test(name);
    return coreDevice && !accessory;
  }
  if (normalizedCategory === 'gimbal') {
    const accessory = /\b(phu kien|case|tui|plate|mount|adapter|khung|ngam|thao lap|doi trong|den|light|protector|bao ve|screen protector)\b/i.test(name)
      || /\b(danh cho|cho|for)\b.*\b(gimbal|ronin|dji rs)\b/i.test(name)
      || /\b(tay cam|handle).*\b(danh cho|cho|for)\b.*\b(gimbal|ronin)\b/i.test(name);
    return !accessory && /\b(gimbal|weebill|crane|smooth)\b/i.test(name);
  }
  const rules = {
    tripod: /\b(tripod|tripid|chan may|chan den|gay selfie|gay chup hinh|monopod|bon chan|4 chan)\b/i,
    headphones: /\b(tai nghe|headphone|headphones|headset)\b/i,
    webcam: /\bwebcam\b/i,
    microphone: /\b(micro|mic|microphone|thu am)\b/i,
    light: /\b(den|light|led|ring light|tube light|fill light|key light|lighting|anh sang|chieu sang)\b/i,
    lens: /\b(lens|ong kinh)\b/i,
    filter: /\b(filter|kinh loc)\b/i,
    monitor: /\b(man hinh|monitor)\b/i,
    bag: /\b(balo|backpack|tui)\b/i,
    fog_machine: /\b(may tao khoi|tao khoi|smoke machine|fog machine|filmog|smoke b)\b/i
  };
  const pattern = rules[normalizedCategory];
  return pattern ? pattern.test(name) : true;
}

// Quantities and units are not model codes ("4800mah", "2kg", "1tr", "4k").
const UNIT_TOKEN = /^\d+(?:k|m|tr|trieu|nghin|ngan|mah|w|kw|kg|g|cm|mm|v|hz|khz|ghz|mp|inch|in|gb|tb|p|fps|x)$/i;

// Words describing the customer's device or the kind of help asked for. They help
// for broad questions ("mic cho iphone") but must not outrank an exact model code.
const LOW_WEIGHT_WORDS = new Set([
  ...QUERY_UTILITY_WORDS,
  'iphone', 'ipad', 'ios', 'android', 'samsung', 'xiaomi', 'oppo', 'macbook', 'laptop', 'pc', 'windows', 'mac',
  'dien', 'thoai', 'phone', 'smartphone', 'tinh'
]);

function compactCode(token) {
  return String(token || '').replace(/-/g, '');
}

function isModelToken(token) {
  const compact = compactCode(token);
  return /[a-z]/.test(compact) && /\d/.test(compact) && compact.length >= 2 && !UNIT_TOKEN.test(compact);
}

// Model codes compared without separators: "MT-44B", "mt44b" and "MT 44B" -> "mt44b".
// A short word followed by a number joins too ("Mini 2" -> "mini2", "BG 2" -> "bg2").
// Joined codes are soft: they boost ranking but never exclude products.
function modelCodes(text) {
  const tokens = normalize(expandCustomerShorthand(text)).split(/\s+/).filter(Boolean);
  const hard = new Set();
  const soft = new Set();
  tokens.forEach((token, index) => {
    if (isModelToken(token)) hard.add(compactCode(token));
    const next = tokens[index + 1] || '';
    const joined = `${token}${compactCode(next)}`;
    if (/^[a-z]{1,6}$/.test(token) && !STOPWORDS.has(token) && /^\d[a-z0-9]{0,4}$/.test(compactCode(next)) && isModelToken(joined)) {
      soft.add(joined);
    }
  });
  return { hard: [...hard], soft: [...soft].filter(code => !hard.has(code)) };
}

// Two or three neighbouring words written together ("boya link 3" -> "boyalink", "boyalink3"),
// to find names that write them as one word. Short joins would match too much by chance.
function spacingVariantPhrases(text) {
  const tokens = normalize(text).split(/\s+/).filter(Boolean).slice(0, 40);
  const phrases = [];
  const seen = new Set();
  for (let i = 0; i < tokens.length; i++) {
    for (const size of [2, 3]) {
      const parts = tokens.slice(i, i + size);
      if (parts.length < size || parts.every(part => /^\d+$/.test(part))) continue;
      if (parts.some(part => STOPWORDS.has(part) && part !== 'link')) continue;
      const joined = parts.join('');
      if (joined.length < 6 || !/[a-z]{3}/.test(joined) || seen.has(joined)) continue;
      seen.add(joined);
      phrases.push({ spaced: parts.join(' '), joined });
    }
  }
  return phrases;
}

// One to four neighbouring name words written together ("boyalink", "boyalink3", "tiny3lite").
// Matching whole words keeps "ban micro" from matching letters inside unrelated words.
function nameTokenJoins(tokens = []) {
  const joins = new Set();
  for (let i = 0; i < tokens.length; i++) {
    let joined = '';
    for (let size = 0; size < 4 && i + size < tokens.length; size++) {
      joined += tokens[i + size].replace(/-/g, '');
      if (joined.length >= 6) joins.add(joined);
    }
  }
  return joins;
}

function tokenSet(text) {
  return new Set(String(text || '').split(/\s+/).filter(Boolean));
}

// Everything searchProducts needs per product, computed once per catalog row.
const PRODUCT_INDEX = new WeakMap();

function productIndex(p) {
  let index = PRODUCT_INDEX.get(p);
  if (index) return index;
  const rawName = p.name || p.title || '';
  const name = normalize(rawName);
  const nameAccent = normalizeAccent(rawName);
  const sku = normalize(p.sku || '');
  const vendor = normalize(p.vendor || p.brand || '');
  const rawProductUrl = p.url || p.link || p.product_url || '';
  const desc = normalize(`${p.description || ''} ${p.tags || ''}`);
  const descAccent = normalizeAccent(`${p.description || ''} ${p.tags || ''}`);
  const nameTokens = name.split(/\s+/).filter(Boolean);
  const models = modelCodes(`${rawName} ${p.sku || ''}`);
  const productShape = { nameNorm: name, nameAccent, descNorm: desc };
  index = {
    price: parsePriceNumber(p.price || p.compare_at_price || p.gia || ''),
    name,
    nameAccent,
    nameAccentWords: tokenSet(nameAccent),
    descAccentWords: tokenSet(descAccent),
    sku,
    vendor,
    productUrl: normalize(rawProductUrl),
    canonicalUrl: canonicalProductUrl(rawProductUrl),
    productSlug: productSlugFromUrl(rawProductUrl),
    desc,
    haystack: `${name} ${desc}`,
    identityText: `${name} ${sku} ${vendor} ${normalize(rawProductUrl)}`,
    nameTokens,
    nameWords: new Set(nameTokens),
    models: new Set([...models.hard, ...models.soft]),
    compact: `${name} ${sku}`.replace(/[\s-]+/g, ''),
    nameJoins: nameTokenJoins(nameTokens),
    accessoryProduct: nameTokens.some(word => ACCESSORY_WORDS.has(word)),
    isLight: isTrueLightProduct(productShape),
    isLens: isTrueLensProduct(productShape),
    isMobileOrActionLens: isMobileOrActionLensProduct(productShape),
    isLandscapeLens: isLandscapeLensCandidate(productShape),
    isLensAccessory: isLensAccessory(productShape)
  };
  PRODUCT_INDEX.set(p, index);
  return index;
}

function orderedTokenMatchScore(words, textWords) {
  if (!words.length || !textWords.length) return 0;
  let bestRun = 0;
  for (let start = 0; start < textWords.length; start++) {
    let run = 0;
    let cursor = start;
    for (const word of words) {
      while (cursor < textWords.length && textWords[cursor] !== word) cursor++;
      if (cursor >= textWords.length) break;
      run++;
      cursor++;
    }
    bestRun = Math.max(bestRun, run);
  }
  return bestRun;
}

function searchProducts(query, topK = 8, options = {}) {
  const expandedQuery = expandCustomerShorthand(query);
  // "ip16 promax" alone answers "which phone?": it is not a product search. Before the
  // shorthand was read it found nothing and the conversation's product was used; keep that.
  if (expandedQuery !== String(query || '')
    && !extractProductPageUrls(query).length
    && significantQueryWords(expandedQuery).every(w => /^(iphone|pro|max|plus|mini|\d{1,2})$/.test(w))) return [];
  query = expandedQuery;
  const products = loadProducts(options);
  const words = queryWords(query);
  const significantWords = significantQueryWords(query);
  const accentedWords = accentQueryWords(query).filter(w => normalize(w) !== w);
  const normQuery = normalize(query);
  const accentQuery = normalizeAccent(query);
  const identityWords = options.requireIdentityMatch
    ? words.filter(w => w.length >= 3 && !IDENTITY_STOPWORDS.has(w))
    : [];
  const scopeBrand = normalize(readSourceConfig(options.sourceKey || '').brand || '');
  const mentionedBrands = getKnownProductBrands().filter(brand => ` ${normQuery} `.includes(` ${brand} `));
  const requestedProductUrls = extractProductPageUrls(query)
    .map(canonicalProductUrl)
    .filter(Boolean);
  const requestedProductSlugs = extractProductPageUrls(query)
    .map(productSlugFromUrl)
    .filter(Boolean);
  if (scopeBrand && mentionedBrands.some(brand => brand !== scopeBrand)) return [];
  const maxPrice = extractMaxPrice(query);
  // A pasted product URL is matched by URL; its slug words are not model codes.
  const codeQuery = requestedProductUrls.length ? query.replace(/https?:\/\/\S+/gi, ' ') : query;
  const queryCodes = modelCodes(codeQuery);
  const hardCodes = queryCodes.hard.filter(code => !isQuantityToken(code, products));
  const softCodes = queryCodes.soft;
  const hasModelCode = hardCodes.length > 0 || softCodes.length > 0;
  const spacingPhrases = spacingVariantPhrases(codeQuery);
  const wantsTripod = /\b(tripod|tripid|chan may|chan den|gia do|bon chan|4 chan)\b/i.test(normQuery);
  const wantsMicrophone = /\b(mic|micro|microphone|thu am|maono|fifine|boya|comica|synco)\b/i.test(normQuery);
  const wantsHeadphones = /\b(tai nghe|headphone|headphones|headset)\b/i.test(normQuery);
  const wantsFogMachine = /\b(may tao khoi|tao khoi|smoke machine|fog machine|smoke b|filmog)\b/i.test(normQuery);
  const wantsPhone = /\b(mobile|phone|smartphone|cellphone|iphone|android|dien thoai)\b/i.test(normQuery);
  const accentLight = hasAccentWord(accentQuery, 'đèn');
  // RGB describes a color feature across microphones and other products too.
  // Require an actual lighting term before applying the strict light filter.
  const asciiLight = /\b(den|led|light|ring light|tube light|fill light|key light|lighting|anh sang|chieu sang)\b/i.test(normQuery);
  const colorBlackOnly = hasAccentWord(accentQuery, 'đen') && !accentLight && !/\b(led|light|ring light|rgb|tube light)\b/i.test(normQuery);
  const wantsLight = (accentLight || asciiLight)
    && !colorBlackOnly
    && !/\b(chan den|chan may)\b/i.test(normQuery);
  const wantsAdapter = /\b(adapter|mount adapter|ngam|ngoam)\b/i.test(normQuery)
    || hasAnyWord(accentQuery, ['ngàm', 'ngoàm']);
  const wantsLens = (/\b(lens|ong kinh)\b/i.test(normQuery) || /\bống kính\b/i.test(accentQuery)) && !wantsAdapter;
  const wantsPortraitLens = wantsLens && /\b(chan dung|portrait|xoa phong|bokeh)\b/i.test(normQuery);
  const wantsLandscapeLens = wantsLens && /\b(phong canh|landscape|goc rong|wide angle|sieu rong|kien truc|thien van)\b/i.test(normQuery);
  const wantsMobileOrActionLens = wantsPhone || /\b(osmo|dji pocket|action camera)\b/i.test(normQuery);
  const wantsMainProduct = queryLooksForMainProduct(significantWords);
  if (!words.length && !requestedProductUrls.length) return [];

  const scored = [];
  for (const p of products) {
    const idx = productIndex(p);
    if (maxPrice && idx.price && idx.price > maxPrice) continue;

    const { name, sku, vendor, desc, haystack } = idx;
    const urlMatched = requestedProductUrls.includes(idx.canonicalUrl)
      || (idx.productSlug && requestedProductSlugs.includes(idx.productSlug));
    // "BOYA Link 3" vs "BOYALINK 3", "Smallrig" vs "Small Rig": words that only match the name
    // when the spacing is ignored still count as name matches.
    const spacingMatched = spacingPhrases
      .filter(({ spaced, joined }) => idx.nameJoins.has(joined) && !` ${name} `.includes(` ${spaced} `))
      .slice(0, 2);
    const spacingWords = new Set(spacingMatched.flatMap(({ spaced }) => spaced.split(' ')));
    const significantNameMatches = significantWords.filter(w => idx.nameWords.has(w) || spacingWords.has(w));
    const orderedNameMatches = orderedTokenMatchScore(significantWords, idx.nameTokens);

    if (scopeBrand && vendor && vendor !== scopeBrand && !vendor.includes(scopeBrand) && !scopeBrand.includes(vendor)) continue;
    // A model the customer named (or that was read off their photo) is kept even when the
    // guessed category does not fit: the 7RYMS WA2 voice amplifier was asked as "microphone".
    if (!matchesRequiredCategory(p, options.requiredCategory)
      && !(typeof options.categoryExempt === 'function' && options.categoryExempt(p))) continue;
    if (requestedProductUrls.length && !urlMatched) continue;
    if (identityWords.length && !urlMatched && !identityWords.some(w => idx.identityText.includes(w))) continue;
    // A product the customer linked to is never dropped by category heuristics.
    if (!urlMatched) {
      if (wantsTripod && !/(tripod|chan may|chan den|gia do)/i.test(haystack)) continue;
      if (wantsHeadphones && !/\b(tai nghe|headphone|headphones|headset)\b/i.test(name)) continue;
      if (wantsFogMachine && !/\b(may tao khoi|tao khoi|smoke machine|fog machine|filmog|smoke b)\b/i.test(haystack)) continue;
      if (wantsLight && !idx.isLight) continue;
      if (wantsLens && !idx.isLens) continue;
      // Phone lenses are left out of a plain "lens" search, unless the customer named their
      // brand ("telesin lens 2x": Telesin only makes phone lenses).
      if (wantsLens && !wantsMobileOrActionLens && idx.isMobileOrActionLens
        && !(vendor && ` ${normQuery} `.includes(` ${vendor} `))) continue;
      if (wantsLandscapeLens && !idx.isLandscapeLens) continue;
      if (wantsAdapter && !idx.isLensAccessory) continue;
      if (wantsMicrophone) {
        const microphoneText = `${name} ${vendor} ${desc}`;
        const nameVendorText = `${name} ${vendor}`;
        const nameLooksAccessory = /\b(hdmi|cable|cap|adapter|dau chuyen|mount adapter|usb hub|the nho|memory card)\b/i.test(nameVendorText)
          && !/\b(thu am|maono|fifine|boya|comica|synco|xlr|condenser|dynamic|lavalier|wireless)\b/i.test(nameVendorText);
        if (nameLooksAccessory) continue;
        // "Micro" counts in the name only ("Micro Không Dây BOYALINK 3"): descriptions of
        // rigs and mounts mention the micro they hold.
        const namedMicro = /\bmicro\b/i.test(name);
        const audioMic = namedMicro || /(\bmic\b|\bmicrophone\b|\bthu am\b|\bmaono\b|\bfifine\b|\bboya\b|\bcomica\b|\bsynco\b|\bxlr\b|\bcondenser\b|\bdynamic\b|\blavalier\b|\bwireless\b)/i.test(microphoneText);
        // Nor is a webcam with a built-in micro a cable because its description lists an HDMI port.
        const connectorOnly = !namedMicro && /\b(hdmi|cable|cap|adapter|dau chuyen|mount adapter|usb hub|the nho|memory card)\b/i.test(microphoneText)
          && !/\b(thu am|maono|fifine|boya|comica|synco|xlr|condenser|dynamic|lavalier|wireless)\b/i.test(microphoneText);
        if (!audioMic || connectorOnly) continue;
      }
    }

    // A model code typed as one token ("mt44b", "BY-PM500") must appear in the product,
    // compared without spaces/hyphens so "MT-44B" matches "mt44b".
    if (!urlMatched && hardCodes.length && !hardCodes.some(code => idx.models.has(code) || idx.compact.includes(code))) continue;

    let score = 0;
    let strongMatches = 0;
    if (urlMatched) {
      score += 100;
      strongMatches += 1;
    }
    for (const w of words) {
      const lowWeight = hasModelCode && LOW_WEIGHT_WORDS.has(w);
      if (sku === w || sku.includes(w)) { score += 8; strongMatches++; }
      if (vendor === w) { score += 7; strongMatches++; }
      else if (vendor.includes(w)) { score += 4; strongMatches++; }
      if (name.includes(w)) {
        score += lowWeight ? 1 : 5;
        if (!lowWeight) strongMatches++;
      }
      if (idx.productUrl.includes(w) && !lowWeight) { score += 8; strongMatches++; }
      if (desc.includes(w)) score += 1;
    }
    for (const { joined } of spacingMatched) {
      // A longer joined phrase ("boyalink3") is a more specific match than "boyalink".
      score += joined.length >= 8 ? 16 : 12;
      strongMatches += 1;
    }
    for (const code of [...hardCodes, ...softCodes]) {
      if (idx.models.has(code)) {
        score += 60;
        strongMatches += 2;
      } else if (idx.compact.includes(code)) {
        score += 14;
        strongMatches += 1;
      }
    }
    if (significantWords.length) {
      score += significantNameMatches.length * 5;
      if (orderedNameMatches >= Math.min(significantWords.length, 3)) {
        score += orderedNameMatches * 4;
        strongMatches += 1;
      }
      if (significantNameMatches.length === significantWords.length) {
        score += 20;
        strongMatches += 1;
      }
      if (wantsMainProduct && idx.accessoryProduct && significantNameMatches.length < significantWords.length) {
        score -= 18;
      }
    }
    for (const w of accentedWords) {
      if (idx.nameAccentWords.has(w)) { score += 3; strongMatches++; }
      if (idx.descAccentWords.has(w)) score += 1;
    }

    if (wantsTripod && /(tripod|chan may|chan den|gia do)/i.test(name)) score += 8;
    if (wantsMicrophone && /(mic|micro|microphone|thu am|maono|fifine|boya|comica|synco)/i.test(`${name} ${vendor}`)) score += 8;
    if (wantsHeadphones && /\b(tai nghe|headphone|headphones|headset)\b/i.test(name)) score += 10;
    if (wantsFogMachine && /\b(may tao khoi|tao khoi|smoke machine|fog machine|filmog|smoke b)\b/i.test(name)) score += 12;
    if (wantsLight && idx.isLight) score += 8;
    if (wantsLens && idx.isLens) score += 8;
    if (wantsPortraitLens && /\b(50|56|75|85)\s*mm\b/i.test(name)) score += 12;
    if (wantsPortraitLens && /\b(13|16|20|23|24)\s*mm\b/i.test(name)) score -= 6;
    if (wantsLandscapeLens && idx.isLandscapeLens) score += 12;
    if (wantsLandscapeLens && /\b(?:9|10|11|12|13|14|15|16|17|18|19|20|21|22|23|24|25|26|27|28)\s*mm\b/i.test(name)) score += 4;
    if (wantsAdapter && idx.isLensAccessory) score += 8;
    // Device words only help a broad question, not one naming a model.
    if (!hasModelCode) {
      if (wantsPhone && /(mobile|phone|smartphone|cellphone|iphone|android|dien thoai)/i.test(haystack)) score += 6;
      if (wantsTripod && wantsPhone && /(tripod|chan may|chan den|gia do)/i.test(haystack) && /(mobile|phone|smartphone|cellphone|iphone|android|dien thoai)/i.test(haystack)) score += 10;
    }

    if (score >= 4 && strongMatches > 0) scored.push({ ...p, score });
  }

  return scored.sort((a, b) => b.score - a.score).slice(0, topK);
}

function loadTextFile(name, options = {}) {
  const sourceKey = options.sourceKey || '';
  const sourceConfig = readSourceConfig(sourceKey);
  if (sourceConfig.strictProducts === true && name === 'catalog_summary.md') {
    const file = path.join(SOURCES_DIR, ...String(sourceKey).split('/'), name);
    return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').slice(0, 4000) : '';
  }
  // FAQ/policy markdown is the source of truth for answers, so do not cut it short.
  return readFirstExistingText(name, sourceKey, Number(process.env.KNOWLEDGE_MAX_CHARS || 12000));
}

function buildContext(query, options = {}) {
  const shouldSearchProducts = options.topK !== 0;
  const products = (shouldSearchProducts ? searchProducts(query, options.topK || 8, options) : [])
    .map(product => applyAskedVariant(product, options.variantText ?? query));
  const includeDescriptions = options.includeDescriptions === true;
  const requestedDescriptionMaxChars = Number(options.descriptionMaxChars || 3500);
  const descriptionMaxChars = Number.isFinite(requestedDescriptionMaxChars)
    ? Math.max(200, requestedDescriptionMaxChars)
    : 3500;
  let ctx = '';

  if (!shouldSearchProducts) {
    ctx += 'Cau hoi dang can du lieu FAQ/chinh sach, khong can tra cuu san pham moi.\n';
  } else if (products.length) {
    ctx += 'San pham lien quan:\n';
    products.forEach((p, i) => {
      const price = p.price || p.compare_at_price || p.gia || '';
      const url = p.url || p.link || p.product_url || '';
      ctx += `${i + 1}. SKU: ${p.sku || 'N/A'} | Ten: ${p.name || p.title || 'N/A'} | Hang: ${p.vendor || p.brand || 'N/A'} | Gia: ${price || 'Lien he'} | Tinh trang hang: ${stockStatusText(p)} | Link: ${url || 'Chua co link'}\n`;
      if (p.asked_variants) {
        ctx += `Gia va tinh trang hang tren la cua dung mau khach hoi: ${p.variants}.\n`;
        const others = inStockAlternatives(p, 4).map(variant => `${variant.title} gia ${variantPriceText(variant.price)}`).join('; ');
        if (others) ctx += `Lua chon KHAC cung trang, dang con hang (chi goi y them, khong lay gia/tinh trang nay cho mau khach hoi): ${others}.\n`;
      }
      if (includeDescriptions) {
        const description = String(p.description || p.content || p.details || '')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, descriptionMaxChars);
        if (description) ctx += `Mo ta va thong so tu catalog: ${description}\n`;
      }
    });
  } else {
    ctx += 'Khong tim thay san pham khop trong bo du lieu.\n';
  }

  const catalogSummary = loadTextFile('catalog_summary.md', options);
  const faq = loadTextFile('faq.md', options);
  const policies = loadTextFile('policies.md', options);
  if (catalogSummary) ctx += `\nTong quan danh muc:\n${catalogSummary}\n`;
  if (faq) ctx += `\nFAQ:\n${faq}\n`;
  if (policies) ctx += `\nChinh sach:\n${policies}\n`;

  return { context: ctx, products };
}

module.exports = {
  buildContext,
  expandCustomerShorthand,
  searchProducts,
  modelCodes,
  isQuantityToken,
  loadProducts,
  catalogSource,
  stockStatus,
  stockStatusText,
  sourceCatalogFile,
  fileRows,
  loadTextFile,
  inStockAlternatives,
  extractProductPageUrls,
  productSlugFromUrl,
  queryWords,
  normalize,
  extractMaxPrice,
  parsePriceNumber,
  matchesRequiredCategory,
  getPriceExtremes,
  isPriceExtremeQuery,
  requestedPriceExtremes,
  extractExactPrice,
  findProductsByExactPrice,
  productsWithPrice,
  normalizeProductRow
};
