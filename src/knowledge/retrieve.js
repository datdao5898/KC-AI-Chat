// Finds the products a message asks for, and says how sure the match is:
//   exact    the model the customer named
//   variant  another version of it (Lite, Pro, combo ...) or the same goods for another device
//   near     the shop does not list the model named; this one is close to it
//   category goods of the kind, brand or price asked for, when no model was named
// Everything that is not `exact` carries `match_note`, so neither the AI nor a rule presents a
// look-alike as the product asked for.
const { editDistance } = require('./text');
const { LABELS } = require('./productTypes');
const { COLORS, OTHER_BRAND_TYPE, STOP, STRONG_QUALIFIERS } = require('./lexicon');
const { deviceFit, deviceName } = require('./devices');
const { catalogIndex, isMeasure } = require('./catalogIndex');
const { NAME_LEVEL, RELATED_TYPES, understand } = require('./query');

// Kinds of goods made for one device: the wrong model is useless to the customer.
const DEVICE_BOUND = new Set(['cage', 'phone_grip', 'phone_lens', 'screen_protector', 'battery', 'lens_adapter', 'action_accessory']);
// "Ngàm / khung / giá đỡ cho iPhone 17 Pro Max": what is made for that very phone, whatever its kind is called.
const HOLDERS = new Set(['rig', 'cage', 'phone_mount', 'arm']);
const MADE_FOR_PHONE = new Set(['phone_grip', 'cage', 'lens_adapter', 'phone_mount', 'rig']);
const ACCESSORY_TYPES = new Set(['rig', 'cage', 'gimbal_accessory', 'bag', 'battery', 'cable', 'light_mod', 'light_stand', 'arm', 'phone_mount', 'remote', 'screen_protector', 'lens_adapter', 'phone_grip', 'filter', 'tripod_head']);

function defaultInStock(row = {}) {
  const quantity = Number(row.inventory_quantity);
  if (Number.isFinite(quantity) && row.inventory_quantity !== '') return quantity > 0;
  return !/het hang|out of stock|false|unavailable/i.test(String(row.availability || ''));
}

function unitWeight(doc, unit) {
  if (unit.phrase) return unit.phrase.has(doc.id) ? 1 : 0;
  return doc.keys.get(unit.key)?.weight || 0;
}

function holders(unit, index) {
  return unit.phrase ? [...unit.phrase].map(id => index.docs[id]) : index.keyIndex.get(unit.key).map(item => item.doc);
}

// Vietnamese and English names of one thing.
const SAME_THING = [
  ['càng cua', 'crab claw'], ['bạch tuộc', 'octopus'], ['đầu bi', 'ball head'], ['nhắc chữ', 'teleprompter'], ['tủ chống ẩm', 'dry cabinet'],
  ['zoom', 'tele'], ['tele', 'zoom'], ['khói', 'smoke'], ['tạo khói', 'fog'], ['hắt sáng', 'reflector'], ['dù', 'umbrella'], ['ngưng tụ', 'condenser'], ['đèn thanh', 'tube'], ['đèn ống', 'tube'], ['đèn que', 'tube'], ['đèn bảng', 'panel'], ['đèn tròn', 'ring'], ['đèn vòng', 'ring'], ['đèn cầm tay', 'handheld'],
  ['điện động', 'dynamic'], ['cài áo', 'lavalier'], ['phân cực', 'cpl'], ['phòng thu', 'studio'], ['gập', 'foldable'], ['nam châm', 'magnetic'], ['hít', 'magsafe']
].map(([from, to]) => ({ from: from.split(' '), to: to.split(' ') }));

function brandMatches(doc, brands) {
  return brands.some(brand => doc.brands.has(brand.key));
}

