// The searchable form of a catalog, built once per synced file.
//
// Per product: brand, kind of goods, the model names and codes it goes by (name, variants, SKU,
// tags), the devices it fits, and its words. Across the catalog: which products carry a code or a
// word, and how rare that word is.
const { compact, distinctWords, isVietnameseSyllable, tokenize } = require('./text');
const { productTypes } = require('./productTypes');
const { extractDevices } = require('./devices');
const { COLORS, DEVICE_WORDS, GENERIC, STRONG_QUALIFIERS, WEAK_QUALIFIERS } = require('./lexicon');

// Spellings of one brand in the store data.
const BRAND_SPELLING = {
  avamatrix: 'avmatrix', alvaxcon: 'alvoxcon', viltro: 'viltrox', nanluxdyno: 'nanlux', ulanz: 'ulanzi',
  obs: 'obsbot', khac: '', other: '', kingcom: ''
};
// Product lines customers use as a brand; the store files them under the maker.
const BRAND_LINES = { vijim: 'ulanzi', uurig: 'ulanzi', falcam: 'ulanzi', cinepeer: 'zhiyun', seetec: 'feelworld', photocity: '' };

const KIND = { name: 1, variant: 0.95, sku: 0.9, tag: 0.85, slug: 0.6, extra: 0.5, compat: 0.35 };
const MAX_WINDOW = 4;

function brandKey(value = '') {
  const key = compact(value);
  return key in BRAND_SPELLING ? BRAND_SPELLING[key] : key;
}

