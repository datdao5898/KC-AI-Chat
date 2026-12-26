// The customer's own devices ("Sony A6400", "ip 17 prm", "osmo pocket 3"). The shop sells goods
// that fit them, so in a question they say what the product must work with, and in a product name
// ("... cho iPhone 18 Pro") what it fits.
const { fold, tokenize } = require('./text');

const ROMAN = { mk2: 'ii', mk3: 'iii', mk4: 'iv', mk5: 'v', m2: 'ii', m3: 'iii', m4: 'iv', m5: 'v', '2': 'ii', '3': 'iii', '4': 'iv', '5': 'v' };
const IPHONE_VERSION = '(?:pro max|promax|prm|pm|pro|plus|air|mini|max|e(?= ))';

function iphoneVersion(value = '') {
  const v = value.trim();
  if (/^(?:pro max|promax|prm|pm|max)$/.test(v)) return 'pro max';
  return v;
}

function clean(value = '') {
  return String(value || '').replace(/\s+/g, '');
}

// Every pattern runs on accent-free words joined by single spaces. `read` returns the models named.
const FAMILIES = [
  {
    id: 'iphone', kind: 'phone', label: 'iPhone',
    pattern: new RegExp(` (?:(?:iphone|ifone|ai ?phone)(?: series)?|ip(?= ?\\d))((?: ?\\d{1,2}(?: ?${IPHONE_VERSION})?(?: series)?){0,5}| x[sr]?| se)?(?= )`, 'g'),
    read: match => {
      const text = match[1] || '';
      const out = [];
      for (const part of text.matchAll(new RegExp(`(\\d{1,2}) ?(${IPHONE_VERSION})?( series)?`, 'g'))) {
        out.push([part[1], iphoneVersion(part[2])].filter(Boolean).join(' ') + (part[3] ? ' series' : ''));
      }
      if (!out.length && text.trim()) out.push(text.trim());
      return out;
    }
  },
  {
    id: 'iphone', kind: 'phone', label: 'iPhone', bare: true,
    pattern: / (1[1-9]) ?(pro max|promax|prm)(?= )/g,
    read: match => [`${match[1]} pro max`]
  },
  {
    id: 'samsung', kind: 'phone', label: 'Samsung',
    pattern: / (?:samsung(?: galaxy)?|galaxy)(?: ((?:s|a|m|note) ?\d{1,3}|z ?(?:fold|flip) ?\d?|ultra))?(?: ?(ultra|plus|fe))?(?= )/g,
    read: match => (match[1] ? [clean(match[1]) + (match[2] ? ` ${match[2]}` : '')] : [])
  },
  {
    id: 'android', kind: 'phone', label: 'điện thoại Android',
    pattern: / (oppo|vivo|xiaomi|redmi|realme|huawei|honor|pixel|poco|oneplus)((?: (?:find|reno|note|mate|pura))? [a-z]{0,2}\d{1,3}[a-z]?)?(?: ?(pro max|promax|pro|ultra|plus))?(?= )/g,
    read: match => [[match[1], clean(match[2]), match[3]].filter(Boolean).join(' ')]
  },
  {
    id: 'sony', kind: 'camera', label: 'Sony',
    pattern: / (?:(?:sony )?(?:alpha )?a ?7 ?(?:(?:r|s|c) ?(?:iv|iii|ii|v|m[2-5]|[2-5])?|cr|iv|iii|ii|v|m[2-5])?|(?:sony )?(?:alpha )?a ?6[0-9x]00|(?:sony )?(?:alpha )?6[0-9]00|(?:sony )?zv ?(?:e ?10|e ?1|1f?)(?: ?(?:ii|2|m2))?|(?:sony )?fx ?(?:30|3|6|9)|sony (?:alpha )?a ?(?:9|1)(?: ?(?:iii|ii))?|(?:sony )?rx ?(?:100|10)(?: ?(?:vii|vi|v|iv|iii|ii))?)(?= )/g,
    read: match => [match[0].replace(/ (?:sony|alpha)/g, '').replace(/\s+/g, '').replace(/^6/, 'a6').replace(/^(a7[rsc]?)(m[2-5]|[2-5])$/, (m, base, version) => base + ROMAN[version]).replace(/^zve10(?:2|m2)$/, 'zve10ii')]
  },
  {
    id: 'canon', kind: 'camera', label: 'Canon',
    pattern: / (?:(?:canon )?(?:eos )?r ?(?:50 ?v|50|100|10|5 ?c|5|6|7|8|p|1|3)(?: ?(?:mark|mk) ?(?:iii|ii|2|3)| ii| iii)?|(?:canon )?(?:eos )?(?:\d{3,4}d|[5-9]0d|5d|6d|7d|77d)(?: (?:mark|mk) ?(?:iv|iii|ii|\d))?|(?:canon )?(?:eos )?m ?(?:50|200|100|6|3)(?: ii| mark ii)?)(?= )/g,
    needs: / (?:canon|eos) /,
    alone: /^ (?:\d{3,4}d|[5-9]0d|r50|r10|m50)$/,
    read: match => [match[0].replace(/ (?:canon|eos)/g, '').replace(/\s+/g, '').replace(/m(?:ar)?k/, '')]
  },
  {
    id: 'nikon', kind: 'camera', label: 'Nikon',
    pattern: / (?:(?:nikon )?z ?(?:fc|f|50|30|5|6|7|8|9)(?: ?(?:iii|ii|2|3))?|(?:nikon )?d ?(?:[78]\d0|[357]\d00|[3-6]|500))(?= )/g,
    needs: / nikon /,
    alone: /^ d ?(?:[78]\d0|[357]\d00)$/,
    read: match => [match[0].replace(/ nikon/g, '').replace(/\s+/g, '').replace(/^(z\d)(2|3)$/, (m, base, version) => base + ROMAN[version])]
  },
  {
    id: 'fujifilm', kind: 'camera', label: 'Fujifilm',
    pattern: / (?:(?:fujifilm |fuji )?x ?(?:t ?\d{1,2}|s ?[12]0|h ?[12]s?|e ?[3-5]|m ?5|a ?[57]|pro ?[1-3]|100 ?(?:vi|v|f|t|s))(?: (?:iii|ii))?|(?:fujifilm|fuji) x ?100|(?:fujifilm |fuji )?gfx ?\d{0,3}[a-z]{0,2}(?: ?ii)?|(?:fujifilm|fuji) (?:t ?\d{1,2}|s ?[12]0|h ?2s?|m ?5))(?= )/g,
    read: match => [match[0].replace(/ (?:fujifilm|fuji)/g, '').replace(/\s+/g, '').replace(/^(?=[tshm]\d)/, 'x')]
  },
  {
    id: 'panasonic', kind: 'camera', label: 'Panasonic Lumix',
    pattern: / (?:(?:panasonic|lumix)(?: lumix)?(?: dc)?(?: (?:s5 ?(?:iix|ii)?|s1 ?h?|s9|gh ?\d ?s?|g ?\d{1,3}(?: ii)?))?|gh ?[4-7] ?s?)(?= )/g,
    read: match => [match[0].replace(/ (?:panasonic|lumix|dc)/g, '').replace(/\s+/g, '')].filter(Boolean)
  },
  {
    id: 'blackmagic', kind: 'camera', label: 'Blackmagic',
    pattern: / (?:bmpcc|blackmagic(?: pocket)?|bmd)(?: (\d ?k)(?: ?(pro|g2))?)?(?= )/g,
    read: match => (match[1] ? [clean(match[1]) + (match[2] ? ` ${match[2]}` : '')] : [])
  },
  {
    id: 'action', kind: 'action', label: 'DJI Osmo Action',
    pattern: / (?:(?:dji )?osmo action|(?:dji )?action(?= ?\d)|(?:dji )?osmo(?= [3-6] ))(?: cam(?:era)?)?((?: (?:action )?x?[2-6](?: ?pro)?(?= )){0,4})/g,
    read: match => [...(match[1] || '').matchAll(/([2-6]) ?(pro)?/g)].map(part => [part[1], part[2]].filter(Boolean).join(' '))
  },
  {
    id: 'pocket', kind: 'action', label: 'DJI Osmo Pocket',
    pattern: / (?:dji )?(?:osmo )?pocket((?: ?[2-4]p?(?= )){0,3})(?= )/g,
    read: match => [...(match[1] || '').matchAll(/([2-4]p?)/g)].map(part => part[1])
  },
  { id: 'osmo360', kind: 'action', label: 'DJI Osmo 360', pattern: / (?:dji )?osmo 360(?= )/g, read: () => [] },
  { id: 'osmonano', kind: 'action', label: 'DJI Osmo Nano', pattern: / (?:dji )?osmo nano(?= )/g, read: () => [] },
  {
    id: 'gopro', kind: 'action', label: 'GoPro',
    pattern: / (?:gopro|go pro|hero(?= ?\d))(?: hero)?((?: ?\d{1,2}(?= )){0,5})(?= )/g,
    read: match => [...(match[1] || '').matchAll(/(\d{1,2})/g)].map(part => part[1])
  },
  {
    id: 'insta360', kind: 'action', label: 'Insta360',
    pattern: / (?:insta ?360|insta)(?: one)?(?: (x\d|ace pro|ace|go ?\d|rs|r|luna(?: ultra)?))?(?= )/g,
    read: match => (match[1] ? [match[1]] : [])
  },
  { id: 'insta360', kind: 'action', label: 'Insta360', pattern: / luna ultra(?= )/g, read: () => ['luna ultra'] },
  {
    id: 'ronin', kind: 'gimbal', label: 'DJI RS / Ronin',
    pattern: / (?:(?:dji )?(?:ronin(?: s| sc)?|rsc? ?\d(?: pro| mini)?)(?= ))+/g,
    needs: / (?:dji|ronin|gimbal|gimbals|rs) /,
    alone: /^ rs ?[2-5](?: pro| mini)?$/,
    read: match => [...match[0].matchAll(/ (rsc? ?\d(?: pro| mini)?)(?= |$)/g)].map(part => part[1].replace(/^(rsc?) ?/, '$1 '))
  },
  { id: 'drone', kind: 'drone', label: 'flycam', pattern: / (?:dji )?(?:mavic|avata|flycam|drone)(?: ?\d)?(?: pro| air| mini)?(?= )/g, read: () => [] },
  { id: 'macbook', kind: 'computer', label: 'MacBook', pattern: / (?:macbook|mac ?mini|imac)(?: (?:pro|air))?(?: m\d)?(?= )/g, read: () => [] },
  { id: 'ipad', kind: 'tablet', label: 'iPad', pattern: / ipad(?: (?:pro|air|mini))?(?= )/g, read: () => [] },
  // "bản cho 17pro", "kit 17pr/18pr": last, so "Xiaomi 14 Pro" is taken before.
  { id: 'iphone', kind: 'phone', label: 'iPhone', bare: true, pattern: / (1[1-9]) ?(pro|pr|plus)(?= )/g, read: match => [`${match[1]} ${match[2] === 'pr' ? 'pro' : match[2]}`] }
];