// Relevance of the words that are not a model, brand or device: accents count, so "đèn" and "đen"
// never meet; neighbours in the message that are neighbours in the name count extra.
function textScores(query, index, { skip = new Set() } = {}) {
  const scores = new Map();
  const bump = (id, value) => scores.set(id, (scores.get(id) || 0) + value);
  const usable = token => !skip.has(token.i) && !token.brand && !token.device && !STOP.has(token.w) && (token.w.length > 1 || /\d/.test(token.w));
  const { docs, averageLength } = index;
  for (const { from, to } of SAME_THING) {
    const at = query.tokens.findIndex((token, i) => from.every((word, n) => query.tokens[i + n]?.a === word));
    if (at < 0) continue;
    const lists = to.map(word => index.nameTerms.get(word)).filter(Boolean);
    if (lists.length !== to.length) continue;
    for (const [id, weight] of lists[0]) if (lists.every(list => list.has(id))) bump(id, 3.5 * weight);
  }
  query.tokens.forEach((token, i) => {
    if (!usable(token)) return;
    const accented = token.a !== token.w;
    const term = accented ? `~${token.a}` : token.w;
    const list = index.nameTerms.get(term) || (accented ? null : index.nameTerms.get(token.w));
    if (list) {
      const idf = Math.min(index.idf(list.size), 5.5);
      for (const [id, weight] of list) bump(id, idf * weight / (0.55 + 0.45 * docs[id].words.length / averageLength));
    }
    const body = index.textTerms.get(term);
    if (body) {
      const idf = Math.min(index.idf(body.length), 5);
      for (const id of body) bump(id, 0.18 * idf);
    }
    const next = query.tokens[i + 1];
    if (next && usable(next)) {
      const pair = index.pairs.get(`${token.w} ${next.w}`);
      if (pair && pair.size < 200) for (const id of pair.keys()) bump(id, 1.2);
    }
  });
  return scores;
}

function priceRange(doc) {
  const prices = doc.variants.map(variant => Number(variant.price)).filter(value => value > 0);
  if (!prices.length) return { min: doc.price, max: doc.price };
  return { min: Math.min(...prices), max: Math.max(...prices) };
}

// 1 fits, 0 unknown, -1 outside what the customer wants to pay.
function priceFit(doc, price) {
  const { min, max } = priceRange(doc);
  if (!min) return 0;
  if (price.max && min > price.max) return -1;
  if (price.min && max < price.min) return -1;
  if (price.about && (min > price.about * 1.3 || max < price.about * 0.3)) return -1;
  return price.max || price.min || price.about ? 1 : 0;
}

function typeFit(doc, wanted) {
  if (!wanted.length) return 0;
  let best = 0;
  for (const type of wanted) {
    if (doc.main === type) return 1;
    if (doc.types.has(type)) best = Math.max(best, 0.45);
    best = Math.max(best, (RELATED_TYPES[type]?.[doc.main] || 0) * 0.8);
  }
  return best;
}

// Worst fit over the devices named; '' when the product says nothing about them.
function fitOf(doc, devices) {
  let result = '';
  for (const device of devices) {
    const fit = deviceFit(device, doc.devices);
    if (fit === 'yes') return 'yes';
    if (fit === 'family' || (fit === 'no' && result === '')) result = fit;
  }
  if (!result && devices.length && doc.devices.length && doc.devices.every(item => !devices.some(device => device.kind === item.kind)) && DEVICE_BOUND.has(doc.main)) return 'no';
  return result;
}

// Goods the customer said no to: "ko lấy dòng MT-44" covers the MT-44M and MT-44B too.
function isExcluded(doc, query) {
  return query.excluded.some(unit => (unit.phrase ? unit.phrase.has(doc.id)
    : [...doc.keys].some(([key, info]) => info.weight >= NAME_LEVEL && key.startsWith(unit.key))));
}

