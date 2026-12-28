// What a customer's message asks for: brand, model names, kind of goods, their own device, price
// limit. A message that names nothing to look for ("dạ vâng e cảm ơn ạ", "9h30 mình qua nhé") gives
// no query at all, so nothing is searched and no product is remembered from it.
const { cleanAccent, editDistance, fold, isVietnameseSyllable, sameWord, tokenize } = require('./text');
const { BRAND_SPELLING, isCode, isKey, isMeasure, isSpecificWord, keyOf, normalizeMeasures, slugOf } = require('./catalogIndex');
const { extractDevices } = require('./devices');
const { COLORS, DEVICE_WORDS, GENERIC, OTHER_BRANDS, STOP, STRONG_QUALIFIERS, WEAK_QUALIFIERS } = require('./lexicon');

// Words a customer uses for a kind of goods. Longer phrases win.
const TYPE_PHRASES = {
  mic: ['micro', 'mic', 'mics', 'míc', 'mích', 'micrô', 'microphone', 'microphones', 'mirco', 'thu âm', 'ghi âm', 'cài áo', 'mic thu âm', 'micro thu âm', 'bộ thu âm', 'mic cài áo', 'micro cài áo'],
  mixer: ['mixer', 'soundcard', 'sound card', 'card âm thanh', 'bàn trộn âm thanh', 'bàn trộn âm', 'bộ trộn âm thanh', 'bộ trộn âm', 'trộn âm thanh', 'audio interface', 'mixer âm thanh', 'âm thanh livestream'],
  headphone: ['tai nghe', 'headphone', 'headphones', 'headset', 'tai nghe kiểm âm'],
  speaker: ['loa', 'speaker', 'máy trợ giảng', 'trợ giảng', 'loa trợ giảng', 'mic trợ giảng'],
  intercom: ['intercom', 'tai nghe liên lạc', 'liên lạc nội bộ', 'bộ liên lạc', 'bộ đàm', 'tai nghe intercom', 'tai nghe nội bộ'],
  phone_lens: ['lens điện thoại', 'lens cho điện thoại', 'ống kính điện thoại', 'ống kính cho điện thoại', 'lens cho đt', 'len điện thoại'],
  lens: ['lens', 'len', 'lenses', 'ống kính'],
  lens_adapter: ['ngàm chuyển', 'ngàm chuyển đổi', 'mount adapter', 'lens adapter', 'teleconverter', 'tele converter', 'ngàm lens', 'ống nối macro'],
  filter: ['filter', 'filters', 'kính lọc', 'kính nd', 'nd filter', 'cpl', 'black mist', 'mcuv', 'kính uv', 'filter nd', 'kính phân cực'],
  flash: ['flash', 'đèn flash', 'speedlight', 'speedlite'],
  light: ['đèn', 'led', 'light', 'lights', 'monolight', 'đèn led', 'ring light', 'đèn livestream', 'đèn trợ sáng', 'đèn quay', 'trợ sáng', 'ánh sáng', 'đèn ống', 'đèn studio'],
  light_mod: ['softbox', 'soft box', 'tản sáng', 'hắt sáng', 'diffuser', 'reflector', 'lưới tản sáng', 'choá đèn', 'chóa đèn', 'dù tản sáng', 'chụp đèn'],
  light_stand: ['chân đèn', 'light stand', 'chân đèn led'],
  tripod: ['tripod', 'tripods', 'chân máy', 'chân máy ảnh', 'monopod', 'chân tripod', 'chân quay', 'giá ba chân', 'chân máy quay'],
  selfie_stick: ['gậy selfie', 'gậy chụp hình', 'gậy chụp ảnh', 'gậy tự sướng', 'selfie stick', 'gậy selfie tripod', 'gậy quay'],
  tripod_head: ['đầu bi', 'ballhead', 'ball head', 'đầu tripod', 'đầu dầu', 'đầu chân máy', 'fluid head'],
  arm: ['tay arm', 'arm', 'tay treo', 'tay đỡ', 'tay kẹp', 'magic arm', 'giá đỡ mic', 'giá đỡ micro', 'kẹp bàn', 'kẹp cạnh bàn', 'tay mic', 'chân đế mic', 'chân mic', 'tay treo mic', 'boom arm'],
  phone_mount: ['kẹp điện thoại', 'ngàm kẹp điện thoại', 'giá đỡ điện thoại', 'giá kẹp điện thoại', 'ngàm điện thoại', 'đế điện thoại', 'phone holder', 'phone mount', 'kẹp đt', 'giá để điện thoại', 'giá điện thoại'],
  phone_grip: ['tay cầm chụp ảnh', 'tay cầm chụp hình', 'tay cầm điện thoại', 'báng tay cầm', 'báng cầm', 'master grip'],
  cage: ['khung', 'cage', 'bracket', 'l bracket', 'khung máy ảnh', 'lồng máy ảnh', 'l plate'],
  rig: ['tay cầm', 'handle', 'plate', 'quick release', 'ngàm tháo lắp nhanh', 'ngàm', 'kẹp', 'cold shoe', 'hotshoe', 'hot shoe', 'giá đỡ', 'gá', 'dây đeo', 'ốc', 'tấm đế'],
  gimbal: ['gimbal', 'tay cầm chống rung', 'chống rung', 'gimbal điện thoại', 'gimbal máy ảnh'],
  slider: ['slider', 'thanh trượt', 'ray trượt'],
  monitor: ['màn hình', 'monitor', 'màn hình monitor'],
  selfie_monitor: ['màn hình phụ', 'màn hình selfie', 'màn phụ', 'màn hình phụ selfie', 'màn hình phụ điện thoại'],
  screen_protector: ['cường lực', 'kính cường lực', 'miếng dán', 'dán màn hình', 'miếng dán màn hình'],
  webcam: ['webcam', 'web cam', 'camera', 'cam', 'máy quay', 'ptz', 'camera livestream', 'camera hội nghị'],
  switcher: ['switcher', 'bàn trộn hình', 'bộ trộn hình ảnh', 'bộ trộn hình', 'bàn trộn', 'capture card', 'card capture', 'capture', 'thiết bị livestream', 'encoder', 'bàn trộn hình ảnh', 'thiết bị live'],
  converter: ['bộ chia', 'bộ chia hdmi', 'converter', 'splitter', 'bộ chuyển đổi', 'bộ chuyển'],
  wireless_video: ['truyền hình ảnh', 'truyền video', 'bộ truyền', 'truyền tín hiệu', 'wireless video', 'truyền hình ảnh không dây', 'truyền video không dây', 'bộ truyền video không dây', 'bộ truyền hình ảnh'],
  battery: ['pin', 'sạc', 'battery', 'charger', 'đế pin', 'nguồn', 'adapter nguồn', 'pin ảo', 'pin giả', 'dummy battery', 'v mount', 'pin v mount', 'bộ sạc', 'cục sạc', 'sạc pin'],
  cable: ['cáp', 'dây cáp', 'dây hdmi', 'dây sạc', 'dây usb', 'dây nối', 'cable', 'đầu chuyển', 'cáp hdmi', 'cáp sạc', 'dây kết nối', 'jack chuyển'],
  bag: ['balo', 'ba lô', 'backpack', 'vali', 'túi đựng', 'túi máy ảnh', 'hộp đựng', 'túi chống sốc', 'túi'],
  dry_cabinet: ['tủ chống ẩm', 'hộp chống ẩm', 'tủ hút ẩm', 'máy hút ẩm', 'chống ẩm', 'hút ẩm'],
  fog: ['máy tạo khói', 'tạo khói', 'smoke machine', 'fog machine', 'máy khói', 'máy phun khói'],
  cooler: ['tản nhiệt', 'quạt tản nhiệt', 'cooler', 'bộ tản nhiệt'],
  fan: ['quạt', 'máy thổi', 'thổi bụi', 'máy thổi bụi'],
  teleprompter: ['nhắc chữ', 'máy nhắc chữ', 'teleprompter', 'máy nhắc lời'],
  cleaning: ['bộ vệ sinh', 'lau sensor', 'khăn lau', 'bóng thổi', 'vệ sinh máy ảnh', 'vệ sinh cảm biến', 'vệ sinh sensor'],
  remote: ['remote', 'điều khiển từ xa', 'trigger'],
  tablet: ['máy tính bảng', 'tablet'],
  projector: ['máy chiếu', 'projector'],
  tool: ['tua vít', 'bộ tua vít', 'tuốc nơ vít'],
  computer_accessory: ['chuột', 'bàn phím', 'thẻ nhớ', 'đầu đọc thẻ']
};