// Words that name a class of device only. They narrow a need ("lens cho điện thoại").
const CLASSES = [
  { kind: 'phone', pattern: / (?:(?<!so )dien thoai|smart ?phones?|smartphones?|phones?|mobile|android|dt)(?= )/g },
  { kind: 'camera', pattern: / (?:may anh|mirrorless|dslr|fullframe|full frame)(?= )/g },
  { kind: 'action', pattern: / (?:action cam(?:era)?s?|camera hanh trinh)(?= )/g },
  { kind: 'computer', pattern: / (?:laptop|may tinh(?! bang)|pc)(?= )/g }
];

function flatWords(text = '') {
  return tokenize(text).map(token => token.w);
}

// "iPhone từ dòng 7", "iPhone 12 trở lên", "iPhone 13 đến 17": which generations a page covers.
function iphoneSpans(words = []) {
  const flat = ` ${words.join(' ')} `;
  const spans = [];
  for (const match of flat.matchAll(/ (?:iphone|ip) (?:tu |from )?(?:dong |doi |series )?(\d{1,2})(?: (?:pro max|pro|plus|mini))? (?:den|toi|to|-) (?:dong |doi |iphone |ip )?(\d{1,2})(?= )/g)) spans.push({ from: Number(match[1]), to: Number(match[2]) });
  for (const match of flat.matchAll(/ (?:tu |from )(?:dong |doi )?(?:iphone|ip) (\d{1,2})(?= )| (?:iphone|ip) (?:tu |from )(?:dong |doi |series )?(\d{1,2})(?= )| (?:iphone|ip) (\d{1,2})(?: series)? (?:tro len|tro di|and (?:up|later|above|newer)|or (?:later|newer|above))(?= )/g)) {
    const from = Number(match[1] || match[2] || match[3]);
    if (!spans.some(span => span.from === from)) spans.push({ from, to: 99 });
  }
  return spans.filter(span => span.from >= 4 && span.to >= span.from);
}