// Units that belong to one product go together; the others are separate requests
// ("Máy nhắc chữ TP16, đèn PavoTube II 15C, khung 4183").
function splitAsks(query, index) {
  const asks = [];
  for (const unit of query.units) {
    const last = asks[asks.length - 1];
    // "Tiny 3 và Tiny 3 Lite khác gì" compares two models although the Lite page carries both names.
    const compared = last && last.units.some(other => other.key !== unit.key && (other.key.startsWith(unit.key) || unit.key.startsWith(other.key)));
    const together = last && !compared && holders(unit, index).some(doc => last.units.every(other => unitWeight(doc, other) >= 0.35));
    if (together) last.units.push(unit);
    else asks.push({ units: [unit] });
  }
  if (asks.length < 2) return asks;
  // Words of each request: from after the previous model up to this one.
  let from = 0;
  asks.forEach((ask, n) => {
    const to = Math.max(...ask.units.flatMap(unit => unit.positions));
    ask.from = from;
    ask.to = n === asks.length - 1 ? query.tokens.length : to + 1;
    from = to + 1;
  });
  return asks;
}

function wantedTypes(query, ask) {
  const inside = query.types.filter(item => ask?.from === undefined || (item.at >= ask.from && item.at < ask.to));
  const wanted = inside.filter(item => !item.refused && (ask?.from !== undefined || !item.fits)).map(item => item.type);
  return [...new Set(wanted)];
}

// Which other versions are named right after the model in this product ("Tiny 3" + "Lite").
function unaskedVersion(doc, unit, query) {
  const info = unit.phrase ? null : doc.keys.get(unit.key);
  if (!info || info.extras.has('')) return '';
  const asked = new Set([...unit.words, ...query.versions]);
  const extra = [...info.extras].find(word => !asked.has(word));
  return extra || '';
}

