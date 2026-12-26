// Picks, from one product page, the passages that answer the question asked, instead of the first
// 800 characters of the description. Also says when the page does not mention what was asked, so
// the answer is "em kiểm tra lại" and not a guess.
const { cleanAccent, fold, sameWord, tokenize } = require('./text');
const { STOP } = require('./lexicon');
const { deviceFit, deviceName, extractDevices, iphoneSpans } = require('./devices');
const { passagesFromHtml, passagesFromText } = require('./pageText');

// What customers ask about a product. `ask`: how they say it; `find`: how pages say it.
const FACETS = [
  { id: 'box', label: 'phụ kiện / bộ sản phẩm gồm gì', kinds: ['box'],
    ask: ['có kèm', 'đi kèm', 'kèm theo', 'kèm sẵn', 'bao gồm', 'gồm những gì', 'gồm gì', 'gồm có', 'trong hộp', 'full box', 'fullbox', 'full set', 'fullset', '1 set', 'nguyên bộ', 'phụ kiện gồm', 'có sẵn dây', 'có dây kèm', 'tặng kèm', 'in the box', 'included', 'come with', 'đã có'],
    find: ['package', 'package contents', 'packing list', 'in the box', 'included', 'bộ sản phẩm', 'trong hộp', 'đi kèm', 'kèm theo', 'kèm sẵn', 'tặng kèm', 'trọn bộ', 'phụ kiện gồm', 'bao gồm'] },
  { id: 'battery', label: 'pin / thời gian dùng', ask: ['pin', 'battery', 'dùng được bao lâu', 'dùng bao lâu', 'xài bao lâu', 'được bao lâu', 'thời lượng', 'thời gian sử dụng', 'live liên tục', 'trụ được', 'mấy tiếng', 'bao nhiêu tiếng', 'mah'],
    find: ['pin', 'battery', 'mah', 'thời lượng', 'thời gian sử dụng', 'thời gian hoạt động', 'giờ', 'hours', 'wh', 'standby', 'working time', 'recording time', 'runtime', 'run time'] },
  { id: 'charge', label: 'sạc / nguồn điện', ask: ['sạc', 'charge', 'charging', 'sạc dự phòng', 'cắm điện', 'nguồn', 'nguồn điện', 'power bank', 'adapter', 'np f', 'npf', 'v mount', 'điện áp'],
    find: ['sạc', 'nguồn', 'charging', 'power', 'adapter', 'type-c', 'usb-c', 'pd', 'dc', 'np-f', 'npf', 'v-mount', 'v mount', '5v', '9v', '12v'] },
  { id: 'range', label: 'khoảng cách / phạm vi', ask: ['khoảng cách', 'tầm xa', 'thu xa', 'bao xa', 'xa bao nhiêu', 'phạm vi', 'range', 'bao nhiêu mét', 'mấy mét'],
    find: ['khoảng cách', 'tầm xa', 'thu xa', 'phạm vi', 'range', 'distance', 'truyền xa', 'cự ly', 'los'] },
  { id: 'weight', label: 'trọng lượng', ask: ['nặng', 'trọng lượng', 'khối lượng', 'weight', 'nặng bao nhiêu', 'nhẹ', 'cân nặng', 'mấy kg', 'mấy ký'],
    find: ['trọng lượng', 'khối lượng', 'nặng', 'weight', 'nhẹ', 'cân nặng'] },
  { id: 'size', label: 'kích thước / chiều dài', ask: ['kích thước', 'dài bao nhiêu', 'cao bao nhiêu', 'rộng bao nhiêu', 'to bao nhiêu', 'size', 'chiều cao', 'chiều dài', 'dài tối đa', 'cao tối đa', 'lọt lòng', 'mấy inch', 'bao nhiêu inch', 'kích cỡ', 'cao nhất', 'gấp gọn', 'dimensions'],
    find: ['kích thước', 'chiều cao', 'chiều dài', 'chiều rộng', 'dimensions', 'dimension', 'length', 'height', 'width', 'size', 'lọt lòng', 'gấp gọn', 'mở rộng', 'đường kính', 'dài', 'cao', 'inch', 'kéo dài'] },
  { id: 'load', label: 'tải trọng', ask: ['tải trọng', 'chịu tải', 'chịu lực', 'chịu được', 'tải được', 'tải bao nhiêu', 'payload', 'đỡ được', 'chịu nổi', 'gánh'],
    find: ['tải trọng', 'chịu tải', 'chịu lực', 'tải', 'payload', 'load', 'tải tối đa'] },
  { id: 'brightness', label: 'độ sáng', ask: ['độ sáng', 'sáng không', 'nit', 'nits', 'lux', 'lumen', 'ngoài trời', 'ngoài nắng', 'sáng bao nhiêu', 'brightness'],
    find: ['độ sáng', 'nit', 'nits', 'lux', 'lumen', 'cd', 'brightness', 'ngoài trời', 'chiếu sáng', 'quang thông'] },
  { id: 'power', label: 'công suất', ask: ['công suất', 'watt', 'bao nhiêu w', 'mấy w', 'power', 'wattage'], find: ['công suất', 'watt', 'power', 'tiêu thụ'] },
  { id: 'color', label: 'nhiệt độ màu / màu ánh sáng', ask: ['nhiệt độ màu', 'nhiệt màu', 'kelvin', 'cri', 'tlci', 'rgb', 'đổi màu', 'bi color', 'ánh sáng vàng', 'ánh sáng trắng', 'chỉnh màu'],
    find: ['nhiệt độ màu', 'nhiệt màu', 'kelvin', 'cri', 'tlci', 'rgb', 'rgbww', 'bi-color', 'color temperature', 'colour temperature', 'dải màu', 'cct', 'hsi'] },
  { id: 'video', label: 'độ phân giải / quay phim', ask: ['độ phân giải', '4k', '2k', '1080p', 'full hd', 'fps', 'khung hình', 'quay nét', 'resolution', 'bao nhiêu chấm', 'megapixel', 'mp'],
    find: ['độ phân giải', '4k', '1080p', 'fps', 'resolution', 'full hd', 'khung hình', 'megapixel', 'mp'] },
  { id: 'sensor', label: 'cảm biến', ask: ['cảm biến', 'sensor', 'cmos'], find: ['cảm biến', 'sensor', 'cmos'] },
  { id: 'optics', label: 'ống kính / góc nhìn / zoom', ask: ['góc nhìn', 'góc rộng', 'tiêu cự', 'khẩu độ', 'zoom', 'fov', 'lấy nét', 'autofocus', 'auto focus', 'xoá phông', 'xóa phông', 'macro', ],
    find: ['góc nhìn', 'góc rộng', 'tiêu cự', 'khẩu độ', 'zoom', 'fov', 'lấy nét', 'autofocus', 'focus', 'xoá phông', 'xóa phông', 'macro', 'angle of view', 'field of view', 'aperture', 'focal length'] },
  { id: 'thread', label: 'đường kính filter', ask: ['phi bao nhiêu', 'phi mấy', 'phi nhiêu', 'filter bao nhiêu', 'filter phi', 'filter size', 'filter mấy', 'kính lọc phi', 'kính lọc bao nhiêu', 'đường kính'],
    find: ['filter', 'kính lọc', 'đường kính'] },
  { id: 'connect', label: 'kết nối / cổng cắm', ask: ['kết nối', 'cổng', 'cắm vào', 'cắm được', 'cắm', 'hdmi', 'usb', 'type c', 'type-c', 'usb c', 'lightning', '3.5mm', 'jack', 'bluetooth', 'wifi', 'wi-fi', 'sdi', 'ndi', 'xlr', 'có dây', 'không dây', 'đầu chuyển', 'receiver', 'dây trs'],
    find: ['kết nối', 'cổng', 'connect', 'interface', 'input', 'output', 'ngõ ra', 'ngõ vào', 'đầu ra', 'đầu vào', 'port', 'ports', 'wireless'] },
  { id: 'noise', label: 'chống ồn', ask: ['chống ồn', 'lọc ồn', 'khử ồn', 'giảm ồn', 'tạp âm', 'tiếng ồn', 'lọc tạp âm', 'noise', 'ồn'], find: ['chống ồn', 'lọc ồn', 'khử ồn', 'giảm ồn', 'khử tiếng ồn', 'noise', 'enc', 'tiếng ồn', 'tạp âm'] },
  { id: 'pattern', label: 'hướng thu âm', ask: ['cardioid', 'đa hướng', 'định hướng', 'hướng thu', 'thu mấy hướng', 'omni', 'supercardioid', 'búp hướng'], find: ['cardioid', 'đa hướng', 'định hướng', 'hướng thu', 'omnidirectional', 'polar', 'directivity', 'pickup pattern', 'búp hướng', 'supercardioid'] },
  { id: 'water', label: 'chống nước', ask: ['chống nước', 'chống mưa', 'ngấm nước', 'lặn', 'ip67', 'ipx', 'waterproof', 'đi mưa'], find: ['chống nước', 'waterproof', 'ip67', 'ip68', 'ipx4', 'ip54', 'lặn', 'kháng nước', 'chống mưa', 'water resistant', 'water resistance'] },
  { id: 'app', label: 'ứng dụng / phần mềm', ask: ['app', 'phần mềm', 'ứng dụng', 'software', 'firmware', 'cài đặt', 'driver'], find: ['app', 'phần mềm', 'ứng dụng', 'software', 'firmware', 'driver'] },
  { id: 'tracking', label: 'theo dõi / tracking', ask: ['theo dõi', 'tracking', 'bám theo', 'tự xoay', 'xoay theo', 'ai tracking', 'auto framing', 'nhận diện'], find: ['theo dõi', 'tracking', 'bám', 'auto framing', 'nhận diện', 'cử chỉ'] },
  { id: 'rotate', label: 'góc xoay', ask: ['xoay', 'quay 360', '360 độ', '360', 'xoay dọc', 'quay dọc', 'gập'], find: ['xoay', '360', 'nghiêng', 'góc xoay', 'dọc', 'ngang', 'gập', 'rotation', 'tilt', 'swivel'] },
  { id: 'material', label: 'chất liệu', ask: ['chất liệu', 'làm bằng', 'vật liệu', 'nhôm', 'carbon', 'nhựa', 'kim loại', 'material'], find: ['chất liệu', 'vật liệu', 'hợp kim', 'nhôm', 'carbon', 'nhựa', 'material', 'thép'] },
  { id: 'mount', label: 'ngàm / cách gắn', ask: ['ngàm', 'mount', 'bowens', 'hotshoe', 'hot shoe', 'cold shoe', 'ốc 1/4', 'ren', 'gắn vào', 'gắn được', 'lắp vào', 'lắp được', 'lắp', 'magsafe', 'nam châm', 'arca'],
    find: ['ngàm', 'mount', 'bowens', 'hot shoe', 'hotshoe', 'cold shoe', 'cold-shoe', '1/4', '3/8', 'ren', 'magsafe', 'nam châm', 'từ tính', 'arca', 'gắn', 'lắp'] },
  { id: 'fit', label: 'tương thích', kinds: ['fit'], ask: ['dùng cho', 'dùng được cho', 'dùng được', 'xài được', 'xài cho', 'dùng dc', 'tương thích', 'hỗ trợ', 'phù hợp', 'compatible', 'work with', 'support', 'gắn cho', 'dùng với', 'lắp cho'],
    find: ['tương thích', 'hỗ trợ', 'dành cho', 'phù hợp', 'compatible', 'dùng cho', 'dùng với'] },
  { id: 'remote', label: 'điều khiển từ xa', ask: ['remote', 'điều khiển', 'điều khiển từ xa'], find: ['remote', 'điều khiển từ xa', 'điều khiển', 'bluetooth'] },
  { id: 'howto', label: 'cách sử dụng', ask: ['cách dùng', 'cách sử dụng', 'hướng dẫn', 'cách kết nối', 'làm sao để', 'sử dụng thế nào', 'cài thế nào', 'how to', 'setup', 'set up'], find: ['hướng dẫn', 'cách', 'bước', 'cài đặt', 'nhấn', 'kết nối', 'thiết lập'] },
  { id: 'warranty', label: 'bảo hành', ask: ['bảo hành', 'warranty'], find: ['bảo hành', 'warranty'] },
  { id: 'origin', label: 'xuất xứ', ask: ['xuất xứ', 'sản xuất ở đâu', 'nước nào', 'made in', 'hãng nào'], find: ['xuất xứ', 'sản xuất', 'made in', 'thương hiệu', 'nơi sản xuất'] },
  { id: 'use', label: 'nhu cầu sử dụng', ask: ['phù hợp với', 'ai nên', 'dùng để', 'quay tiktok', 'livestream', 'quay vlog', 'phòng thu', 'hội nghị', 'họp', 'podcast', 'gaming'], find: ['phù hợp', 'livestream', 'vlog', 'tiktok', 'họp', 'podcast', 'ai nên', 'dành cho', 'phòng thu', 'gaming'] },
  { id: 'versions', label: 'khác nhau giữa các bản', ask: ['khác gì', 'khác nhau', 'khác biệt', 'so sánh', 'so với', 'difference', 'hơn gì'], find: ['phiên bản', 'khác', 'so với', 'nâng cấp', 'bản'] }
].map(facet => ({ ...facet, ask: facet.ask.map(splitWords), find: facet.find.map(splitWords) }));

