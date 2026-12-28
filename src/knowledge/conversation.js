// Which products a new message is about, given the chat before it. The message itself decides first;
// only when it names no product ("giá sao shop", "có kèm remote không", "Nikon Z6") do the products
// already talked about count, latest first: a link staff sent an hour ago beats a product remembered
// from last week.
const { stripInternalAnalysis } = require('../orderSupport');
const { slugOf } = require('./catalogIndex');
const { fold } = require('./text');
const { understand } = require('./query');
const { priceRange, retrieve, typeFit } = require('./retrieve');

const LOOK_BACK = 14;
const OLD_MEMORY_MS = 48 * 3600 * 1000;

// "[Internal image analysis: Brand: X. Model: Y ...]" -> "X Y": what the customer's photo shows.
function photographedProduct(text = '') {
  const note = String(text || '');
  if (!/\[Internal image analysis:/i.test(note)) return '';
  const field = name => ((note.match(new RegExp(`\\b${name}:\\s*([^\\]\\n]+?)(?:\\.\\s|\\.?\\]|\\n|$)`, 'i')) || [])[1] || '').trim();
  const known = value => (/^(?:unknown|n\/a|none|không rõ|khong ro)$/i.test(value) ? '' : value);
  const brand = known(field('Brand'));
  const model = known(field('Model'));
  if (!model) return '';
  return brand && !fold(model).includes(fold(brand)) ? `${brand} ${model}` : model;
}

// The chat widget's button sends "Tôi cần tư vấn" along with what the customer types.
const BUTTON_TEXT = /(^|\s)Tôi cần tư vấn(?=\s|$)/gu;

function questionOf(text = '') {
  const typed = stripInternalAnalysis(text);
  const own = typed.replace(BUTTON_TEXT, ' ').trim();
  return [photographedProduct(text), own || typed].filter(Boolean).join(' ').trim();
}

const isCustomer = message => message?.sender_type === 'customer' || message?.role === 'customer';

// Messages before the current one, latest first.
function earlierMessages(history = [], text = '') {
  const rows = [...(history || [])];
  const last = rows[rows.length - 1];
  if (isCustomer(last) && fold(questionOf(last.text)) === fold(questionOf(text))) rows.pop();
  return rows.reverse().slice(0, LOOK_BACK);
}

const LINK = /https?:\/\/[^\s<>"')\]]+/gi;

// Products a message of the chat names for certain: by link, or (customer, staff) by exact model.
function productsNamedIn(message, index, inStock) {
  const text = questionOf(message.text);
  if (!text) return [];
  const linked = [...new Set((text.match(LINK) || []).map(slugOf).filter(Boolean))].map(slug => index.slugs.get(slug)).filter(Boolean);
  if (linked.length) return linked;
  // The bot's own sentences may name a product by mistake; its links are what it offered.
  if (!isCustomer(message) && message.sender_type !== 'staff') return [];
  const reading = understand(text.slice(0, 500), index);
  if (!reading.units.length) return [];
  const { items, reason } = retrieve(reading, index, { limit: 4, inStock });
  if (reason !== 'exact') return [];
  const exact = items.filter(item => item.kind === 'exact');
  // Two models compared in one message are both being discussed; several pages of one model are one.
  const heads = [];
  for (const item of exact) if (!heads.some(doc => reading.units.every(unit => doc.keys.has(unit.key) === item.doc.keys.has(unit.key)))) heads.push(item.doc);
  return heads.slice(0, 3);
}

function rememberedProduct(context = {}, index) {
  const doc = index.slugs.get(slugOf(context.current_product_url || ''))
    || index.docs.find(item => context.current_product_sku && String(item.row.sku || '') === context.current_product_sku);
  if (!doc) return null;
  const at = Date.parse(context.current_product_at || '');
  return { doc, old: Number.isFinite(at) && Date.now() - at > OLD_MEMORY_MS };
}

// Groups of products talked about before this message, latest group first.
function discussedBefore(earlier, context, index, inStock) {
  const groups = [];
  const seen = new Set();
  for (const message of earlier) {
    const docs = productsNamedIn(message, index, inStock).filter(doc => !seen.has(doc.id));
    if (!docs.length) continue;
    docs.forEach(doc => seen.add(doc.id));
    groups.push({ docs: docs.slice(0, 6), by: isCustomer(message) ? 'customer' : 'shop' });
    if (groups.length >= 3) break;
  }
  const remembered = rememberedProduct(context, index);
  if (remembered && !seen.has(remembered.doc.id)) groups.push({ docs: [remembered.doc], by: 'memory', old: remembered.old });
  return groups;
}

// Price, stock, colour, link, choice ...: about goods although none is named.
const ABOUT_GOODS = /\b(?:gia(?! dinh| tri| cong| nhap)|bao nhieu|bn|nhieu tien|con hang|co hang|con khong|con ko|con k|het hang|co san|san (?:khong|ko|k|kh|hang)|hang san|mau (?:sac|nao|gi|den|trang|hong|bac|xam|xanh|do)|may mau|link|hinh|anh thuc te|video|khac gi|khac nhau|so sanh|tot hon|(?:loai|ban|con|cai|mau|ma) nao|nen (?:mua|lay|chon)|lay|chot|mua|dat|size|phien ban|dung (?:duoc|dc|cho|sao|nhu)|xai|gan|lap|ket noi|tuong thich|ho tro|kem|full ?box|chinh hang|hang moi|xuat xu|thong so|bao gom|gom|sale|giam gia|khuyen mai)\b/;
// The same, said in a message about an order, an invoice or a delivery: only these words still ask
// about the goods. "Mình book ship qua lấy", "gửi em hợp đồng, báo giá" do not.
const ASKS_GOODS = /(?<!\bbao )\bgia\b(?! dinh| tri| cong| nhap)|\b(?:bao nhieu|bn|con hang|co hang|het hang|co san|mau (?:sac|nao|gi)|khac (?:gi|nhau)|so sanh|thong so|phien ban|tuong thich|chinh hang|hang moi|full ?box|bao gom gi)\b/;
// "mã này", "con đó", "cái ở trên".
const POINTS_AT = /\b(?:ma|mau|con|cai|san pham|sp|hang|bo|loai|cay|cuc|chiec|model|dong|em) (?:nay|do|kia|day|tren|ay|vua roi|luc nay)\b/;
const SEEKING = /\b(?:tu van|goi y|can (?:mua|tim|kiem|loai|mau|ma)|muon (?:mua|tim)|dang (?:can|tim)|kiem|tim|(?:co|con) (?:nhung )?(?:loai|mau|con|cai|ma|dong|san pham|sp)(?: \w+){0,4} nao|nhung (?:loai|mau|con|ma)|(?:loai|mau|con|cai|ma) nao|(?:loai|mau|con|cai|hang|dong|ban|ma) (?:nao )?khac|may loai|co ban|recommend|suggest|looking for)\b/;
const OTHER = /\b(?:mau|loai|con|cai|san pham|sp|dong|ban|hang|ma) (?:nao )?khac\b|\btuong duong\b|\bkhac (?:khong|ko|k|nua|nao)\b|\btuong tu\b|\bthay the\b|\b(?:another|other|similar)\b/;
// "Mình có mẫu nào kết nối bluetooth không": others of the kind, with that feature.
const ASKS_WHICH = /\b(?:co|con) (?:nhung )?(?:loai|mau|con|cai|ma|dong)(?: \w+){0,2} nao\b/;
const OTHER_BRAND = /\bhang (?:nao )?khac\b|\bother brands?\b/;
const CHEAPER = /\b(?:re|mem|thap) (?:hon|tien hon)\b|\bcheaper\b/;
const BETTER = /\b(?:cao cap|cao|chat luong|xin|ngon|tot|xin xo|pro) hon\b/;
const NARROWS = /\b(?:loai|mau|con|cai|ban|hang|ma) nao\b|\bcan (?:loai|mau|con|cai|ban|ma)\b|\bnao (?:tot|ngon|re|nho|gon|on|hop|ben)\b|\bre nhat\b|\bdat nhat\b|\btot nhat\b|\bgoi y\b|\btu van\b/;
// What the goods are for: the usual answer to "anh cần mic cho nhu cầu gì ạ?".
const PURPOSE = /\b(?:live|livestream|stream|quay (?:phim|video|tiktok|vlog|clip)|vlog|podcast|karaoke|phong van|hoc online|day hoc|ban hang|su kien|dam cuoi|studio|ngoai troi|trong nha|chup (?:anh|hinh|san pham|mau|chan dung)|review|game|gaming|hoi nghi|hop online|thu am|setup)\b/;
// "2 mẫu này mẫu nào tốt hơn", "con nào pin lâu hơn": a choice among the goods already shown.
const COMPARES = /\b(?:2|hai|3|ba|may|cac|nhung) (?:mau|con|cai|loai|ma|san pham|sp|dong|em|ban|bo|chiec) (?:nay|do|kia|tren|day|vua)\b|\bca (?:2|hai)\b|\bso sanh\b|\bkhac (?:gi|nhau)\b/;
const CHOOSES = /\b(?:mau|con|cai|loai|ban|em|dong|ma) nao (?:\w+ ){0,3}(?:hon|nhat)\b|\bnen (?:mua|lay|chon|dung) (?:mau|con|cai|loai|ban|em) nao\b/;
const WANTS_OTHERS = /\b(?:co|con) (?:nhung )?(?:loai|mau|con|cai|ma|dong|em|ban|hang)\b/;
const SAME_PRICE = /\b(?:phan khuc|tam gia|tam tien|khoang gia|muc gia|tam) (?:do|nay|day|ay|tuong duong)\b/;
// Parts that come with other goods: "pin nó dùng được bao lâu" is about the mic, not a wish for batteries.
const PART_TYPES = new Set(['battery', 'cable', 'bag', 'remote', 'rig', 'phone_mount', 'light_mod', 'screen_protector']);

// The message without the words that only look like shopping words once their accents are gone:
// "mùa Giáng sinh" is no "mua", "gần" no "gắn", "đúng rồi" no "dùng".
const LOOKALIKE = new Set(['thấy', 'thẻ', 'mùa', 'gần', 'đạt', 'đất', 'già', 'đúng', 'máu', 'lập', 'cẩm', 'gía sư', 'gan', 'tím']);
function shoppingText(reading) {
  return reading.tokens.map(token => (LOOKALIKE.has(token.a) && token.a !== token.w ? '_' : token.w)).join(' ');
}

// The kind of goods the customer was looking for a few messages ago ("tư vấn mic cho điện thoại"),
// so "dưới 1 triệu thôi", "iphone 15 nha", "loại nào chống ồn tốt" narrow it down.
function earlierNeed(earlier, index) {
  let customers = 0;
  for (const message of earlier) {
    if (!isCustomer(message)) continue;
    if (++customers > 8) return null;
    const reading = understand(questionOf(message.text).slice(0, 500), index);
    if (reading.units.length || reading.slugs.length) return null;
    // "Pin nó hoạt động ntn": about the goods, no wish for batteries.
    if (reading.wanted.length && reading.wanted.every(item => PART_TYPES.has(item.type)) && !reading.wantsGoods && !reading.asksNow) continue;
    if (reading.hasProduct && (reading.wanted.length || reading.brands.some(brand => brand.sold))) return reading;
  }
  return null;
}

function narrowed(need, reading) {
  const shift = need.tokens.length;
  const price = reading.price.max || reading.price.min || reading.price.about ? reading.price : need.price;
  return {
    ...need,
    raw: `${need.raw}\n${reading.raw}`,
    plain: `${need.plain} ${reading.plain}`,
    price,
    tokens: [...need.tokens, ...reading.tokens.map(token => ({ ...token, i: token.i + shift }))],
    devices: reading.devices.length ? reading.devices : need.devices,
    measures: [...new Set([...need.measures, ...reading.measures])],
    brands: reading.brands.length ? reading.brands : need.brands,
    units: [], unknown: [], versions: [], title: null,
    hasProduct: true
  };
}

// The customer's phone or camera, told in an earlier message.
function earlierDevices(earlier, index) {
  for (const message of earlier.filter(isCustomer).slice(0, 6)) {
    const { devices, units, bought } = understand(questionOf(message.text).slice(0, 400), index);
    const own = devices.filter(device => device.models.length && ['phone', 'camera', 'action'].includes(device.kind));
    if (own.length && !bought && !units.some(unit => unit.positions[0] > own[0].to)) return own.slice(0, 2);
  }
  return [];
}

const asItems = (docs, note = '') => docs.map(doc => ({ doc, kind: 'discussed', note, score: 0, fit: '', type: 1, range: 0 }));

// { kind, reason, reading, items, group, devicesFrom }
//   products   the message asks for these (items say how sure each is)
//   discussed  it names none: these are the ones the chat was about
//   none       nothing known, or not about goods
function findForMessage({ text = '', history = [], context = {}, catalog, limit = 8 } = {}) {
  const { index, inStock } = catalog;
  const reading = understand(questionOf(text), index);
  const earlier = earlierMessages(history, text);
  const { plain } = reading;
  const said = shoppingText(reading);
  let groups = null;
  const discussed = () => (groups ||= discussedBefore(earlier, context, index, inStock));
  let need;
  const earlierWish = () => (need === undefined ? (need = earlierNeed(earlier, index)) : need);
  const withDevices = query => {
    if (query.devices.length) return query;
    const devices = earlierDevices(earlier, index);
    return devices.length ? { ...query, devices, devicesFrom: 'chat' } : query;
  };
  const answer = (query, reason = '') => {
    const found = retrieve(query, index, { limit, inStock });
    return { kind: 'products', reason: reason || found.reason, reading: query, items: found.items, relaxed: found.relaxed || '' };
  };
  const about = (docs, group, query = reading) => ({ kind: 'discussed', reason: 'discussed', reading: withDevices(query), items: asItems(docs), group });

  const namesModel = Boolean(reading.title) || reading.units.length > 0 || reading.unknown.some(item => item.kind === 'code') || reading.slugs.length > 0;
  const seeking = SEEKING.test(said);
  const pointsAt = reading.pointing || POINTS_AT.test(plain);
  // "Còn mã nào phần khúc đó không": the price of what was just discussed.
  if (SAME_PRICE.test(plain) && !namesModel && !reading.price.max && !reading.price.about) {
    const price = discussed()[0] ? priceRange(discussed()[0].docs[0]).min : 0;
    if (price) reading.price = { ...reading.price, about: price };
  }
  const filters = Boolean(reading.price.max || reading.price.min || reading.price.about || reading.measures.length);
  const short = reading.tokens.length <= 14;

  // A choice among the products the chat has just shown.
  if (!namesModel && !filters && !reading.isAddress && !reading.wanted.length && !reading.brands.length && (COMPARES.test(said) || (CHOOSES.test(said) && !WANTS_OTHERS.test(said)))) {
    const recent = discussed().filter(group => group.by !== 'memory');
    const several = recent[0]?.docs.length > 1 ? recent[0].docs : recent.slice(0, 2).flatMap(group => group.docs);
    if (several.length > 1) return { ...about(several.slice(0, 5), recent[0]), reason: 'compare' };
  }

  // "Còn mẫu nào khác", "hãng khác thì sao", "có con nào rẻ hơn / cao cấp hơn": others of the same kind.
  const better = BETTER.test(plain) && seeking;
  const which = ASKS_WHICH.test(said) && !reading.wanted.length && !reading.brands.length;
  if (!namesModel && !reading.title && !reading.isAddress && (OTHER.test(said) || CHEAPER.test(plain) || better || which)) {
    const wish = earlierWish();
    const [last] = discussed();
    const main = last?.docs[0];
    const types = reading.wanted.length ? reading.wanted : wish?.wanted.length ? wish.wanted : main?.main ? [{ type: main.main, at: 0, phrase: '', fits: false }] : [];
    if (types.length) {
      const shown = new Set(discussed().slice(0, 2).flatMap(group => group.docs.map(doc => doc.id)));
      const prices = last ? last.docs.map(doc => priceRange(doc).min).filter(Boolean) : [];
      const below = CHEAPER.test(plain) && prices.length ? Math.min(...prices) : 0;
      const above = !below && better && prices.length ? Math.max(...prices) : 0;
      const query = withDevices({
        ...(wish || reading), raw: reading.raw, plain, types, wanted: types, units: [], unknown: [], versions: [], hasProduct: true, fitsFrom: Infinity,
        brands: OTHER_BRAND.test(plain) ? [] : reading.brands,
        price: filters ? reading.price : below ? { max: below - 1, min: 0, about: 0, mentioned: [] } : above ? { max: 0, min: above + 1, about: 0, mentioned: [] } : wish?.price || reading.price
      });
      const found = retrieve(query, index, { limit: limit + shown.size, inStock });
      const makers = OTHER_BRAND.test(plain) && last ? new Set(last.docs.map(doc => doc.maker)) : new Set();
      const items = found.items.filter(item => !shown.has(item.doc.id) && !makers.has(item.doc.maker) && !((below || above) && item.range < 0)).slice(0, limit);
      if (items.length) return { kind: 'products', reason: 'alternatives', reading: query, items, relaxed: '', group: last };
    }
  }

  if (reading.hasProduct) {
    if (!namesModel && !filters && !seeking && !reading.brands.length && reading.wanted.length && reading.wanted.every(item => item.phrase)) {
      const types = reading.wanted.map(item => item.type);
      // "Mic còn hàng không" right after a mic was discussed is about that mic, not about every mic.
      const group = discussed().find(item => item.docs.some(doc => typeFit(doc, types) >= 0.45));
      if (group && (group.by !== 'memory' || !group.old)) return about(group.docs.filter(doc => typeFit(doc, types) >= 0.45), group);
      // "Pin nó hoạt động ntn": a part of the goods being discussed.
      const [last] = discussed();
      if (last && !last.old && !reading.wantsGoods && types.every(type => PART_TYPES.has(type))) return about(last.docs, last);
    }
    // "Mẫu vali với phụ kiện này là đúng chứ".
    if (!namesModel && pointsAt && !reading.wantsGoods && !reading.asksNow && discussed().length) return about(discussed()[0].docs, discussed()[0]);
    // Only a brand: the answer to "anh cần hãng nào", or a word about what is being discussed.
    if (!namesModel && reading.brands.length && !reading.wanted.length) {
      const wish = earlierWish();
      if (wish?.wanted.length) return answer(withDevices(narrowed(wish, reading)), 'category');
      const [last] = discussed();
      if (last && !last.old && !seeking && reading.brands.every(brand => brand.sold && last.docs.some(doc => doc.brands.has(brand.key)))) return about(last.docs, last);
    }
    const query = namesModel ? reading : withDevices(reading);
    const result = answer(query);
    // "Đã xuất ra mixer AVmatrix H4 mà remote không hoạt động": a fault with the goods talked about;
    // the model the shop does not carry is the customer's own gear.
    if (reading.support && !reading.asksNow && !reading.wantsGoods && !result.items.some(item => item.kind === 'exact')) {
      const [group] = discussed();
      return group ? about(group.docs, group) : { kind: 'none', reason: 'not_a_product_question', reading, items: [] };
    }
    // What the photo or a typing error calls a model may be nothing the shop knows; the chat may tell.
    if (!result.items.length && !namesModel) {
      const [group] = discussed();
      if (group) return about(group.docs, group);
    }
    return result;
  }

  if (reading.isAddress) return { kind: 'none', reason: 'not_a_product_question', reading, items: [], group: discussed()[0] };

  const refines = filters || reading.devices.length > 0 || NARROWS.test(plain) || (short && !reading.contact && (reading.classes.length > 0 || PURPOSE.test(plain)));
  if (refines && !pointsAt && !reading.support && !reading.bought) {
    const wish = earlierWish();
    if (wish) return answer(withDevices(narrowed(wish, reading)), 'category');
  }
  // A long text that names nothing the shop sells (a greeting card, a sales pitch) asks for nothing.
  const talksGoods = pointsAt || reading.asksSpec || reading.fault || reading.types.length > 0 || reading.devices.length > 0
    || ABOUT_GOODS.test(said) || refines || (!reading.logistics && /\bbao lau\b/.test(plain));
  const onlyLogistics = (reading.logistics || reading.support) && !reading.asksSpec && !reading.fault && !pointsAt && !reading.wantsGoods && !ASKS_GOODS.test(said);
  const wantsGoods = talksGoods && !onlyLogistics && reading.tokens.length <= 70;
  const types = reading.pointing ? reading.types.map(item => item.type) : [];
  const group = discussed().find(item => !types.length || item.docs.some(doc => typeFit(doc, types) >= 0.45)) || discussed()[0];
  if (!group) return { kind: 'none', reason: wantsGoods ? 'needs_context' : 'not_a_product_question', reading, items: [] };
  if (!wantsGoods) return { kind: 'none', reason: 'not_a_product_question', reading, items: [], group };
  return about(group.docs, group);
}

// Links to other websites: a parcel tracker, a map, another shop. Nobody here can open them.
function otherSites(reading, rows = []) {
  const hostOf = url => { try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return ''; } };
  const own = new Set(rows.slice(0, 3).map(row => hostOf(row.url || row.link || row.product_url || '')).filter(Boolean));
  return [...new Set(reading.urls.map(hostOf))].filter(host => host && ![...own].some(shop => host === shop || host.endsWith(`.${shop}`)));
}

function findWithLinks(options = {}) {
  const found = findForMessage(options);
  return { ...found, otherSites: found.items.some(item => item.kind === 'exact') ? [] : otherSites(found.reading, options.catalog.rows) };
}

module.exports = { earlierMessages, findForMessage: findWithLinks, isCustomer, photographedProduct, questionOf };