function rankAsk(query, index, ask, options) {
  const { docs } = index;
  const inStock = options.inStock || defaultInStock;
  const units = ask.units || [];
  const wanted = options.types?.length ? options.types : wantedTypes(query, ask);
  // "Mẫu khác, ko lấy MT-44": other goods of the same kind.
  if (!wanted.length && !units.length && query.excluded.length) {
    const own = holders(query.excluded[0], index).find(doc => unitWeight(doc, query.excluded[0]) >= NAME_LEVEL);
    if (own?.main) wanted.push(own.main);
  }
  const sold = query.brands.filter(brand => brand.sold && (ask.from === undefined || (brand.at >= ask.from && brand.at < ask.to)));
  const allSold = query.brands.filter(brand => brand.sold);
  const foreign = query.brands.filter(brand => !brand.sold && brand.at < query.fitsFrom);
  const codes = query.unknown.filter(item => item.kind === 'code' && item.at < query.fitsFrom);
  const skip = new Set(units.flatMap(unit => unit.positions));
  query.unknown.forEach(item => (item.positions || []).forEach(position => skip.add(position)));
  const text = textScores(query, index, { skip });
  let strong = units.filter(unit => unit.code || unit.size > 1);
  // "CL003 ống kính macro 75mm": next to a code, a length only describes.
  if (strong.some(unit => !/^\d{1,3}mm$/.test(unit.key))) strong = strong.filter(unit => !/^\d{1,3}mm$/.test(unit.key));
  // One page often lists other models as versions (the AM6 page also sells the K688), so a version,
  // SKU or tag counts only when no product carries the model in its own name.
  const level = new Map();
  units.forEach(unit => {
    const best = Math.max(...holders(unit, index).filter(doc => !allSold.length || brandMatches(doc, allSold)).map(doc => unitWeight(doc, unit)), 0);
    level.set(unit, Math.max(NAME_LEVEL, best - 0.04));
  });
  const isNamed = (doc, unit) => unitWeight(doc, unit) >= level.get(unit);

  // "Mic đi kèm với OBSBOT Tiny 3 Lite", "phụ kiện cho gimbal MT2": the model named is what the
  // goods must fit, not the goods.
  const afterCue = units.length > 0 && units.every(unit => unit.positions[0] > query.fitsFrom);
  const ownType = units.length > 0 && docs.some(doc => units.every(unit => isNamed(doc, unit)) && (!wanted.length || typeFit(doc, wanted) >= 0.45));
  const compatAsk = units.length > 0 && ((afterCue && wanted.length > 0 && !ownType) || (query.accessory && !wanted.length) || (query.accessory && afterCue));

  // "Có lens 2x không": when some goods say 2x, the others do not answer the question.
  const sized = query.measures.length && !units.length ? new Set(docs.filter(doc => query.measures.every(measure => doc.allWords.has(measure))
    && (!wanted.length || typeFit(doc, wanted) >= 0.2) && (!allSold.length || brandMatches(doc, allSold))).map(doc => doc.id)) : new Set();

  // "obsbot tiny lite": the Tiny Lite pages, not the Tiny SE page that also sells one.
  const versionInName = query.versions.length > 0 && docs.some(doc => query.versions.every(word => doc.words.includes(word)) && units.some(unit => isNamed(doc, unit)));

  const holdsPhone = query.devices.some(device => device.kind === 'phone' && device.models.length) && wanted.some(type => HOLDERS.has(type));

  const results = [];
  for (const doc of docs) {
    if (query.excluded.length && isExcluded(doc, query)) continue;
    const weights = units.map(unit => unitWeight(doc, unit));
    const matched = weights.filter(Boolean).length;
    const fit = fitOf(doc, query.devices);
    const type = holdsPhone && fit === 'yes' && MADE_FOR_PHONE.has(doc.main) ? 1 : typeFit(doc, wanted);
    const isBrand = sold.length ? brandMatches(doc, sold) : false;
    const words = text.get(doc.id) || 0;
    const range = priceFit(doc, query.price);
    let score = 0;
    let kind = '';
    let note = '';

    if (units.length && !compatAsk) {
      if (!matched) continue;
      const full = matched === units.length;
      score = units.reduce((sum, unit, n) => sum + unit.idf * weights[n], 0) * 2;
      const strongFull = strong.length ? strong.every(unit => isNamed(doc, unit)) : full && units.every(unit => isNamed(doc, unit));
      const other = strongFull ? units.map(unit => unaskedVersion(doc, unit, query)).find(Boolean) || '' : '';
      const missing = query.versions.filter(word => !(versionInName ? doc.words.includes(word) : doc.allWords.has(word)));
      if (!strongFull) kind = units.some(unit => isNamed(doc, unit)) ? 'near' : 'related';
      else if (missing.length) { kind = 'near'; note = `không phải bản ${missing.join(' ').toUpperCase()} khách hỏi`; } else if (other && STRONG_QUALIFIERS.has(other)) { kind = 'variant'; note = `bản ${other.toUpperCase()}, khác bản khách nêu`; } else kind = 'exact';
      if (other && !STRONG_QUALIFIERS.has(other)) score -= 1.5;
      score += query.versions.filter(word => doc.words.includes(word)).length * 2;
      if (allSold.length && !brandMatches(doc, allSold)) { score *= 0.4; if (kind === 'exact') { kind = 'near'; note = 'khác hãng khách hỏi'; } }
      if (wanted.length && type < 0.45) score -= units.every(unit => unit.code) ? 1 : 5;
      score += type * 3;
    } else {
      // By kind of goods, brand, device, price.
      const compat = units.reduce((sum, unit) => sum + (doc.keys.has(unit.key) ? unit.idf : 0), 0);
      if (compatAsk && !compat) continue;
      if (compatAsk && units.every(unit => unitWeight(doc, unit) >= NAME_LEVEL) && (!wanted.length || type < 0.45) && !ACCESSORY_TYPES.has(doc.main)) continue;
      if (wanted.length && type < 0.2) continue;
      if (sized.size >= 2 && !sized.has(doc.id)) continue;
      if (allSold.length && !brandMatches(doc, allSold) && !compatAsk) continue;
      if (!wanted.length && !allSold.length && !compatAsk && fit !== 'yes') continue;
      kind = 'category';
      score = type * 6 + compat * 1.2 + (isBrand ? 2 : 0) + query.versions.filter(word => doc.words.includes(word)).length * 2;
    }

    score += Math.min(words, 14) * (units.length && !compatAsk ? 0.35 : 0.7);
    for (const measure of query.measures) if (doc.allWords.has(measure)) score += kind === 'category' ? 4 : 1.5;
    if (fit === 'yes') score += 3;
    else if (fit === 'family') score += 1;
    else if (fit === 'no') score -= DEVICE_BOUND.has(doc.main) ? 6 : 2;
    if (range < 0) score -= kind === 'category' ? 6 : 0.5;
    else score += range;
    if (query.price.about && range > 0) score += 1 - Math.min(1, Math.abs(Math.log(Math.max(priceRange(doc).min, 1) / query.price.about)));
    if (inStock(doc.row)) score += kind === 'category' ? 2 : 0.8;
    if (doc.main === 'combo' && !wanted.includes('combo')) score -= 1.5;
    results.push({ doc, score, kind, note, fit, type, range });
  }

  const order = { exact: 0, variant: 1, near: 2, related: 3, category: 2 };
  let list = results.sort((a, b) => order[a.kind] - order[b.kind] || b.score - a.score || a.doc.id - b.doc.id);
  const exact = list.filter(item => item.kind === 'exact');

  if (units.length && !compatAsk) {
    // Without the plain model in the catalog, its only version is what the customer means.
    if (!exact.length) {
      const versions = list.filter(item => item.kind === 'variant');
      const names = new Set(versions.map(item => [...item.doc.keys.get(units[0].key)?.extras || []].sort().join()));
      if (versions.length && names.size === 1 && !codes.length) versions.forEach(item => { item.kind = 'exact'; item.note = ''; });
    }
    // A code the catalog does not have, with no model matched by its own code: only look-alikes.
    const sure = strong.some(unit => unit.code);
    const series = codes.find(item => item.series && !units.some(unit => unit.code));
    if (series) list.forEach(item => {
      const number = series.text.split(' ').pop();
      if (item.kind !== 'exact' && item.kind !== 'variant') return;
      if (item.doc.allWords.has(number)) return;
      item.kind = 'near';
      item.note = `shop không có ${series.text.toUpperCase()}, đây là mẫu cùng dòng`;
    });
    if (codes.some(item => !item.series) && !sure) list.forEach(item => { if (item.kind === 'exact' || item.kind === 'variant') { item.kind = 'near'; item.note = `không phải mã ${codes[0].text}`; } });
    if (foreign.length && !allSold.length) list.forEach(item => { if (item.kind !== 'category') { item.kind = 'near'; item.note = `khác hãng ${foreign[0].label}`; } });
    // A series word alone ("đèn Forza") is a choice between many, not one product.
    const named = list.filter(item => item.kind === 'exact');
    if (!strong.length && named.length > 4) named.forEach(item => { item.kind = 'category'; });
  }
  if (!units.length || compatAsk) {
    const why = codes.length ? `shop không có mã ${codes.map(item => item.text).join(', ')}` : foreign.length && !allSold.length ? `shop không có hàng ${foreign[0].label}` : query.versions.length && allSold.length && !wanted.length ? 'chưa rõ đúng mẫu khách hỏi' : '';
    if (why) list.forEach(item => { item.kind = 'near'; item.note = why; });
  }
  // Goods named for other phones or cameras only: say so instead of promising they fit.
  list.forEach(item => {
    if (item.fit === 'no' && query.devices.length && item.doc.devices.length && !compatAsk) {
      const wantedDevice = query.devices.map(deviceName).join(', ');
      item.note = [item.note, `tên sản phẩm ghi cho thiết bị khác, không ghi ${wantedDevice}`].filter(Boolean).join('; ');
      if (item.kind === 'exact') item.kind = 'variant';
      else if (item.kind === 'category') item.kind = units.length ? 'variant' : 'near';
    }
    if (item.range < 0 && item.kind === 'category') item.note = [item.note, 'ngoài tầm giá khách nêu'].filter(Boolean).join('; ');
  });
  return list.sort((a, b) => (order[a.kind] - order[b.kind]) || b.score - a.score || a.doc.id - b.doc.id);
}