function splitWords(phrase) {
  return tokenize(phrase).map(token => token.a);
}

// Prices, tax and shop promotions change; they come from the catalog and the policy file only.
const NOT_EVIDENCE = /(?:\bvat\b|hóa đơn|hoá đơn|giá (?:đã|bán|chỉ|ưu đãi|gồm|tốt)|ưu đãi|khuyến mãi|khuyến mại|giảm giá|zalo|hotline|fanpage|trả góp|freeship|miễn phí (?:ship|giao|vận)|liên hệ (?:ngay|kingcom|newlite)|đặt hàng|mua (?:ngay|hàng) |theo dõi (?:kênh|zalo)|\d{4}[ .]?\d{3}[ .]?\d{3}\b)/i;
const DULL = /^(?:thuong hieu|hang|model|ma san pham|ten san pham|xuat xu|sku|bao hanh|loai san pham|loai|san pham|nha san xuat|mau|mau sac)\b/;

function withoutOffers(text = '') {
  if (!NOT_EVIDENCE.test(text)) return text;
  return text.split(/(?<=[.!?])\s+/).filter(sentence => !NOT_EVIDENCE.test(sentence)).join(' ');
}

const PREPARED = new WeakMap();

// The passages of a product, ready to be matched. `row.passages` comes from the page (see
// pageStore.js); without it the catalog description is cut up the same way.
function preparedPassages(row = {}) {
  let list = PREPARED.get(row);
  if (list) return list;
  const source = Array.isArray(row.passages) && row.passages.length ? row.passages
    : row.body_html ? passagesFromHtml(row.body_html)
      : passagesFromText(String(row.description || row.content || row.details || '').split(/\n*Biến thể:/)[0]);
  list = source.map((item, order) => {
    const text = withoutOffers(item.text);
    if (!text) return null;
    const body = tokenize(text);
    const head = tokenize(item.title || '');
    const colon = item.kind === 'spec' || /^[^:]{2,45}:\s/.test(text) ? text.indexOf(':') : -1;
    return {
      kind: item.kind, title: item.title || '', text, order,
      label: colon > 0 ? fold(text.slice(0, colon)).trim() : '',
      body, head, size: body.length,
      labelSize: colon > 0 ? tokenize(text.slice(0, colon)).length : 0
    };
  }).filter(Boolean);
  PREPARED.set(row, list);
  return list;
}