// The maker whose cameras take a lens mount.
const MOUNT_OF = {
  e: 'sony', fe: 'sony', sony: 'sony', x: 'fujifilm', xf: 'fujifilm', fx: 'fujifilm', fuji: 'fujifilm', fujifilm: 'fujifilm', z: 'nikon', nikon: 'nikon',
  rf: 'canon', ef: 'canon', canon: 'canon', l: 'panasonic', m43: 'panasonic'
};

// Goods of a neighbouring kind that still answer the question, with a lower weight.
const RELATED_TYPES = {
  tripod: { selfie_stick: 0.6 }, selfie_stick: { tripod: 0.35 }, monitor: { selfie_monitor: 0.6 }, selfie_monitor: { monitor: 0.3 },
  light: { flash: 0.3 }, arm: { rig: 0.3, light_stand: 0.2 }, rig: { cage: 0.4, arm: 0.4, phone_mount: 0.4, phone_grip: 0.3, gimbal_accessory: 0.4 },
  lens: { phone_lens: 0.5 }, phone_lens: { phone_grip: 0.5 }, phone_grip: { phone_lens: 0.4, rig: 0.3 }, cage: { rig: 0.35 },
  webcam: {}, switcher: { converter: 0.4 }, converter: { switcher: 0.4, cable: 0.4 }, cable: { converter: 0.4 }, cooler: { fan: 0.3 }, fan: { cooler: 0.3 },
  light_mod: {}, light_stand: { tripod: 0.3 }, phone_mount: { rig: 0.2, tripod: 0.2 }, gimbal: {}, mic: {}, mixer: { switcher: 0.2 }
};

const PHRASES = [];
for (const [type, phrases] of Object.entries(TYPE_PHRASES)) {
  phrases.forEach(phrase => PHRASES.push({ type, words: cleanAccent(phrase).split(' ') }));
}
PHRASES.sort((a, b) => b.words.length - a.words.length);

// One word that means something else when typed without its accent ("den" = đến / đen / đèn).
const ACCENT_NEEDED = new Set(['đèn', 'túi', 'cáp', 'quạt', 'sạc', 'gá', 'kẹp', 'khung', 'ngàm', 'loa', 'ốc', 'nguồn']);
const ACCENT_HINT = /^(?:led|quay|chup|live|livestream|studio|flash|ulanzi|nanlite|zhiyun|colbor|vijim|video|fill|ring|ong|tube|cam|tro|ngu|ban|dung|may|hdmi|usb|type|sac|tan|dien|tripod|pin)$/;
// "micro hdmi", "micro sd" are connectors.
const NOT_MIC_AFTER = /^(?:hdmi|usb|sd|sdi)$/;
// What follows these words is the thing the goods must fit or come with.
const FITS_CUES = ['cho', 'dành cho', 'dùng cho', 'dùng với', 'gắn', 'gắn cho', 'gắn vào', 'gắn vô', 'gắn lên', 'treo lên', 'lắp lên', 'lắp vào', 'lắp vô', 'cắm vào', 'cắm vô', 'bỏ', 'đi kèm với', 'đi kèm', 'kèm với', 'của', 'for', 'with', 'hợp với', 'tương thích'].map(phrase => cleanAccent(phrase).split(' ')).sort((a, b) => b.length - a.length);