// Products whose code looks like the one the shop does not have ("DM40" -> DM30, "PD200" -> PD200X).
function lookAlikes(query, index, options) {
  const codes = query.unknown.filter(item => item.kind === 'code').flatMap(item => {
    const key = item.text.toLowerCase().replace(/[^a-z0-9]/g, '');
    return /\d/.test(key) && key.length >= 3 ? [key] : [];
  });
  if (!codes.length) return new Map();
  const sold = query.brands.filter(brand => brand.sold);
  const found = new Map();
  for (const [key, list] of index.keyIndex) {
    if (!/\d/.test(key) || !/[a-z]/.test(key)) continue;
    for (const code of codes) {
      let close = 0;
      let extends_ = false;
      if (key.startsWith(code) && key.length - code.length <= 2) { close = 5; extends_ = /^[a-z]$/.test(key.slice(code.length)); }
      else if (code.startsWith(key) && key.length >= 3 && code.length - key.length <= 2) close = 4;
      else if (key[0] === code[0] && Math.abs(key.length - code.length) <= 1 && editDistance(key, code, 1) <= 1) close = 3.5;
      else if (code.length >= 5 && key.length >= 4) {
        let same = 0;
        while (same < key.length && key[same] === code[same]) same++;
        if (same >= 4 && /\d/.test(key.slice(0, same))) close = 2;
      }
      if (!close) continue;
      for (const { doc, weight } of list) {
        if (weight < NAME_LEVEL) continue;
        if (sold.length && !brandMatches(doc, sold)) continue;
        const known = found.get(doc);
        if (!known || known.close < close) found.set(doc, { close, key, extends_ });
      }
    }
  }
  return found;
}