function hasPhrase(tokens, phrase) {
  outer: for (let i = 0; i + phrase.length <= tokens.length; i++) {
    for (let n = 0; n < phrase.length; n++) if (!sameWord(tokens[i + n], phrase[n])) continue outer;
    return i;
  }
  return -1;
}

function askedFacets(tokens) {
  const found = [];
  for (const facet of FACETS) {
    const hits = facet.ask.filter(phrase => hasPhrase(tokens, phrase) >= 0);
    if (hits.length) found.push({ ...facet, hits, weight: Math.max(...hits.map(phrase => phrase.length)) });
  }
  // "có kèm pin không" asks what is in the box, about the battery: both count.
  return found.sort((a, b) => b.weight - a.weight).slice(0, 5);
}

// Words of the question that describe what is asked, not the product or the courtesy around it.
function questionTerms(reading, row) {
  const own = new Set(tokenize(row.name || row.title || '').map(token => token.w));
  const inUnit = new Set((reading.units || []).flatMap(unit => unit.positions || []));
  return (reading.tokens || []).filter(token => !STOP.has(token.w) && !token.brand && !inUnit.has(token.i)
    && (token.w.length > 1 || /\d/.test(token.w)) && !(own.has(token.w) && !/\d/.test(token.w) && (reading.types || []).some(type => token.i >= type.at && token.i < type.at + type.phrase.split(' ').length)));
}