// { devices: [{ id, kind, label, models, from, to }], classes: ['phone', ...] } with token positions.
function extractDevices(text = '', { names = false } = {}) {
  const words = Array.isArray(text) ? text : flatWords(text);
  const flat = ` ${words.join(' ')} `;
  const startToToken = new Map();
  let offset = 0;
  words.forEach((word, index) => { startToToken.set(offset, index); offset += word.length + 1; });
  const taken = new Array(words.length).fill(false);
  const devices = [];
  for (const family of FAMILIES) {
    if (names && family.bare) continue;
    if (family.needs && !family.needs.test(flat) && !family.alone) continue;
    family.pattern.lastIndex = 0;
    for (const match of flat.matchAll(family.pattern)) {
      const spanText = match[0];
      if (family.needs && !family.needs.test(flat) && !family.alone.test(spanText)) continue;
      const from = startToToken.get(match.index);
      if (from === undefined) continue;
      const count = spanText.trim().split(' ').length;
      const to = from + count;
      if (taken.slice(from, to).some(Boolean)) continue;
      for (let i = from; i < to; i++) taken[i] = true;
      devices.push({ id: family.id, kind: family.kind, label: family.label, models: family.read(match) || [], from, to });
    }
  }
  // "Sony", "Canon" ... on their own still say which mount the customer needs.
  words.forEach((word, index) => {
    const id = { sony: 'sony', canon: 'canon', nikon: 'nikon', fujifilm: 'fujifilm', fuji: 'fujifilm', panasonic: 'panasonic', lumix: 'panasonic', leica: 'leica' }[word];
    if (!id || taken[index]) return;
    taken[index] = true;
    devices.push({ id, kind: 'camera', label: word, models: [], from: index, to: index + 1 });
  });
  const classes = CLASSES.filter(item => { item.pattern.lastIndex = 0; return item.pattern.test(flat); }).map(item => item.kind);
  devices.forEach(device => { if (!classes.includes(device.kind)) classes.push(device.kind); });
  return { devices: devices.sort((a, b) => a.from - b.from), classes };
}

function deviceName(device = {}) {
  return [device.label, device.models?.[0]].filter(Boolean).join(' ');
}

// Does a product that names `offered` devices fit the customer's `wanted` device?
// 'yes' the model is named, 'family' only the brand / class is, 'no' other models are named,
// '' the product names nothing of the kind.
function deviceFit(wanted, offered = []) {
  const same = offered.filter(item => item.id === wanted.id);
  if (!same.length) return '';
  const models = same.flatMap(item => item.models);
  if (!wanted.models.length) return 'yes';
  if (!models.length) return 'family';
  const norm = value => fold(value).replace(/\s+/g, '');
  // "sony a7" without a generation can be any of them.
  if (wanted.models.every(want => /^a7[rsc]?$/.test(norm(want))) && models.some(model => norm(model).startsWith(norm(wanted.models[0])))) return 'family';
  for (const want of wanted.models) {
    if (models.some(model => norm(model) === norm(want))) return 'yes';
    const number = want.match(/^\d{1,2}/)?.[0];
    if (wanted.id === 'iphone' && number && models.some(model => /series/.test(model) && model.startsWith(number))) return 'yes';
  }
  return 'no';
}

module.exports = { deviceFit, deviceName, extractDevices, iphoneSpans };