// When the request as worded finds nothing useful, answer the nearest one and say so.
function loosen(items, query, index, wanted, options) {
  const units = query.units;
  const sold = query.brands.filter(brand => brand.sold);
  const mark = (list, note) => list.map(item => ({ ...item, kind: 'near', note: item.note || note }));
  // "Teleconverter X2": the only X2 is a monitor, so the kind of goods decides, and "x2" is "2x".
  const shortCodes = units.length > 0 && units.every(unit => unit.key.length <= 3 && unit.code);
  if (shortCodes && wanted.length && !items.some(item => item.kind === 'exact' && item.type >= 0.45)) {
    const measures = units.map(unit => unit.key.replace(/^x(\d)$/, '$1x'));
    const list = spread(rankAsk({ ...query, units: [], measures: [...query.measures, ...measures] }, index, {}, options));
    if (list.length) return { items: list, relaxed: 'type' };
  }
  if (items.length) return { items, relaxed: '' };
  // Parts or accessories the shop does not list: show the product they are for.
  if (units.length) {
    const list = rankAsk({ ...query, accessory: false, fitsFrom: Infinity, types: [] }, index, { units }, options);
    if (list.length) return { items: mark(list, 'đây là sản phẩm khách nêu; shop không thấy phụ kiện / linh kiện rời của mẫu này trong danh mục'), relaxed: 'accessory' };
  }
  // The brand has nothing of this kind: the same kind from other brands, then the brand's other goods.
  if (sold.length && wanted.length) {
    const others = spread(rankAsk({ ...query, brands: [] }, index, {}, options)).slice(0, 5);
    const same = spread(rankAsk({ ...query, types: [], unknown: [] }, index, {}, { ...options, types: [] })).slice(0, 3);
    const label = sold.map(brand => brand.label).join(', ');
    const what = wanted.map(type => LABELS[type] || type).join(', ');
    return {
      items: [...mark(others, `shop không có ${what} hãng ${label}`), ...mark(same, `hàng ${label} khác loại khách hỏi`)],
      relaxed: 'brand'
    };
  }
  return { items, relaxed: '' };
}