// passages: best first; missing: what was asked and the page does not mention.
function selectPassages(row, reading, { limit = 7, maxChars = 1300 } = {}) {
  const list = preparedPassages(row);
  const facets = askedFacets(reading.tokens || []);
  if (!list.length) return { passages: [], facets, missing: facets.filter(facet => facet.id !== 'versions').map(facet => facet.label), general: !facets.length };
  const terms = questionTerms(reading, row);
  const total = list.length;
  const counts = terms.map(term => list.filter(item => item.body.some(token => sameWord(term, token.a)) || item.head.some(token => sameWord(term, token.a))).length);
  const average = list.reduce((sum, item) => sum + item.size, 0) / total;
  const met = new Set();

  const scored = list.map(item => {
    let score = 0;
    let direct = 0;
    terms.forEach((term, n) => {
      if (!counts[n]) return;
      const weight = Math.min(3, Math.log(1 + total / counts[n]));
      const at = item.body.findIndex(token => sameWord(term, token.a));
      if (at >= 0) { score += weight * (at < item.labelSize ? 1.4 : 1); direct++; }
      else if (item.head.some(token => sameWord(term, token.a))) { score += weight * 0.5; direct++; }
      const next = terms[n + 1];
      if (next && next.i === term.i + 1 && at >= 0 && item.body[at + 1] && sameWord(next, item.body[at + 1].a)) score += 1.2;
    });
    let facetScore = 0;
    for (const facet of facets) {
      let best = 0;
      for (const phrase of facet.find) {
        const at = hasPhrase(item.body, phrase);
        if (at >= 0) best = Math.max(best, at < item.labelSize ? 3.2 : 1.8);
        else if (hasPhrase(item.head, phrase) >= 0) best = Math.max(best, 1.2);
      }
      if (facet.kinds?.includes(item.kind)) best = Math.max(best, 2.6);
      if (best) met.add(facet.id);
      facetScore += best * (facet.weight > 1 ? 1.15 : 1);
    }
    score += facetScore;
    if (!score) return { item, score: 0 };
    score *= item.kind === 'spec' ? 1.2 : item.kind === 'faq' ? 1.1 : 1;
    score /= 0.75 + 0.25 * Math.max(0.4, item.size / average);
    return { item, score, direct };
  }).filter(entry => entry.score > 0).sort((a, b) => b.score - a.score || a.item.order - b.item.order);

  const picked = [];
  let used = 0;
  const top = scored[0]?.score || 0;
  const wantsBox = facets.some(facet => facet.id === 'box');
  const take = (item, room) => {
    if (picked.includes(item) || used + item.text.length > room) return false;
    picked.push(item);
    used += item.text.length;
    return true;
  };
  // The box list is one answer: never half of it.
  if (wantsBox) list.filter(item => item.kind === 'box').slice(0, 14).forEach(item => take(item, maxChars * 0.7));
  for (const { item, score } of scored) {
    if (picked.length >= limit + (wantsBox ? 8 : 0) || score < Math.max(1.1, top * 0.4)) break;
    take(item, maxChars);
  }
  const missing = facets.filter(facet => !met.has(facet.id) && !['versions', 'use', 'howto', 'fit', 'mount'].includes(facet.id)).map(facet => facet.label);
  return { passages: picked, facets, missing, general: !facets.length && !picked.length };
}