const URL_PATTERN = /https?:\/\/[^\s<>"')\]]+/gi;
const GREETING = /^\s*(?:(?:dạ|da|vâng|vang|à|a|ừ|uh|em|e|m|mình)\s+)*(?:hi|hello|helo|hey|heyy|alo|allo|chào|chao|xin chào|xin chao|good\s+(?:morning|afternoon|evening|day))(?=$|[\s,.!?~])(?:[\s,.!?~]+(?:shop|sốp|sop|bạn|ban|b|em|e|anh|chị|chi|ad|admin|kingcom|newlite|bên|mình|cả nhà|ạ|a|nha|nhé|there|good|morning|afternoon|evening)(?=$|[\s,.!?~]))*[\s,.!?~]*/iu;

function stripGreeting(text = '') {
  let current = String(text || '');
  for (let i = 0; i < 3; i++) {
    const next = current.replace(GREETING, '');
    if (next === current) break;
    current = next;
  }
  return current.replace(/^[\s,.!?~]*(?:shop|sốp|bạn|ad)\s*(?:ơi|oi|ui|uii)[\s,.!?~]*/iu, '').trim();
}

const AMOUNT = /(ngân sách|ngan sach|budget|dưới|duoi|không quá|khong qua|tối đa|toi da|max|under|below|trên|tren|over|hơn|tầm|tam|khoảng|khoang|cỡ|around|about|tầm giá)?(?:\s*(?:giá|gia|tầm|tam|khoảng|khoang|là|la|:))*\s*(\d{1,3}(?:[.,]\d{3}){1,3}|\d+(?:[.,]\d+)?)\s*(triệu|trieu|tr|củ|k|nghìn|nghin|ngàn|ngan|đồng|đ|vnd|vnđ|m)?\s*(\d)?(?=$|[^\p{L}\d])/giu;

function readAmount(number, unit = '', tail = '') {
  const grouped = /^\d{1,3}(?:[.,]\d{3})+$/.test(number);
  let value = Number(grouped ? number.replace(/[.,]/g, '') : number.replace(',', '.'));
  const u = fold(unit);
  if (/^(?:trieu|tr|cu|m)$/.test(u)) value = (value + (tail ? Number(tail) / 10 : 0)) * 1e6;
  else if (/^(?:k|nghin|ngan)$/.test(u)) value *= 1000;
  return Number.isFinite(value) ? Math.round(value) : 0;
}

// Pulls prices, times, order codes, phone numbers and quantities out of the text, so their digits
// are never read as a model ("2h", "261026KRJAUTA7", "2.490.000").
function takeOutNumbers(text = '') {
  const price = { max: 0, min: 0, about: 0, mentioned: [] };
  let rest = String(text || '')
    .replace(/[^\s@]+@[^\s@]+\.[^\s@]+/g, ' ')
    .replace(/(^|[^\d])(?:\+?84|0)(?:[\s.-]?\d){8,10}(?!\d)/g, '$1 ')
    .replace(/\b(?=\d{6}[A-Z0-9]*[A-Z])\d{6}[A-Z0-9]{6,10}\b/gi, ' ')
    .replace(/\b[A-Z]{2,6}\d{8,}[A-Z]*\b/g, ' ')
    .replace(/\bv?\d+(?:\.\d+){2,}(?![\d.]*\s*(?:đ|d\b|vnd))\b/gi, (match) => (/^\d{1,3}(?:\.\d{3})+$/.test(match) ? match : ' '))
    .replace(/\b\d{1,2}\s*(?:h|giờ|gio)(?:\s*\d{1,2})?(?:\s*(?:p|ph|phút|phut))?(?![\p{L}\d])/giu, ' ')
    .replace(/\b\d{1,2}g\d{2}\b/gi, ' ')
    .replace(/(?<!(?:iphone|ip)\s?)(?<![\p{L}\d])(?:1[0-2]|[1-9])\s*(?:am|pm)(?![\p{L}\d])/giu, ' ')
    .replace(/(^|[^\p{L}])(?:ko|k|kh|kg|hok|hông|hong)\s+(?=dây(?!\p{L}))/giu, '$1không ')
    .replace(/\b\d{1,2}:\d{2}\b/g, ' ')
    .replace(/\b\d{1,2}\s*(?:p|ph|phút|phut|tiếng|ngày|tuần|tháng|năm)(?![\p{L}\d])/giu, ' ')
    .replace(/\b(?:trước|truoc|trc|lúc|luc)\s+\d{1,2}\p{L}?(?![\p{L}\d])/giu, ' ')
    .replace(/\b\d{1,2}[/-]\d{1,2}[/-]\d{2,4}\b/g, ' ')
    .replace(/\b(?:ngày|thứ|thu)\s+\d{1,2}(?:[/-]\d{1,2})?/giu, ' ')
    .replace(/\d+(?:[.,]\d+)?\s*%/g, ' ')
    .replace(/(^|[^\p{L}\d])(?:(?:sl|qty)(?:\s*[:=]\s*|\s+)|(?:số lượng|so luong)\s*[:=]?\s*)\d{1,4}(?:\s*(?:cái|cai|chiếc|chiec|bộ|bo|con))?(?![\p{L}\d])/giu, '$1 ')
    .replace(/(^|[\s,;(])\d{1,3}\s*(?:cái|cai|chiếc|chiec|con|bộ|bo|cây|cay|cặp|hộp|pcs|sản phẩm|san pham|sp|tai|món|mon|đơn)(?![\p{L}\d])/giu, '$1 ');
  rest = rest.replace(AMOUNT, (match, cue = '', number, unit = '', tail = '') => {
    const c = fold(cue).trim();
    const grouped = /^\d{1,3}(?:[.,]\d{3})+$/.test(number);
    const u = fold(unit);
    if (!unit && !(grouped && number.replace(/\D/g, '').length >= 5)) return match;
    if (u === 'm' && !c) return match;
    // "4k" is a resolution.
    if (u === 'k' && Number(number.replace(',', '.')) < 20 && !c) return match;
    if (u === 'd' && !grouped) return match;
    const value = readAmount(number, unit, tail);
    if (value < 10000) return match;
    price.mentioned.push(value);
    if (/^(?:duoi|khong qua|toi da|max|under|below)$/.test(c)) price.max = value;
    else if (/^(?:ngan sach|budget)$/.test(c)) price.max = Math.round(value * 1.1);
    else if (/^(?:tren|over|hon)$/.test(c)) price.min = value;
    else if (c) price.about = value;
    return ' ';
  });
  return { rest, price };
}

function phraseAt(tokens, start, phraseWords, isAccented) {
  if (start + phraseWords.length > tokens.length) return false;
  for (let i = 0; i < phraseWords.length; i++) {
    if (tokens[start + i].used || !sameWord(tokens[start + i], phraseWords[i])) return false;
  }
  if (phraseWords.length > 1) return true;
  const word = phraseWords[0];
  const token = tokens[start];
  if (token.a === word || !ACCENT_NEEDED.has(word)) return true;
  // Typed without its accent: believable only in a message without accents, next to a telling word.
  const near = [tokens[start - 1]?.w, tokens[start + 1]?.w].filter(Boolean);
  return !isAccented && near.some(w => ACCENT_HINT.test(w));
}

// Rejoins and splits words written with other spacing, and repairs typing errors against the
// words of this catalog ("fiverat" -> "fiveray", "boya link 3" -> "boyalink 3").
function repairTokens(tokens, index) {
  const { vocabulary, brands, keyIndex, pairs, joins } = index;
  const known = word => vocabulary.has(word) || brands.has(word) || keyIndex.has(word);
  let out = [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    const next = tokens[i + 1];
    if (next && /^[a-z]+$/.test(token.w) && /^[a-z]+$/.test(next.w)) {
      const joined = token.w + next.w;
      if (joined.length >= 6 && (brands.has(joined) || vocabulary.has(joined)) && !pairs.has(`${token.w} ${next.w}`) && !isVietnameseSyllable(joined)) {
        out.push({ ...token, w: joined, a: joined, end: next.end });
        i++;
        continue;
      }
    }
    out.push({ ...token });
  }
  const split = [];
  for (const token of out) {
    if (known(token.w) || token.w.length < 6) { split.push(token); continue; }
    if (joins.has(token.w)) {
      joins.get(token.w).forEach(word => split.push({ ...token, w: word, a: word }));
      continue;
    }
    const brand = [...brands.keys()].find(key => key.length >= 4 && token.w.startsWith(key) && token.w.length > key.length);
    if (brand && !isVietnameseSyllable(token.w)) {
      const rest = tokenize(token.w.slice(brand.length));
      split.push({ ...token, w: brand, a: brand }, ...rest.map(item => ({ ...token, w: item.w, a: item.a })));
      continue;
    }
    split.push(token);
  }
  out = split;
  for (const token of out) {
    if (known(token.w)) continue;
    // "clo06" -> "cl006"
    const digits = token.w.replace(/([a-z])o(?=\d)/g, '$10');
    if (digits !== token.w && known(digits)) { token.fixed = token.w; token.w = digits; token.a = digits; continue; }
    if (!/^[a-z]{5,}$/.test(token.w) || token.a !== token.w || STOP.has(token.w) || GENERIC.has(token.w) || DEVICE_WORDS.has(token.w)
      || OTHER_BRANDS.has(token.w) || isVietnameseSyllable(token.w)) continue;
    const fixed = nearestWord(token.w, index);
    if (fixed) { token.fixed = token.w; token.w = fixed; token.a = fixed; }
  }
  return out;
}

const SPELLING = new WeakMap();
function nearestWord(word, index) {
  let list = SPELLING.get(index);
  if (!list) {
    list = [...index.vocabulary].filter(([w, count]) => /^[a-z]{4,}$/.test(w) && !isVietnameseSyllable(w) && (count >= 2 || index.brands.has(w))).map(([w, count]) => ({ w, count: count + (index.brands.has(w) ? 1000 : 0) }));
    for (const w of ['canon', 'nikon', 'fujifilm', 'iphone', 'samsung', 'livestream', 'microphone', 'receiver', 'transmitter']) if (!index.vocabulary.has(w)) list.push({ w, count: 5 });
    SPELLING.set(index, list);
  }
  const max = word.length >= 7 ? 2 : 1;
  let best = null;
  for (const item of list) {
    if (item.w[0] !== word[0]) continue;
    const distance = editDistance(word, item.w, max);
    if (distance > max) continue;
    if (!best || distance < best.distance || (distance === best.distance && item.count > best.count)) best = { ...item, distance };
  }
  return best ? best.w : '';
}

const NAME_LEVEL = 0.85;
const WEEKDAY = /^t[2-7]$/;

// Model names in the message, matched against the catalog's keys, longest first.
function findUnits(tokens, index) {
  const free = tokens.map((token, i) => ({ ...token, i })).filter(token => !token.brand && !token.device && !token.otherBrand);
  const soldBrands = new Set(tokens.map(token => token.brand).filter(Boolean));
  const meaningful = tokens.filter(token => !STOP.has(token.w)).length;
  const found = [];
  for (let start = 0; start < free.length; start++) {
    for (let size = Math.min(4, free.length - start); size >= 1; size--) {
      const window = free.slice(start, start + size);
      // Neighbours only; a brand may stand in between ("m40 zhiyun fiveray").
      if (window.some((token, n) => n && tokens.slice(window[n - 1].i + 1, token.i).some(between => !between.brand))) continue;
      // "nét ở 1m" is not the projector O1: words with Vietnamese marks never belong to a model.
      if (window.some(token => token.a !== token.w)) continue;
      const orders = [window];
      // "tiny lite 3" -> "tiny 3 lite"
      if (size === 3 && STRONG_QUALIFIERS.has(window[1].w) && /^\d{1,2}$/.test(window[2].w)) orders.push([window[0], window[2], window[1]]);
      for (const order of orders) {
        const words = order.map(token => token.w);
        if (size === 1 && (STOP.has(words[0]) || words[0].length < 2)) continue;
        // "mình cần mua 10c" = 10 chiếc, not the PavoBulb 10C; "t7 tuần này" = thứ 7.
        if (size === 1 && (/^\d{1,3}c$/.test(words[0]) || WEEKDAY.test(words[0])) && !soldBrands.size) continue;
        // "xuất cho e 2 xám": "e" is the customer, not the camera E2.
        // "adapter gen 2": a generation, not a model.
        if (words[0] === 'gen' && !soldBrands.size) continue;
        if (window[0].w.length === 1 && /^[aecm]$/.test(window[0].w) && window[1] && /^\d{1,2}$/.test(window[1].w) && window[1].at > window[0].end) continue;
        if (!isKey(words)) continue;
        const key = keyOf(words);
        const postings = index.keyIndex.get(key);
        if (!postings) continue;
        const named = postings.filter(item => item.weight >= NAME_LEVEL);
        const ofBrand = item => [...soldBrands].some(brand => item.doc.brands.has(brand));
        // "2940" is a SmallRig number, "360" a word; a bare number needs its brand or a short message.
        if (size === 1 && /^\d+$/.test(key) && !(key.length >= 4 && ((soldBrands.has('smallrig') && named.some(ofBrand)) || (meaningful <= 3 && named.length)))) continue;
        // One plain word ("Meet", "Master") is a model only next to its brand or as a rare product name.
        if (words.every(word => /^[a-z]+$/.test(word)) && !named.some(ofBrand) && (!named.length || (size === 1 && words[0].length < 5 && postings.length > 3))) continue;
        found.push({ key, words, positions: window.map(token => token.i), size, named: named.length > 0 });
        break;
      }
    }
  }
  const idfOf = key => index.idf(index.keyIndex.get(key).length);
  // A model some product is called by beats a longer string that only occurs in links and tags.
  found.sort((a, b) => b.named - a.named || b.size - a.size || idfOf(b.key) - idfOf(a.key));
  const taken = new Set();
  const units = [];
  for (const unit of found) {
    if (unit.positions.some(position => taken.has(position))) continue;
    unit.positions.forEach(position => taken.add(position));
    units.push({
      ...unit, idf: idfOf(unit.key), code: /\d/.test(unit.key),
      sub: found.filter(other => other !== unit && other.positions.every(position => unit.positions.includes(position))).map(other => other.key)
    });
  }
  return units.sort((a, b) => a.positions[0] - b.positions[0]);
}

// "Camera PTZ Pro 2": plain words that still name one product when they stand together in its name.
function phraseUnits(tokens, index) {
  for (let size = 5; size >= 3; size--) {
    for (let start = 0; start + size <= tokens.length; start++) {
      const window = tokens.slice(start, start + size);
      if (window.some(token => token.brand || token.device || token.otherBrand || STOP.has(token.w))) continue;
      if (!window.some(token => /^\d{1,2}$/.test(token.w)) || !window.some(token => /^[a-z]{3,}$/.test(token.w) && token.a === token.w && !isVietnameseSyllable(token.w))) continue;
      let docs = null;
      for (let i = 1; i < size && (!docs || docs.size); i++) {
        const pair = index.pairs.get(`${window[i - 1].w} ${window[i].w}`);
        docs = !pair ? new Set() : new Set([...(docs || pair.keys())].filter(id => pair.has(id)));
      }
      if (!docs || !docs.size || docs.size > 3) continue;
      const words = window.map(token => token.w);
      return [{ key: words.join(' '), words, positions: window.map(token => token.i), size, idf: index.idf(docs.size), code: true, phrase: docs, sub: [] }];
    }
  }
  return [];
}

// A product's name pasted from the shop's page ("Telesin Master Grip Kit Tay Cầm Chụp Ảnh Kèm Ống
// Kính Tele 2X"): a long run of its words, in order, that no more than two products share.
function findTitle(tokens, index) {
  let runs = new Map();
  let best = { size: 0, ids: [], to: 0 };
  for (let i = 1; i < tokens.length; i++) {
    const pair = index.pairs.get(`${tokens[i - 1].w} ${tokens[i].w}`);
    const next = new Map();
    if (pair) for (const id of pair.keys()) {
      const size = (runs.get(id) || 1) + 1;
      next.set(id, size);
      if (size > best.size) best = { size, ids: [id], to: i + 1 };
      else if (size === best.size && best.to === i + 1) best.ids.push(id);
    }
    runs = next;
  }
  if (best.size < 4) return null;
  const from = best.to - best.size;
  // Every word of a product's name, in order ("Slider Zeapon Micro 2 Plus"), however plain the words.
  const whole = best.ids.filter(id => index.docs[id].words.length === best.size);
  if (whole.length === 1) return { docs: [index.docs[whole[0]]], from, to: best.to };
  if (best.ids.length > 2) return null;
  const own = tokens.slice(from, best.to).filter(token => token.brand || (token.a === token.w && (/\d/.test(token.w) || isSpecificWord(token.w)) && !GENERIC.has(token.w))).length;
  if (own < 2 || (best.size < 6 && own < 3)) return null;
  // The name goes on with other words than the message: "Meet 2 Webcam 4K" is not "Meet 2 SE Webcam 4K".
  return { docs: best.ids.map(id => index.docs[id]), from, to: best.to };
}

const PLAIN_PART = word => STOP.has(word) || GENERIC.has(word) || COLORS.has(word) || STRONG_QUALIFIERS.has(word)
  || WEAK_QUALIFIERS.has(word) || isMeasure(word) || word === 'by';

// "P5-FLT-012" is one code. When no product carries all of it, its parts must not pass for one
// ("P5-FLT-003" is another filter).
function brokenCodes(text, tokens, units, index) {
  const broken = [];
  for (const match of text.matchAll(/(?<![\p{L}\d])[a-z0-9]+(?:-[a-z0-9]+){1,5}(?![\p{L}\d])/giu)) {
    if (!/\d/.test(match[0]) || !/[a-z]/i.test(match[0]) || /^\d+-\d+(?:mm|k|w)$/i.test(match[0])) continue;
    const span = tokens.filter(token => token.at >= match.index && token.end <= match.index + match[0].length);
    const parts = span.filter(token => !token.brand && !token.device && !PLAIN_PART(token.w));
    if (span.length < 2 || !parts.length) continue;
    const inSpan = units.filter(unit => unit.positions.some(position => span.some(token => token.i === position)));
    if (!inSpan.length) continue;
    const covered = parts.every(token => inSpan.some(unit => unit.positions.includes(token.i)));
    const holds = doc => inSpan.every(unit => (doc.keys.get(unit.key)?.weight || 0) >= NAME_LEVEL);
    const together = inSpan.length === 1 || index.keyIndex.get(inSpan[0].key).some(item => holds(item.doc));
    if (!covered || !together) broken.push({ text: match[0], tokens: span.map(token => token.i), units: inSpan });
  }
  return broken;
}

const ADDRESS = /\b(?:cong ty|cty|ma so thue|mst|dia chi|tang \d+|phuong \w+|quan \d+|toa nha|can ho|chung cu|nguoi nhan|sdt|so dien thoai|thu duc|khu pho|khu cong nghiep|don hang \d+|ho chi minh|go vap|binh thanh|tan binh|tan phu|phu nhuan|binh tan|cau giay|dong da|ha dong|thanh xuan|hoang mai|long bien|ba dinh|hoan kiem|hai ba trung|tu liem|binh chanh|nha be|cu chi|hoc mon|di an|bien hoa|thuan an)\b/;
const AREA = /\b(?:quan \d+|thu duc|ho chi minh|go vap|binh thanh|tan binh|tan phu|phu nhuan|binh tan|cau giay|dong da|ha dong|thanh xuan|hoang mai|long bien|ba dinh|hoan kiem|hai ba trung|tu liem|binh chanh|nha be|cu chi|hoc mon|di an|bien hoa|thuan an)\b/g;
const LIVES_IN = new RegExp(`(?:\\b(?:(?:e|em|a|anh|c|chi|minh|m|toi|t|nha) )?(?:o|tai) )?${AREA.source}(?: (?:sg|sai gon|hcm|tphcm|hn|ha noi)\\b)?`, 'g');
// "313/10 Phan Huy Ích": a house number and a street.
const HOUSE_NUMBER = /(?:^|[\s,:])[a-z]?(?:\d{2,4}\/\d{1,4}|\d{1,2}\/\d{2,4})[a-z]?(?:\/\d+)?\s+\p{Lu}?\p{L}+\s+\p{L}+/iu;
const PHONE_NUMBER = /(?:^|[^\d])(?:\+?84|0)(?:[\s.-]?\d){8,10}(?!\d)/;
// Something is wrong with goods the customer already has.
const SUPPORT = ['bị lỗi', 'bị hỏng', 'bị hư', 'bị gãy', 'bị bể', 'bị vỡ', 'bị làm sao', 'bị gì', 'bị rớt', 'bị chập', 'hỏng', 'hư', 'gãy', 'lỗi', 'rớt', 'sửa', 'sửa chữa',
  'không lên', 'không vào pin', 'không sạc', 'không kết nối', 'không nhận', 'không hoạt động', 'không có điện', 'không vô điện', 'không vào điện', 'không bật', 'không mở', 'không quay được',
  'nhấp nháy', 'chập chờn', 'bảo hành', 'ngấm nước', 'mất tiếng', 'mất kết nối', 'tự tắt', 'tự động sụp'];
const FAULTS = SUPPORT.filter(phrase => phrase !== 'bảo hành');
// "Bảo hành những lỗi nào", "nếu bị lỗi thì đổi trả sao": the policy, not a fault.
const WHAT_IF = /\b(?:neu|lo ma|loi (?:gi|nao)|co bi (?:loi|hong|hu)|chinh sach|trong (?:may|bao nhieu) ngay)\b/;
const CLAIMS = /\b(?:can|muon|gui|dem|mang|di) (?:\w+ )?bao hanh\b/;
// "mic này", "đèn đó": the goods already being talked about.
const POINTING = /^(?:nay|do|kia|day|tren|ay|nao(?= da)|nè|ne)$/;
const LOGISTICS = /\b(?:giao (?:hang|gap|den|toi|qua|som|nhanh|trong)|ngay gui|gui hang|da gui|ship|don hang|ma don|mvd|van don|huy don|nhan (?:duoc|dc)|chuyen khoan|tai khoan|coc|hoa don|hop dong|ghi (?:ten|la|ma)|xuat vat|vat|cam on|cam ơn|thanks|thank you|dia chi|(?:sang|qua|ghe|toi|den) (?:shop|store|cua hang|lay|nhan)|bao hanh|doi tra|hoan tien|tra gop|co cq|co,? cq)\b/;
const ALREADY_BOUGHT = /\b(?:da|vua|moi|co|lo|tung) (?:mua|dat|nhan)\b|\bmua (?:nham|roi|hom|dot)\b|\bnhan (?:duoc|dc)\b/g;
// "Đèn thì bên e có sẵn đủ cả rồi": goods the customer has.
const HAS_IT = /\bco (?:(?:san|du|day|ca|het) )*(?:roi|r)\b/;
const ASKS_SPEC = /\b(?:khoang cach|chieu dai|chieu cao|trong luong|cong suat|dung luong|tai trong|do sang|thoi luong)(?: \w+){1,2} (?:la )?(?:bao nhieu|bn|bao lau)\b|\b(?:dai|cao|nang|rong|to|kich thuoc|trong luong|cong suat|dung luong|khoang cach|chiu tai|tai trong|do sang|dung|xai|sac|quay|pin) (?:toi da |khoang |duoc |dc |cao nhat |day )?(?:bao nhieu|bao lau|bn|may (?:tieng|gio|phut|met|mm|cm|kg|ky|w|lit))\b|\bco (?:kem|di kem)\b|\bkem (?:theo|san)\b|\bthao (?:ra|roi)\b|\b(?:bao gom|gom) (?:nhung )?(?:gi|co)\b/;
const ASKS_FOR_GOODS = /\b(?:co (?:ban|san|loai|mau|con|hang)|con (?:hang|khong|ko|k)|gia|bao nhieu|tu van|tim|can mua|muon mua|mua|loai nao|mau nao|goi y|so sanh|khac (?:gi|nhau)|tot (?:khong|ko|k)|xuat xu|bao gia|dung (?:duoc|dc|cho)|tuong thich|thong so)\b/;

// A page the catalog does not have (renamed, or another shop's) still names the product in its link.
function linkWords(url = '') {
  let path = '';
  try { path = decodeURIComponent(new URL(url).pathname); } catch { return ''; }
  const last = path.split('/').filter(Boolean).pop() || '';
  // A tracking, map or video link ends in a random id: it names no goods.
  if (!/[-_+]/.test(last)) return '';
  return last.replace(/\.(?:html?|php|aspx?)$/i, '').replace(/[-_+]+/g, ' ').slice(0, 160);
}

// "cho em hỏi", "cho mình xem": here "cho" does not introduce what the goods are for.
const PRONOUN_AFTER_CHO = /^(?:thay|minh|mk|mik|mink|m|em|e|anh|a|chi|c|toi|tui|t|shop|hoi|xin|hoti|minhf|bon|ben|con|be|biet|coi|xem|chac|nhanh|de|tien|do|may anh minh|the|muon|dat|doi|hinh|quay|khach|vao|len)$/;
const ACCESSORY = /\b(?:phu kien|accessor(?:y|ies)|linh kien|do choi)\b/;

// Bare words that mean something else without their accent: "hong" = không, "loi" = lời.
const NEEDS_ACCENT = new Set(['hỏng', 'hư', 'gãy', 'lỗi', 'rớt', 'sửa']);
const NEGATION = /^(?:khong|ko|k|kh|kg|hong|hok|hk)$/;

// True when one of the phrases is said, with or without accents.
function says(tokens, phrases) {
  return phrases.some(phrase => {
    const list = phrase.split(' ');
    return tokens.some((token, i) => list.every((word, n) => {
      const said = tokens[i + n];
      if (!said) return false;
      if (n === 0 && word === 'không') return NEGATION.test(said.w);
      if (list.length === 1 && NEEDS_ACCENT.has(word)) return said.a === word;
      return sameWord(said, word);
    }));
  });
}

// "mình cần loại mic ...", "shop có softbox không": the goods right behind the wish. "Em có mua mic
// bên mình" and "đèn mình có rồi" are not wishes.
function asksForIt(tokens, at, plain) {
  const before = tokens.slice(Math.max(0, at - 4), at).filter(token => !/^(?:loai|mau|con|cai|chiec|bo|em|cay|mot|1|them|dong|nhung|cac|may|ban|san|the|de)$/.test(token.w));
  const verb = before[before.length - 1]?.w;
  const earlier = before[before.length - 2]?.w || '';
  if (/^(?:can|kiem|muon|tim|kiem)$/.test(verb)) return true;
  if (/^(?:mua|lay|dat|xem|hoi)$/.test(verb)) return /^(?:can|muon|dinh|tinh|kiem|tim|cho|xin)$/.test(earlier);
  return verb === 'co' && /(?:\?|\b(?:khong|ko|k|kh|kg|hong|hok|hk|hem|khum|chua|nhi|ha|ta)\b(?: \w+){0,3})\s*$/.test(plain);
}

// The whole reading of one message. `index` is the catalog the answer will come from.
function understand(text = '', index) {
  const reading = readMessage(text, index);
  if (reading.hasProduct || !reading.urls.length || reading.slugs.some(slug => index.slugs.has(slug))) return reading;
  // "<link> | shop có sản phẩm này cho máy Sony chưa": the page was renamed, its link still tells.
  const named = reading.urls.map(linkWords).find(Boolean);
  if (!named) return reading;
  const again = readMessage(`${named} ${String(text).replace(URL_PATTERN, ' ')}`, index);
  return again.units.length || again.title ? { ...again, raw: reading.raw, urls: reading.urls, slugs: reading.slugs } : reading;
}

function readMessage(text = '', index) {
  const raw = String(text || '').normalize('NFC').replace(/[\u200b-\u200d\ufeff]/g, '');
  const urls = raw.match(URL_PATTERN) || [];
  const slugs = [...new Set(urls.map(slugOf).filter(Boolean))];
  const missing = urls.filter(url => !index.slugs.has(slugOf(url)));
  const withoutUrls = stripGreeting(raw.replace(URL_PATTERN, ' ')) || (missing.length ? linkWords(missing[0]) : '');
  const { rest, price } = takeOutNumbers(withoutUrls);
  const measured = normalizeMeasures(rest);
  const isAccented = fold(rest) !== cleanAccent(rest);
  const tokens = repairTokens(tokenize(measured), index).map((token, i) => ({ ...token, i }));
  const words = tokens.map(token => token.w);

  // Brands of the shop, and brands it does not carry.
  const brands = [];
  tokens.forEach((token, i) => {
    let key = token.w in BRAND_SPELLING ? BRAND_SPELLING[token.w] : token.w;
    if (!index.brands.has(key)) {
      const two = tokens[i + 1] ? token.w + tokens[i + 1].w : '';
      if (two && index.brands.has(two)) { tokens[i + 1].brand = two; key = two; }
    }
    // "yolo" is how customers write YoloLiv.
    if (!index.brands.has(key) && /^[a-z]{4,}$/.test(key) && !isVietnameseSyllable(key) && !GENERIC.has(key) && !OTHER_BRANDS.has(key) && !index.vocabulary.has(key)) {
      const starts = [...index.brands.keys()].filter(brand => brand.startsWith(key));
      if (starts.length === 1) key = starts[0];
    }
    if (key && index.brands.has(key)) {
      token.brand = key;
      const info = index.brands.get(key);
      if (!brands.some(brand => brand.key === key)) brands.push({ key, label: info.label, maker: info.maker || '', sold: true, at: i });
    } else if (OTHER_BRANDS.has(token.w)) {
      token.otherBrand = true;
    }
  });

  const found = extractDevices(words);
  const devices = found.devices.filter(device => {
    // "XM8", "Z2" are the shop's own models unless the maker of a device is named with them.
    const span = words.slice(device.from, device.to);
    if (span.some(word => DEVICE_WORDS.has(word) || /^(?:alpha|zv|hero|pocket|action|iphone|ip)$/.test(word))) return true;
    const owned = index.keyIndex.get(keyOf(span));
    return !(owned && owned.some(item => item.weight >= 0.95));
  });
  devices.forEach(device => { for (let i = device.from; i < device.to; i++) if (!tokens[i].brand) tokens[i].device = true; });
  // Only now can a maker such as DJI be told from "DJI Osmo Pocket".
  tokens.forEach((token, i) => {
    if (token.device || !(token.otherBrand || token.w === 'dji')) return;
    if (!brands.some(brand => brand.key === token.w)) brands.push({ key: token.w, label: token.w === 'dji' ? 'DJI' : token.a.replace(/^./, c => c.toUpperCase()), maker: '', sold: false, at: i });
  });

  // "ngàm X", "ngàm E": the mount of the lens being discussed, not a clamp to buy.
  tokens.forEach((token, i) => {
    const next = tokens[i + 1];
    if (!sameWord(token, 'ngàm') || !next || !MOUNT_OF[next.w]) return;
    token.mount = true;
    next.mount = true;
    if (!devices.some(device => device.id === MOUNT_OF[next.w])) devices.push({ id: MOUNT_OF[next.w], kind: 'camera', label: MOUNT_OF[next.w].replace(/^./, c => c.toUpperCase()), models: [], from: i, to: i + 2 });
  });

  // What comes after "cho / của / đi kèm" is what the goods must fit.
  let fitsFrom = Infinity;
  for (let i = 1; i < tokens.length && fitsFrom === Infinity; i++) {
    const cue = FITS_CUES.find(list => list.every((word, n) => tokens[i + n] && sameWord(tokens[i + n], word)));
    if (!cue) continue;
    const after = tokens[i + cue.length];
    if (after && !(cue.length === 1 && cue[0] === 'cho' && PRONOUN_AFTER_CHO.test(after.w))) fitsFrom = i;
  }

  let units = findUnits(tokens, index);
  if (!units.length) units = phraseUnits(tokens, index);
  const unknown = [];
  const dropped = [];
  const drop = unit => { units = units.filter(item => item !== unit); dropped.push(unit); };
  for (const broken of brokenCodes(measured, tokens, units, index)) {
    broken.units.forEach(drop);
    unknown.push({ kind: 'code', text: broken.text, at: broken.tokens[0], positions: broken.tokens });
  }
  const sold = brands.filter(brand => brand.sold);
  const foreign = brands.filter(brand => !brand.sold && brand.at < fitsFrom);
  for (const unit of [...units]) {
    const postings = unit.phrase ? [...unit.phrase].map(id => ({ doc: index.docs[id], weight: 1 })) : index.keyIndex.get(unit.key);
    const at = unit.positions[0];
    const ofBrand = postings.some(item => sold.some(brand => item.doc.brands.has(brand.key)));
    // "maono dm40": another brand's DM40 is not the one asked for.
    const otherMaker = sold.length > 0 && !ofBrand && at < fitsFrom && !sold.some(brand => brand.at > fitsFrom);
    const alien = foreign.length > 0 && !sold.length && at < fitsFrom;
    // "yolo cam s3": a two-letter code after an unknown name belongs to that name.
    const before = tokens.slice(Math.max(0, at - 2), at).find(token => isSpecificWord(token.w) && !token.brand && !token.device
      && !STOP.has(token.w) && token.a === token.w && token.w.length >= 3 && !index.vocabulary.has(token.w));
    if (otherMaker || alien || (unit.code && unit.key.length <= 3 && !sold.length && before)) {
      drop(unit);
      if (unit.code || !otherMaker) unknown.push({ kind: 'code', text: (before && !otherMaker ? `${before.w} ` : '') + unit.words.join(' '), at, positions: unit.positions });
    }
  }
  const plain = fold(rest).replace(/[^a-z0-9]+/g, ' ');
  // "Tháp B1, tầng M2": in an address or invoice only a full model name counts.
  // "Loại đèn to bằng bàn tay ấy, e ở quận 5": a district alone, next to goods, is where the customer lives.
  const onlyArea = !ADDRESS.test(plain.replace(AREA, ' ')) && !PHONE_NUMBER.test(raw)
    && PHRASES.some(({ words: phrase }) => tokens.some((token, i) => phraseAt(tokens, i, phrase, isAccented)));
  const isAddress = (ADDRESS.test(plain) && !onlyArea) || HOUSE_NUMBER.test(measured) || (PHONE_NUMBER.test(raw) && /\b(?:q|p) ?\d{1,2}\b/.test(plain));
  if (isAddress) {
    units = units.filter(unit => (unit.code && unit.key.length >= 4) || index.keyIndex.get(unit.key)?.some(item => sold.some(brand => item.doc.brands.has(brand.key))));
    unknown.length = 0;
  }
  // "ko lấy dòng mt44": goods the customer does not want.
  const excluded = units.filter(unit => /\b(?:khong|ko|k|kh|hong) (?:lay|thich|mua|can|muon|phai|chon)\b(?: \w+){0,3}$/.test(tokens.slice(Math.max(0, unit.positions[0] - 5), unit.positions[0]).map(token => token.w).join(' ')));
  units = units.filter(unit => !excluded.includes(unit));
  // "Mixpad 4" when the shop only has MixPad 11 and II 27C.
  for (const unit of units) {
    const next = tokens[Math.max(...unit.positions) + 1];
    if (unit.code || !next || next.device || next.brand || !/^\d{1,3}[a-z]{0,2}$/.test(next.w) || isMeasure(next.w) || /^\d{1,3}c$/.test(next.w)) continue;
    unknown.push({ kind: 'code', text: [...unit.words, next.w].join(' '), at: unit.positions[0], positions: [next.i], series: unit.key });
  }
  // "105mm" names a lens only when the shop has a lens of that length; otherwise it is a size.
  for (const unit of [...units]) {
    if (!/^\d{1,3}mm$/.test(unit.key)) continue;
    const isLens = index.keyIndex.get(unit.key).some(item => item.weight >= NAME_LEVEL && /lens/.test(item.doc.main) && (!sold.length || sold.some(brand => item.doc.brands.has(brand.key))));
    if (!isLens || /\b(?:filter|kinh loc|nd|cpl|uv|mcuv|loc)\b/.test(plain) || (!sold.length && !/\b(?:lens|len|ong kinh)\b/.test(plain))) units = units.filter(item => item !== unit);
  }
  // "có con nào gọn hơn MT-44B": the model is a yardstick, others are wanted next to it.
  const similarTo = units.find(unit => /\b(?:hon|tuong tu|thay the|giong)\b(?: \w+){0,3}$/.test(tokens.slice(Math.max(0, unit.positions[0] - 5), unit.positions[0]).map(token => token.w).join(' '))) || null;
  const inUnit = new Set(units.flatMap(unit => unit.positions));
  const inUnknown = new Set([...unknown, ...excluded].flatMap(item => item.positions || []));

  // Kinds of goods.
  const types = [];
  const typed = tokens.map(token => ({ ...token, used: Boolean(token.brand || token.device || token.mount) }));
  for (const { type, words: phrase } of PHRASES) {
    for (let i = 0; i < typed.length; i++) {
      if (!phraseAt(typed, i, phrase, isAccented)) continue;
      if (type === 'mic' && phrase.length === 1 && NOT_MIC_AFTER.test(typed[i + 1]?.w || '')) continue;
      for (let n = 0; n < phrase.length; n++) typed[i + n].used = true;
      types.push({ type, at: i, phrase: phrase.join(' '), fits: i > fitsFrom });
    }
  }
  // "Bộ 9 tai", "11 tai": headsets of an intercom.
  tokens.forEach((token, i) => { if (token.w === 'tai' && /^\d{1,2}$/.test(tokens[i - 1]?.w || '') && !typed[i].used) types.push({ type: 'intercom', at: i, phrase: 'tai', fits: false }); });
  types.sort((a, b) => a.at - b.at);
  // "ngàm thôi, ko cần đèn đi kèm", "I don't need the cage": a kind of goods that is not wanted.
  types.forEach(item => {
    const before = tokens.slice(Math.max(0, item.at - 4), item.at).map(token => token.w).join(' ');
    item.refused = /\b(?:(?:khong|ko|k|kh|hong) (?:can|lay|mua|muon|thich)|(?:don ?t|dont|do not|no) (?:need|want))(?: \w+){0,2}$/.test(before);
  });
  // "Ngàm chuyển từ ốc 1/4 sang hotshoe" is a rig part, not a lens adapter.
  if (/\b(?:oc 1 4|oc 3 8|1 4 inch|hot ?shoe|cold ?shoe|arca|nato)\b/.test(plain)) types.forEach(item => { if (item.type === 'lens_adapter') item.type = 'rig'; });
  // A lens for a phone is another kind of goods than a camera lens.
  if (found.classes.includes('phone') && !found.classes.includes('camera')) types.forEach(item => { if (item.type === 'lens') item.type = 'phone_lens'; });

  // Codes and foreign words the catalog does not know: a model the shop may not carry.
  tokens.forEach((token, i) => {
    if (isAddress || inUnit.has(i) || inUnknown.has(i) || token.brand || token.device || STOP.has(token.w)) return;
    if (/^\d{1,3}c$/.test(token.w) || (WEEKDAY.test(token.w) && !sold.length)) return; // "2c" = 2 chiếc, "t7" = thứ 7
    if (isCode(token.w) && !/^\d+$/.test(token.w)) unknown.push({ kind: 'code', text: token.w, at: i, positions: [i] });
    else if (/^\d{4,5}$/.test(token.w) && sold.some(brand => brand.key === 'smallrig')) unknown.push({ kind: 'code', text: token.w, at: i, positions: [i] });
    else if (typed[i].used || token.otherBrand) return;
    else if (isSpecificWord(token.w) && token.w.length >= 3 && token.a === token.w && !index.vocabulary.has(token.w)) unknown.push({ kind: 'word', text: token.w, at: i, positions: [i] });
  });

  // Version words that belong to no unit ("Gold Mist III", "BM88 Pro"): asked for, so they must be met.
  const versions = [];
  tokens.forEach((token, i) => {
    if (inUnit.has(i) || inUnknown.has(i) || token.brand || token.device || i > fitsFrom) return;
    if (!STRONG_QUALIFIERS.has(token.w) || token.w.length < 2 || token.w === 'se' && token.a !== token.w) return;
    const near = tokens[i - 1];
    if (near && (inUnit.has(i - 1) || near.brand || isSpecificWord(near.w) || /^\d{1,2}$/.test(near.w))) versions.push(token.w);
  });

  const named = units.length > 0 || slugs.some(slug => index.slugs.has(slug));
  const codes = unknown.filter(item => item.kind === 'code');
  const wanted = types.filter(item => !item.fits && !item.refused);
  const bought = plain.search(ALREADY_BOUGHT) >= 0;
  const wantsGoods = ASKS_FOR_GOODS.test(plain.replace(ALREADY_BOUGHT, ' '));
  const logistics = LOGISTICS.test(plain);
  const asksNow = /\b(?:tu van|con hang|con ban|can mua|muon mua|can tim|dang can|dang tim|tim|bao gia|co ban|loai nao|mau nao|con nao|goi y|quan tam|gia (?:bao nhieu|sao|nhieu|bn|the nao)|bao nhieu tien|nhieu tien)\b/.test(plain)
    || wanted.some(item => asksForIt(tokens, item.at, plain));
  // "Đèn nhấp nháy, không sạc được": about goods they own, not a wish for a lamp.
  const support = says(tokens, SUPPORT) && !asksNow;
  // Something is broken and staff must hear of it.
  const fault = support && !WHAT_IF.test(plain) && (says(tokens, FAULTS) || CLAIMS.test(plain));
  const asksSpec = ASKS_SPEC.test(plain);
  // "mic này còn hàng ko": which one is only known from the conversation.
  const pointing = !named && !codes.length && types.length > 0 && types.every(item => {
    let next = item.at + item.phrase.split(' ').length;
    if (/^(?:loai|mau|con|cai|dong|ma)$/.test(tokens[next]?.w || '')) next++;
    const after = tokens[next];
    return after && (POINTING.test(after.w) && !['đo', 'đỏ', 'nay', 'dày', 'dây', 'đầy'].includes(after.a));
  });
  // Words beyond the goods, brand and device: a long sentence that only mentions "đèn" is talk
  // about something, not a request for lamps.
  const typeWords = new Set(types.flatMap(item => item.phrase.split(' ').map((word, n) => item.at + n)));
  const refusesAll = types.length > 0 && types.every(item => item.refused);
  const lives = new Set();
  if (onlyArea) {
    const line = tokens.map(token => token.w).join(' ');
    const wordAt = offset => line.slice(0, offset).split(' ').length - 1;
    for (const match of line.matchAll(LIVES_IN)) for (let i = wordAt(match.index); i <= wordAt(match.index + match[0].length); i++) lives.add(i);
  }
  const chatter = tokens.filter((token, i) => !lives.has(i) && !STOP.has(token.w) && !token.brand && !token.device && !token.mount && !typeWords.has(i)).length;

  const title = isAddress ? null : findTitle(tokens, index);
  let searchable = false;
  if (named || title) searchable = true;
  else if (isAddress && !asksNow) searchable = false;
  else if (codes.length) searchable = true;
  else if (refusesAll || support || (HAS_IT.test(plain) && !asksNow) || ((bought || logistics || asksSpec) && !asksNow)) searchable = false;
  else if (pointing && !/\b(?:tu van|can|tim|muon mua|goi y|loai nao|mau nao|con nao)\b/.test(plain)) searchable = brands.some(brand => brand.sold) && wantsGoods;
  else if (brands.length || wanted.length) searchable = wantsGoods || asksNow || chatter <= 5;
  else if (devices.length) searchable = wantsGoods && (ACCESSORY.test(plain) || types.length > 0);

  return {
    raw, text: rest, plain, tokens, words, isAccented, urls, slugs, price, brands, devices, classes: found.classes, units, unknown, dropped,
    versions, types, wanted, title, contact: PHONE_NUMBER.test(raw), fitsFrom, wantsGoods, asksNow, asksSpec, bought, logistics, support, fault, pointing, excluded, similarTo, isAddress,
    accessory: ACCESSORY.test(plain),
    measures: tokens.filter(token => isMeasure(token.w) && !inUnit.has(token.i)).map(token => token.w),
    hasProduct: searchable
  };
}

module.exports = { NAME_LEVEL, RELATED_TYPES, TYPE_PHRASES, stripGreeting, takeOutNumbers, understand };