// Next to the very product asked for, only its own family is worth showing: for "BOYA Magic" not an
// Ulanzi Magic Arm.
function family(items) {
  const exact = items.filter(item => item.kind === 'exact');
  if (!exact.length) return items;
  return items.filter(item => item.kind === 'exact' || item.kind === 'category' || exact.some(main => main.doc.maker === item.doc.maker && main.doc.main === item.doc.main));
}

function dedupe(list, limit) {
  const seen = new Set();
  const out = [];
  for (const item of list) {
    if (seen.has(item.doc.id)) continue;
    seen.add(item.doc.id);
    out.push(item);
    if (out.length >= limit) break;
  }
  return out;
}

// Not five colours or bundles of one model in a list of suggestions.
function spread(list) {
  const count = new Map();
  const first = [];
  const later = [];
  for (const item of list) {
    if (item.kind !== 'category') { first.push(item); continue; }
    const key = item.doc.words.slice(0, 5).join(' ');
    const used = count.get(key) || 0;
    count.set(key, used + 1);
    (used < 1 ? first : later).push(item);
  }
  return [...first, ...later];
}

function toRow(item) {
  return { ...item.doc.row, score: Number(item.score.toFixed(3)), match_type: item.kind === 'related' ? 'near' : item.kind, match_note: item.note || '' };
}