// The numbers a salesperson would name first.
function keySpecs(row, { limit = 8, maxChars = 700, skip = [] } = {}) {
  const list = preparedPassages(row);
  const rows = list.filter(item => item.kind === 'spec' && item.label && !DULL.test(item.label) && item.text.length <= 170 && !skip.includes(item));
  const source = rows.length >= 3 ? rows
    : [...rows, ...list.filter(item => !skip.includes(item) && !rows.includes(item) && item.kind === 'text' && item.text.length >= 12 && item.text.length <= 230)];
  const out = [];
  let used = 0;
  for (const item of source) {
    if (out.length >= limit || used + item.text.length > maxChars) break;
    out.push(item);
    used += item.text.length;
  }
  return out;
}

// Whether the customer's own device is named by the product or its page.
function deviceAnswer(row, doc, devices = []) {
  if (!devices.length) return [];
  const list = preparedPassages(row);
  return devices.map(device => {
    const byName = doc ? deviceFit(device, doc.devices || []) : '';
    const name = deviceName(device);
    if (byName === 'yes' && device.models.length) return { name, state: 'yes', text: `Tên sản phẩm ghi dùng cho ${name}.` };
    let family = null;
    for (const item of list) {
      if (item.devices === undefined) {
        const words = item.body.map(token => token.w);
        item.devices = extractDevices(words).devices;
        item.spans = iphoneSpans(words);
        item.negative = /(?:không|chưa) (?:hỗ trợ|tương thích|dùng được|phù hợp|gắn được|khuyến nghị)|ngoại trừ|trừ (?:các )?(?:dòng|mẫu)/i.test(item.text);
      }
      if (!item.devices.length) continue;
      const number = device.id === 'iphone' ? Number((device.models[0] || '').match(/^\d{1,2}/)?.[0]) : 0;
      const spanned = number && item.spans.some(span => number >= span.from && number <= span.to);
      const fit = spanned ? 'yes' : deviceFit(device, item.devices);
      if (fit === 'yes') return { name, state: item.negative ? 'said' : 'yes', text: `Trang sản phẩm có nhắc ${name}: "${item.text.slice(0, 260)}"` };
      if (fit === 'family' && !family) family = item;
    }
    if (family) return { name, state: 'family', text: `Trang sản phẩm chỉ ghi chung, không nêu riêng ${name}: "${family.text.slice(0, 220)}"` };
    const named = [...new Set((doc?.devices || []).map(deviceName))].slice(0, 6).join(', ');
    if (byName === 'no') return { name, state: 'no', text: `Tên sản phẩm chỉ ghi cho ${named}, KHÔNG ghi ${name}: không được khẳng định dùng được cho ${name}.` };
    return { name, state: 'unknown', text: `Trang sản phẩm không nhắc ${name}: chỉ nêu điều kiện trang có ghi (ngàm, cổng cắm, kích thước, tải trọng), không khẳng định chắc chắn dùng được.` };
  });
}