// "f1.7", "F/1.7", "1.7" are one aperture; "35 mm" is "35mm"; "50f1.4" is "50mm 1.4"; "2.0X" is
// "2x"; "NP-F970 / F750" are the batteries npf970 and npf750.
function normalizeMeasures(text = '') {
  return String(text || '')
    .replace(/(^|[^\p{L}\d.])(\d{1,3})\s*(?:mm)?\s*[fF]\s*\/?\s*(\d(?:[.,]\d+)?)(?![\d\p{L}])/gu, '$1$2mm $3')
    .replace(/(^|[^\p{L}\d])[fF]\s*\/?\s*(\d[.,]\d+)(?=$|[^\d])/gu, '$1$2')
    .replace(/(\d)\s+(mm|cm|mah|wh|inch|lít|lit|kg)(?![\p{L}])/giu, '$1$2')
    .replace(/(^|[\s(,/])(\d{1,3}(?:[.,]\d+)?)\s*(?:"|”|″|inches|inch)(?![\p{L}])/giu, '$1$2inch')
    .replace(/(^|[\s(,/])(\d{1,2}(?:[.,]\d+)?)in(?![\p{L}\d])/giu, '$1$2inch')
    .replace(/(\d)\s*(?:lít|lit)(?![\p{L}])/giu, '$1l')
    .replace(/(^|[^\p{L}\d])(\d{1,2})\s+kits?(?![\p{L}])/giu, '$1$2kit')
    .replace(/(^|[^\p{L}\d])(?:phi|ø)\s*(\d{2,3})(?:\s*mm)?(?![\p{L}\d])/giu, '$1$2mm')
    .replace(/(\d)[.,]0+(?=x(?![\p{L}\d]))/giu, '$1')
    .replace(/(^|[^\p{L}\d])(T?NP|LP|EN|DMW|BLK)[\s-]?([A-Z]{1,3})(?=\d)/giu, '$1$2$3')
    .replace(/(^|[^\p{L}\d])NP[\s-]F(?![\p{L}\d])/giu, '$1npf')
    .replace(/(npf\d{3})((?:\s*[/,]\s*F\d{3})+)/gi, (match, first, rest) => `${first} ${rest.replace(/F(?=\d)/gi, 'npf')}`);
}

// One spelling of a model name: "35mm 1.4" -> "35mm1p4" (never the same as "3.5mm").
function keyOf(words = []) {
  return words.join('').replace(/\./g, 'p').replace(/[^a-z0-9]/g, '');
}

// Lens mounts identify an adapter only as a pair ("EF-L", "EF-E II").
const MOUNTS = new Set('ef efs efm eos eosm eosm2 eosr nex fx x z m43 l rf e fe pl nf nz'.split(' '));

const MEASURE = /^(?:\d+x\d+(?:x\d+)*(?:mm|cm)?|\d+(?:\.\d+)?(?:mm|cm|m|k|w|kw|v|ah|mah|wh|hz|khz|ghz|gh|mhz|mp|inch|gb|tb|mb|kg|l|lux|db|fps|bit|nits|ms|ft|h)|\d{1,2}(?:\.\d+)?x|\d{1,2}kits?|\d+\.\d+[a-z]?|\d{3,4}[pi]|\d{3,}g)$/;
function isMeasure(word = '') {
  return MEASURE.test(word) || /^\d+\.\d+$/.test(word);
}

// Letters and digits together, or a number long enough to be a model ("SmallRig 2940").
function isCode(word = '') {
  if (isMeasure(word)) return false;
  return (/[a-z]/.test(word) && /\d/.test(word)) || /^\d{3,5}[a-z]?$/.test(word);
}

function isSpecificWord(word = '') {
  return /^[a-z]{2,}$/.test(word) && !GENERIC.has(word) && !DEVICE_WORDS.has(word) && !COLORS.has(word)
    && !STRONG_QUALIFIERS.has(word) && !WEAK_QUALIFIERS.has(word) && !isVietnameseSyllable(word);
}

// Words that can be part of a model name when they stand next to each other.
function inModelRun(word = '') {
  if (DEVICE_WORDS.has(word)) return false;
  return isCode(word) || isSpecificWord(word) || /^\d{1,2}$/.test(word) || /^[a-z]$/.test(word)
    || STRONG_QUALIFIERS.has(word) || WEAK_QUALIFIERS.has(word) || /^\d{1,3}mm$/.test(word) || /^\d\.\d+$/.test(word)
    || /^[a-z]{2,4}$/.test(word) && !GENERIC.has(word) && !isVietnameseSyllable(word);
}

// A joined key that can identify something on its own.
function isKey(words) {
  const joined = keyOf(words);
  if (joined.length < 2) return false;
  if (words.length > 1 && words.every(word => MOUNTS.has(word))) return true;
  if (words.length === 1) {
    const word = words[0];
    return isCode(word) || (isSpecificWord(word) && word.length >= 3) || /^\d{1,3}mm$/.test(word);
  }
  // "2 kit", "pro 3" say nothing without a name in front.
  if (!words.some(word => isCode(word) || isSpecificWord(word) || /^\d{1,3}mm$/.test(word) || /^[a-z]{1,4}$/.test(word) && !STRONG_QUALIFIERS.has(word) && !WEAK_QUALIFIERS.has(word))) return false;
  return /[a-z]/.test(joined) && (/\d/.test(joined) || words.every(isSpecificWord) || joined.length >= 5);
}

function modelRuns(words = [], blocked = []) {
  const runs = [];
  let run = [];
  words.forEach((word, index) => {
    if (!blocked[index] && inModelRun(word)) run.push(index);
    else if (run.length) { runs.push(run); run = []; }
  });
  if (run.length) runs.push(run);
  return runs;
}

// [{ key, extra }] - extra is the version word that follows ("tiny 3" + "lite").
function keysOf(words = [], blocked = []) {
  const keys = [];
  for (const run of modelRuns(words, blocked)) {
    for (let start = 0; start < run.length; start++) {
      for (let size = 1; size <= MAX_WINDOW && start + size <= run.length; size++) {
        const window = run.slice(start, start + size).map(index => words[index]);
        if (!isKey(window)) continue;
        const next = words[run[start + size]] || '';
        const extra = STRONG_QUALIFIERS.has(next) || WEAK_QUALIFIERS.has(next) ? next : '';
        keys.push({ key: keyOf(window), extra });
      }
    }
  }
  return keys;
}

// "Micro 2" is a Zeapon slider; for every other brand "micro" is a microphone.
const BRAND_SERIES_WORDS = { zeapon: ['micro'] };

function variantList(row = {}) {
  if (!row.variant_data) return [];
  try {
    const parsed = JSON.parse(row.variant_data);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function slugOf(url = '') {
  return (/\/products?\/([^/?#]+)/i.exec(String(url || '')) || [])[1]?.toLowerCase() || '';
}

// Words without which no device can be named, checked first because most tags name none.
const DEVICE_HINT = /^(?:iphone|ip|samsung|galaxy|oppo|vivo|xiaomi|redmi|huawei|sony|alpha|a[679].*|zv.*|fx.*|rx.*|canon|eos|r\d+.*|r|m\d+|\d{2,4}d|nikon|z.*|d\d+|fujifilm|fuji|x.*|gfx.*|panasonic|lumix|gh\d.*|bmpcc|blackmagic|dji|osmo|action.*|pocket|gopro|hero.*|insta.*|rs.*|ronin|mavic|macbook|ipad|leica)$/;
const DEVICE_CLASS_WORD = /^(?:thoai|smartphone|phone|anh|laptop|pc|tinh|quay|mobile)$/;
const BATTERY_CODE = /^(?:npf|npw|npfz|npfw|lpe|enel|dmw)\d/;

// Words behind "cho ..." that still belong to the product itself: "Màn Hình Phụ Cho Điện Thoại
// SYNCO XView M4", "L-Bracket for Sony A9 2940 (NRS76)", "Lens for Smartphone (CL003-CL004)".
function ownWords(name, words, roles, row, main) {
  const maker = brandKey(row.vendor || row.brand);
  words.forEach((word, index) => {
    if (roles[index] === 'h' || word !== maker || !DEVICE_CLASS_WORD.test(words[index - 1] || '')) return;
    for (let i = index; i < words.length && roles[i] !== 'h'; i++) roles[i] = 'h';
  });
  const skus = new Set([row.sku, ...variantList(row).map(variant => variant.sku)].filter(Boolean).map(sku => compact(sku)));
  const inBrackets = new Set((name.match(/\([^()]*\)/g) || [])
    .filter(part => /^\([A-Za-z0-9\s,/&-]+\)$/.test(part) && tokenize(part).every(token => isCode(token.w) || /^[a-z]{1,4}$/.test(token.w)))
    .flatMap(part => tokenize(part).map(token => token.w)).filter(isCode));
  words.forEach((word, index) => {
    if (roles[index] === 'h') return;
    if (skus.has(word) || (inBrackets.has(word) && (main === 'battery' || !BATTERY_CODE.test(word))) || (maker === 'smallrig' && /^\d{4,5}[a-z]?$/.test(word))) roles[index] = 'h';
  });
  return roles;
}

function buildDoc(row, id) {
  const name = normalizeMeasures(row.name || row.title || '');
  const tokens = tokenize(name);
  const words = tokens.map(token => token.w);
  const { main, secondary, parts } = productTypes({ ...row, name });
  const roles = ownWords(name, words, parts.roles.length === words.length ? [...parts.roles] : words.map(() => 'h'), row, main);
  const found = extractDevices(words, { names: true });
  const variants = variantList(row);
  // Codes of the customer's device in a variant or tag ("Sony A7 III") are not this product's.
  const deviceMask = list => {
    const mask = new Array(list.length).fill(false);
    if (!list.some(word => DEVICE_HINT.test(word))) return () => false;
    extractDevices(list, { names: true }).devices.forEach(device => { for (let i = device.from; i < device.to; i++) mask[i] = true; });
    return index => mask[index];
  };
  const maker = brandKey(row.vendor || row.brand);
  const brands = new Set([maker].filter(Boolean));
  words.slice(0, 14).forEach(word => { if (word in BRAND_LINES) brands.add(word); });
  const seriesWords = BRAND_SERIES_WORDS[maker] || [];
  const isBrandWord = word => brands.has(word) || word === maker;

  const keys = new Map(); // key -> { weight, extras:Set }
  const add = (key, kind, extra = '') => {
    if (!key || key.length < 2) return;
    const weight = KIND[kind];
    const known = keys.get(key);
    // The name already says "... cho Fiveray M40": a tag repeating M40 does not make it an M40.
    if (known?.fits && (kind === 'tag' || kind === 'slug')) return;
    if (!known) keys.set(key, { weight, extras: new Set([extra]), fits: kind === 'compat' || kind === 'extra' });
    else if (weight > known.weight) keys.set(key, { weight, extras: new Set([extra]) });
    else if (weight === known.weight) known.extras.add(extra);
  };
  // Brand words are dropped, so "OBSBOT Tiny 3" and "Webcam Tiny 3 OBSBOT" give the same keys.
  const collect = (list, kindOf, isBlocked = () => false) => {
    const kept = list.map((word, index) => ({ word, index })).filter(item => !isBrandWord(item.word));
    const plain = kept.map(item => (seriesWords.includes(item.word) ? 'zz' + item.word : item.word));
    const blocked = kept.map(item => isBlocked(item.index));
    for (const run of modelRuns(plain, blocked)) {
      // A run never crosses from the goods into what they fit.
      let part = [];
      const flush = () => {
        if (!part.length) return;
        const kind = kindOf(kept[part[0]].index);
        keysOf(part.map(index => plain[index])).forEach(({ key, extra }) => add(key.replace(/zz(?=micro)/, ''), kind, extra));
        part = [];
      };
      run.forEach(index => {
        if (part.length && kindOf(kept[index].index) !== kindOf(kept[part[0]].index)) flush();
        part.push(index);
      });
      flush();
    }
  };
  const inDevice = new Array(words.length).fill(false);
  found.devices.forEach(device => { for (let i = device.from; i < device.to; i++) inDevice[i] = true; });
  const nameKind = index => ({ h: 'name', c: 'compat', x: 'extra' }[roles[index]] || 'extra');
  collect(words, nameKind, index => inDevice[index]);
  // A device can be part of the product's own name ("WCL-X100VI").
  words.forEach((word, index) => {
    if (!inDevice[index] || roles[index] !== 'h') return;
    if (index > 0 && !inDevice[index - 1] && isSpecificWord(words[index - 1]) && !isBrandWord(words[index - 1])) add(keyOf([words[index - 1], word]), 'name');
  });

  const variantTokens = [];
  for (const variant of variants) {
    variantTokens.push(...tokenize(normalizeMeasures(variant.title || '')));
    const [first, ...bundled] = String(variant.title || '').split(/\+|&|\bkèm\b|\(/i);
    const firstWords = tokenize(normalizeMeasures(first)).map(token => token.w);
    collect(firstWords, () => 'variant', deviceMask(firstWords));
    bundled.forEach(part => {
      const partWords = tokenize(normalizeMeasures(part)).map(token => token.w);
      collect(partWords, () => 'extra', deviceMask(partWords));
    });
    if (variant.sku) add(compact(variant.sku), 'sku');
  }
  if (row.sku) add(compact(row.sku), 'sku');
  for (const tag of String(row.tags || '').split(/[;,]/)) {
    const tagWords = tokenize(normalizeMeasures(tag)).map(token => token.w);
    if (tagWords.length <= 5 && /\d/.test(tag)) {
      const before = new Set(keys.keys());
      collect(tagWords, () => 'tag', deviceMask(tagWords));
      for (const key of keys.keys()) if (!before.has(key) && !/\d/.test(key)) keys.delete(key);
    }
  }
  const slug = slugOf(row.url || row.link || row.product_url);
  const known = new Set(keys.keys());
  const slugWords = slug.split('-').filter(Boolean);
  collect(slugWords, () => 'slug', deviceMask(slugWords));
  for (const key of keys.keys()) if (!known.has(key) && !(/\d/.test(key) && /[a-z]/.test(key) && key.length >= 4)) keys.delete(key);

  keys.delete('micro');

  return {
    id, row, name, tokens, words, roles, slug, brands, maker, main,
    types: new Set([main, ...secondary].filter(Boolean)),
    devices: found.devices, classes: found.classes, variants, keys,
    price: Number(String(row.price || '').replace(/[^\d]/g, '')) || 0,
    variantTokens,
    allWords: new Set([...words, ...variantTokens.map(token => token.w)])
  };
}

function addPosting(map, term, id, weight) {
  let list = map.get(term);
  if (!list) map.set(term, list = new Map());
  if ((list.get(id) || 0) < weight) list.set(id, weight);
}

// Accented and accent-free forms are separate terms: "đèn" never meets "đen".
function terms(token) {
  return token.a === token.w ? [token.w] : [token.w, `~${token.a}`];
}

function createBuilder() {
  const docs = [];
  const keyIndex = new Map();
  const brands = new Map();
  const vocabulary = new Map();
  const nameTerms = new Map();
  const textTerms = new Map(); // term -> [doc id], names not included
  const pairs = new Map();
  const joins = new Map();
  const addText = (term, id) => {
    const list = textTerms.get(term);
    if (!list) textTerms.set(term, [id]);
    else if (list[list.length - 1] !== id) list.push(id);
  };

  function add(row) {
    const doc = buildDoc(row, docs.length);
    docs.push(doc);
    for (const [key, info] of doc.keys) {
      let list = keyIndex.get(key);
      if (!list) keyIndex.set(key, list = []);
      list.push({ doc, weight: info.weight, extras: info.extras });
    }
    for (const brand of doc.brands) {
      const known = brands.get(brand) || { key: brand, label: '', count: 0 };
      known.count += 1;
      if (!known.label || (brand in BRAND_LINES)) known.label = brand in BRAND_LINES ? brand.toUpperCase() : (row.vendor || row.brand || brand);
      brands.set(brand, known);
    }
    new Set(doc.words).forEach(word => vocabulary.set(word, (vocabulary.get(word) || 0) + 1));
    doc.tokens.forEach((token, index) => {
      terms(token).forEach(term => addPosting(nameTerms, term, doc.id, 1));
      const next = doc.tokens[index + 1];
      if (next) {
        addPosting(pairs, `${token.w} ${next.w}`, doc.id, 1);
        if (/^[a-z]+$/.test(token.w) && /^[a-z]+$/.test(next.w) && token.w.length + next.w.length >= 7) joins.set(token.w + next.w, [token.w, next.w]);
      }
    });
    distinctWords([row.category, row.collections, row.tags].filter(Boolean).join(' ; '))
      .forEach(token => terms(token).forEach(term => addPosting(nameTerms, term, doc.id, 0.35)));
    doc.variantTokens.forEach(token => terms(token).forEach(term => addPosting(nameTerms, term, doc.id, 0.7)));
    for (const token of distinctWords(`${row.description || ''} ${row.ai_summary || ''}`)) {
      addText(token.w, doc.id);
      if (token.a !== token.w) addText(`~${token.a}`, doc.id);
    }
    delete doc.variantTokens;
  }

  function finish() {
    for (const [line, maker] of Object.entries(BRAND_LINES)) {
      if (brands.has(line)) brands.get(line).maker = maker;
    }
    const size = Math.max(docs.length, 1);
    const idf = count => Math.log(1 + (size - count + 0.5) / (count + 0.5));
    const slugs = new Map(docs.filter(doc => doc.slug).map(doc => [doc.slug, doc]));
    const averageLength = docs.reduce((sum, doc) => sum + doc.words.length, 0) / size;
    return { docs, slugs, keyIndex, brands, vocabulary, nameTerms, textTerms, pairs, joins, idf, size, averageLength };
  }

  return { add, finish };
}

function buildIndex(rows = []) {
  const builder = createBuilder();
  rows.forEach(row => builder.add(row));
  return builder.finish();
}

const CACHE = new WeakMap();
const BUILDING = new WeakMap();

function catalogIndex(rows = []) {
  if (!Array.isArray(rows)) return buildIndex([]);
  let index = CACHE.get(rows);
  if (!index) CACHE.set(rows, index = buildIndex(rows));
  return index;
}

// Builds in slices, so replies to other customers are not held up for the seconds a full catalog takes.
function warmCatalogIndex(rows = [], slice = 40) {
  if (!Array.isArray(rows)) return Promise.resolve(null);
  if (CACHE.has(rows)) return Promise.resolve(CACHE.get(rows));
  if (BUILDING.has(rows)) return BUILDING.get(rows);
  const work = (async () => {
    const builder = createBuilder();
    for (let i = 0; i < rows.length; i++) {
      builder.add(rows[i]);
      if (i % slice === slice - 1) await new Promise(resolve => setImmediate(resolve));
    }
    if (!CACHE.has(rows)) CACHE.set(rows, builder.finish());
    return CACHE.get(rows);
  })().finally(() => BUILDING.delete(rows));
  BUILDING.set(rows, work);
  return work;
}

function hasIndex(rows) {
  return CACHE.has(rows);
}

module.exports = {
  BRAND_LINES, BRAND_SPELLING, KIND, brandKey, buildIndex, catalogIndex, hasIndex, inModelRun, isCode, isKey, isMeasure,
  isSpecificWord, keyOf, normalizeMeasures, slugOf, variantList, warmCatalogIndex
};