// { query, results: [row], reason }. `reason` says why nothing, or nothing exact, was found.
function retrieve(input, rows, options = {}) {
  const index = Array.isArray(rows) ? catalogIndex(rows) : rows;
  const query = typeof input === 'string' ? understand(input, index) : input;
  const limit = options.limit || 8;
  const none = reason => ({ query, results: [], items: [], reason });
  if (!query.hasProduct) {
    // About goods, but only the conversation tells which ("mic này", "dây dài bao nhiêu").
    const about = query.pointing || query.asksSpec || query.support || query.types.length > 0 || query.devices.length > 0;
    return none(about && !query.isAddress ? 'needs_context' : 'not_a_product_question');
  }

  const linked = query.slugs.map(slug => index.slugs.get(slug)).filter(Boolean);
  if (linked.length) {
    const items = linked.map(doc => ({ doc, score: 100, kind: 'exact', note: '', fit: '', type: 1, range: 0 }));
    return { query, items, results: items.map(toRow), reason: 'linked' };
  }

  // The whole name of a product, with no other model named beside it.
  if (query.title && query.units.every(unit => unit.positions.every(at => at >= query.title.from && at < query.title.to))) {
    const named = query.title.docs.map(doc => ({ doc, score: 100, kind: 'exact', note: '', fit: '', type: 1, range: 0 }));
    const others = query.units.length || query.wanted.length || query.brands.length
      ? rankAsk({ ...query, unknown: [] }, index, {}, { ...options, types: [named[0].doc.main].filter(Boolean) }).filter(item => !query.title.docs.includes(item.doc)) : [];
    const items = [...named, ...others.map(item => ({ ...item, kind: 'near', note: item.note || 'mẫu khác cùng loại' }))].slice(0, limit);
    return { query, items, results: items.map(toRow), reason: 'exact' };
  }

  const asks = splitAsks(query, index);
  let items;
  let relaxed = '';
  if (asks.length > 1) {
    const lists = asks.map(ask => rankAsk(query, index, ask, options));
    items = [];
    for (let depth = 0; depth < limit; depth++) lists.forEach(list => { if (list[depth]) items.push(list[depth]); });
    // The product each request is about comes before anybody's second best.
    const heads = lists.map(list => list[0]).filter(Boolean);
    items = [...heads, ...items.filter(item => !heads.includes(item))];
  } else {
    const wanted = wantedTypes(query, asks[0]);
    if (!asks.length && wanted.length > 1 && !options.types?.length && wanted.every((type, n) => wanted.slice(n + 1).every(other => !RELATED_TYPES[type]?.[other]))) {
      // "đèn và softbox": some of each.
      const lists = wanted.slice(0, 3).map(type => spread(rankAsk(query, index, {}, { ...options, types: [type] })));
      items = [];
      for (let depth = 0; depth < limit; depth++) lists.forEach(list => { if (list[depth]) items.push(list[depth]); });
    } else {
      const foreign = query.brands.find(brand => !brand.sold);
      const guess = !asks.length && !wanted.length && foreign && !query.brands.some(brand => brand.sold) ? OTHER_BRAND_TYPE[foreign.key] : '';
      items = spread(rankAsk(query, index, asks[0] || {}, guess ? { ...options, types: [guess] } : options));
      ({ items, relaxed } = loosen(items, query, index, wanted, options));
      // "có con nào gọn hơn MT-44B": the model itself, then others of its kind.
      if (query.similarTo && items[0]?.kind === 'exact' && items[0].doc.main) {
        const others = spread(rankAsk({ ...query, units: [], unknown: [], versions: [], brands: [] }, index, {}, { ...options, types: [items[0].doc.main] }))
          .filter(item => !items.some(known => known.doc === item.doc));
        items = [items[0], ...others];
      }
    }
  }

  if (query.unknown.some(item => item.kind === 'code') && !items.some(item => item.kind === 'exact')) {
    const alike = lookAlikes(query, index, options);
    if (alike.size) {
      const inStock = options.inStock || defaultInStock;
      const wanted = wantedTypes(query, null);
      const code = query.unknown.find(item => item.kind === 'code').text.toUpperCase();
      const close = [...alike].map(([doc, info]) => ({
        doc, kind: 'near', fit: '', range: 0, type: typeFit(doc, wanted),
        score: info.close * 2 + typeFit(doc, wanted) * 4 + (inStock(doc.row) ? 0.8 : 0),
        note: `shop không có mã ${code}, đây là mẫu tên gần giống`
      })).filter(item => !wanted.length || item.type > 0).sort((a, b) => b.score - a.score || a.doc.id - b.doc.id).slice(0, 4);
      items = [...close, ...items];
    }
  }
  // "Master Grip cho iPhone 17 Pro Max": the shop's grip for that phone goes by another name.
  if (items[0]?.kind === 'variant' && items[0].fit === 'no' && query.devices.length && items[0].doc.main) {
    const type = items[0].doc.main;
    const fitting = rankAsk({ ...query, units: [], unknown: [], versions: [] }, index, {}, { ...options, types: [type] })
      .filter(item => item.kind === 'category' && item.fit === 'yes' && item.doc.main === type).slice(0, 3)
      .map(item => ({ ...item, kind: 'variant', note: `đúng ${LABELS[type] || 'loại hàng'} cho ${query.devices.map(deviceName).join(', ')}, nhưng tên sản phẩm không ghi đúng tên khách nêu` }));
    items = [...fitting, ...items];
  }
  items = dedupe(family(items), limit);
  const reason = items.some(item => item.kind === 'exact') ? 'exact'
    : items[0]?.kind === 'variant' ? 'other_version'
    : !items.length ? (query.brands.some(brand => !brand.sold) ? 'brand_not_sold' : 'not_found')
      : items[0].kind === 'category' ? 'category' : query.brands.some(brand => !brand.sold) ? 'brand_not_sold' : 'model_not_found';
  return { query, items, results: items.map(toRow), reason, relaxed };
}

module.exports = { ACCESSORY_TYPES, DEVICE_BOUND, LABELS, priceRange, rankAsk, retrieve, typeFit };