function passageLine(item) {
  const title = item.kind === 'faq' ? `Hỏi: ${item.title} Đáp: ` : item.kind === 'box' ? 'Bộ sản phẩm: ' : '';
  return `${title}${item.text}`.replace(/\s+/g, ' ').trim();
}

// Lines of the evidence for one product. `depth`: full (the product asked about), brief (one of several).
function productEvidence(row, reading, { doc = null, depth = 'full', maxChars = 1900 } = {}) {
  const brief = depth === 'brief';
  const chosen = selectPassages(row, reading, brief ? { limit: 2, maxChars: 300 } : { limit: 8, maxChars: Math.round(maxChars * 0.7) });
  const lines = [];
  if (chosen.passages.length) {
    const box = chosen.passages.filter(item => item.kind === 'box').sort((a, b) => a.order - b.order);
    const rest = chosen.passages.filter(item => item.kind !== 'box');
    if (box.length) lines.push(`Bộ sản phẩm gồm: ${box.map(item => item.text.replace(/[;.\s]+$/, '')).join('; ')}`);
    rest.forEach(item => lines.push(passageLine(item)));
  }
  const used = lines.join('').length;
  const specs = keySpecs(row, brief ? { limit: 3, maxChars: 260 - Math.min(used, 200), skip: chosen.passages }
    : { limit: chosen.passages.length ? 7 : 16, maxChars: Math.max(300, maxChars - used), skip: chosen.passages });
  const compat = brief ? [] : deviceAnswer(row, doc, reading.devices || []);
  return { ...chosen, lines, specs: specs.map(passageLine), compat };
}

module.exports = { FACETS, NOT_EVIDENCE, askedFacets, cleanAccent, deviceAnswer, keySpecs, preparedPassages, productEvidence, selectPassages };
