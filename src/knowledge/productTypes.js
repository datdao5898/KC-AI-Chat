// What kind of goods a product is, and what kind a customer asks for.
//
// The store's own categories are a good hint but mixed ("Accessories", "Studio Lightning" holds
// lamps, bags and softboxes), so the name decides first: "Softbox dành cho đèn ..." is a softbox,
// "Chân đèn" is a stand, "Túi đựng gimbal" is a bag. The store category fills in the rest.
const { cleanAccent, fold } = require('./text');

const LABELS = Object.freeze({
  mic: 'micro',
  mixer: 'mixer / sound card',
  headphone: 'tai nghe',
  speaker: 'loa / máy trợ giảng',
  intercom: 'intercom (liên lạc nội bộ)',
  lens: 'ống kính máy ảnh',
  phone_lens: 'ống kính cho điện thoại',
  lens_adapter: 'ngàm chuyển ống kính',
  filter: 'kính lọc (filter)',
  light: 'đèn',
  flash: 'đèn flash',
  light_mod: 'phụ kiện tản sáng',
  light_stand: 'chân đèn',
  tripod: 'tripod / chân máy',
  selfie_stick: 'gậy selfie',
  tripod_head: 'đầu tripod',
  arm: 'tay arm / giá đỡ',
  phone_mount: 'kẹp điện thoại',
  phone_grip: 'tay cầm chụp ảnh điện thoại',
  cage: 'khung máy ảnh / L-bracket',
  rig: 'phụ kiện gắn máy (tay cầm, ngàm, plate)',
  gimbal: 'gimbal chống rung',
  gimbal_accessory: 'phụ kiện gimbal',
  slider: 'slider',
  monitor: 'màn hình',
  selfie_monitor: 'màn hình phụ selfie',
  screen_protector: 'miếng dán / kính cường lực',
  webcam: 'webcam / camera',
  switcher: 'bàn trộn hình / thiết bị livestream',
  converter: 'bộ chia, bộ chuyển đổi tín hiệu',
  wireless_video: 'bộ truyền hình không dây',
  battery: 'pin / sạc / nguồn',
  cable: 'cáp / đầu chuyển',
  bag: 'balo / túi / vali',
  dry_cabinet: 'tủ chống ẩm',
  fog: 'máy tạo khói',
  cooler: 'tản nhiệt',
  fan: 'quạt / máy thổi',
  teleprompter: 'máy nhắc chữ',
  cleaning: 'dụng cụ vệ sinh',
  remote: 'điều khiển / remote',
  tablet: 'máy tính bảng',
  projector: 'máy chiếu',
  tool: 'dụng cụ sửa chữa',
  action_accessory: 'phụ kiện action camera',
  computer_accessory: 'phụ kiện máy tính',
  combo: 'combo'
});

// Read on the accent-free name with every separator turned into one space. The earliest match in
// the part before "cho / dành cho / for" wins; on a tie the longer phrase does.
const NAME_RULES = [
  ['dry_cabinet', /\b(?:(?:tu|hop|may) (?:hut )?chong am|(?:may|cuc|tui) hut am|hut am|dry (?:cabinet|box)|tu bao quan)\b/],
  ['bag', /\b(?:tui(?! khi)|balo|ba lo|backpack(?! (?:strap|mount|clip))|(?:gimbal |sling |lens |camera )?bag|vali|hop (?:dung|bao ve)|sling bag|(?:lens |cinema lens )?hard(?:shell)? case|(?:rolling|carrying|flight|trolley|storage|protector|carry) (?:case|box))\b/],
  ['light_stand', /\b(?:chan (?:de )?den|light ?stands?(?! adapter)|c stand|chan boom)\b/],
  ['tripod_head', /\b(?:dau (?:bi|tripod|dau|xoay|chan may|pan)|ball ?heads?|fluid head|pan head|video head|gimbal head|panorama)\b/],
  ['selfie_stick', /\b(?:gay(?: \w+){0,2} (?:selfie|tu suong)|gay (?:chup hinh|chup anh|tu tinh|selfie|tu suong)|selfie stick)\b/],
  ['tripod', /\b(?:tripods?(?! (?:cold shoe|bowl|collar|plate|mount))|chan may|monopod?|gay noi dai(?=.*\b(?:tripod|monopod?)\b)|chan de(?: \w+){0,3} (?:bach tuoc|selfie|de ban|may anh)|bach tuoc|chan 3)\b/],
  ['phone_lens', /\b(?:ong kinh|lens|len|macro|tele)\b.*\b(?:dien thoai|smartphone|smart ?phone|mobile|phone|iphone)\b|\bmaster optics\b/],
  ['phone_grip', /\b(?:(?:bang )?tay cam chup (?:anh|hinh)|bang tay cam(?! (?:go|cho may anh))|master grip|capgrip|(?:phone|smart ?phone) (?:hand ?)?grip)\b/],
  ['phone_mount', /\b(?:(?:ngam|kep|gia do|gia kep|gia treo|ga|de|mount|phone tripod)(?: \w+){0,6} (?:dien thoai|smartphone|iphone)|(?:phone|smart ?phone) (?:clamp|holder|mount|tripod mount|vise|clip))\b/],
  ['screen_protector', /\b(?:cuong luc|mieng dan|dan (?:bao ve )?man hinh|screen protector|protector film)\b/],
  ['selfie_monitor', /\b(?:man hinh (?:phu )?selfie|man hinh phu|selfie monitor|selfie screen|xview|vlog monitor)\b/],
  ['cage', /\b(?:khung(?! (?:phong|treo|gap))|cage|half cage|l (?:bracket|plate|shape)|chu l)\b/],
  ['slider', /\b(?:slider|thanh truot|ray truot|truot)\b/],
  ['gimbal_accessory', /\b(?:phu kien|tay cam(?: \w+){0,3}|handle|handgrip|transmount|mount|plate|remote|focus)(?: \w+){0,6} (?:gimbal|weebill|crane|smooth|dji rs|ronin)\b/],
  ['gimbal', /\b(?:gimbal|tay cam chong rung|chong rung|stabili[sz]er|weebill|(?<!jib )crane|smooth(?= ?\d|\s?x| ?q)|isteady)\b/],
  ['lens_adapter', /\b(?:ngam (?:chuyen|adapter)|(?:lens )?mount adapter|lens adapter|adapter ring|tele ?converter|extension tube|speed ?booster|macro tube|ong chuyen|ngam noi ong)\b/],
  ['filter', /\b(?:filters?|kinh loc|cpl|mcuv|uv|gnd|step up|nd\d*|black mist|lens cap|nap (?:lens|ong kinh)|(?:square )?lens hood)\b/],
  ['light_mod', /\b(?:soft ?box|lantern|diffus(?:er|ion)|o (?:du )?phan tan|phan tan anh sang|tan sang|reflector|hat (?:sang|tan)|to ong|grid|snoot|fresnel|barn ?doors?|gel|gobo|projection|projector mount|umbrella|parabolic|eggcrate|light dome|choa(?: den)?|luoi tan|spotlight (?:mount|attachment)|ngam bowens|bowens mount)\b/],
  ['flash', /\b(?:flash|speed ?light|speedlite|strobe)\b/],
  ['cooler', /\b(?:tan nhiet|cooler|cooling)\b/],
  ['fan', /\b(?:quat|may thoi|thoi bui|blower|air duster|turbo fan|fan)\b/],
  ['fog', /\b(?:tao khoi|smoke|fog|haze|filmog|fimog|dung dich tao)\b/],
  ['teleprompter', /\b(?:nhac chu|teleprompter|prompter)\b/],
  ['intercom', /\b(?:intercom|lien lac|solidcom|xtalk)\b/],
  ['mixer', /\b(?:sound ?card|(?:usb )?audio (?:interface|mixer|console)|usb interface|(?:ban|bo|may) tron am(?: thanh)?|bo chuyen(?: doi)? am thanh|maonocaster|(?:ban )?mixer am thanh|tron am(?: thanh)?|ban tron am|podcast (?:console|mixer)|ampligame (?:sc|v)\d*)\b/],
  ['headphone', /\b(?:tai nghe|headphones?|headset|earphones?|in ear)\b/],
  ['speaker', /\b(?:loa|speaker|spearker|tro giang|voice amplifier)\b/],
  ['mic', /\b(?:micro|microphone|mic|micrô|thu am|lavalier|lavmicro|shotgun|smartmic|vmic|uwmic|bo thu)\b/],
  ['wireless_video', /\b(?:wireless (?:video|hdmi|sdi|monitoring|image|transmission|camera monitoring)|truyen (?:hinh|video|tin hieu|phat|dan)(?: \w+){0,4} khong day|video transmitter|truyen hinh anh|khong day hdmi)\b/],
  ['switcher', /\b(?:switcher|console pad|joystick|ban tron(?: hinh)?|bo tron|yolobox|yololiv|livepro|encoder|capture(?: card)?|streaming|thiet bi (?:livestream|live stream|phat)|mixer|tally|recorder)\b/],
  ['converter', /\b(?:bo chia|bo chuyen(?: doi)?|converter|splitter|distribut\w*|extender|hub)\b/],
  ['webcam', /\b(?:webcam|web cam|ptz|ptzr|conference cam|camera (?:hoi nghi|4k|ai|livestream|full hd|poe|ndi)|camcorder)\b/],
  ['monitor', /\b(?:man hinh|monitor|field monitor|display)\b/],
  ['projector', /\b(?:may chieu)\b/],
  ['tablet', /\b(?:may tinh bang|tablet)\b/],
  ['cable', /\b(?:cap|adapter(?: \w+){0,6} (?:usb|type c|lightning|3 5mm|trs|trrs|jack)|(?:usb c|usb|type c|lightning|trs|trrs) adapter|day (?:cap|hdmi|sdi|usb|audio|am thanh|noi)|cable|dau chuyen|jack|adapter cable|usb (?:c|type)(?: \w+){0,2} (?:to|sang))\b/],
  ['battery', /\b(?:(?<!\d )pin|battery|batteries|sac|charger|v ?mount|nguon|power (?:supply|bank|station|grip|adapter)|adapter nguon|d tap|dummy|de pin|charging)\b/],
  ['light', /\b(?:den|lamp|led|light|lights|lighting|monolight|fill light|key light|spotlight|pavotube|tube light|panel)\b/],
  ['arm', /\b(?:(?:microphone|micro|mic) (?:boom arm|arm|stand|holder)|tay (?:do|arm|treo|gap|khop)|magic arm|canh tay|(?:thanh |gia do )?kep canh ban|top shot|boom arm|arm ?stand|arm|gia (?:do|treo|kep) (?:kep )?(?:canh )?ban|kep ban|gia treo|desk (?:mount|stand|clamp)|chan de (?:ban|mic|micro)|gia do micro)\b/],
  ['cleaning', /\b(?:ve sinh|lam sach|cleaning|khan(?: lau| dung)?|vai lau|bong thoi|lau (?:kinh|cam bien)|sensor swab)\b/],
  ['remote', /\b(?:remote|dieu khien|trigger|shutter|follow focus|focus motor)\b/],
  ['tool', /\b(?:tua vit|tuoc no vit|luc giac|screwdriver|tool kit|multi ?tool|oc vit|screws?|hex)\b/],
  ['computer_accessory', /\b(?:chuot|ban phim|keyboard|mouse|the nho|memory card|dau doc the|card reader)\b/],
  ['lens', /\b(?:ong kinh|lens|lenses)\b/],
  ['rig', /\b(?:matte box|handle|tay cam|hand ?grip|top handle|side handle|plate|base ?plate|nato|clamp|kep|rosette|rods?|rail|thao lap|quick release|cold ?shoe|hot ?shoe|ngam|gia do|mount|mounting|support|bracket|de|adapter|rig|grip|neck|vong deo|strap|day deo)\b/]
];

// Store category (accent-free, lower case) -> type, used when the name says nothing, and to settle
// a doubtful name.
const STORE_CATEGORIES = {
  microphone: 'mic', 'wireless microphone': 'mic', 'wireless microphone1': 'mic', 'microphone & audio': 'mic', podcasting: 'mic',
  'consender mic & switcher': 'mic', mixer: 'mixer', headphone: 'headphone', 'headset & speaker': 'headphone', speaker: 'speaker',
  intercom: 'intercom', intercom1: 'intercom', lens: 'lens', 'camera lens': 'lens', 'phone lens': 'phone_lens', lensmobi: 'phone_lens',
  'lens accessories': 'lens_adapter', filter: 'filter', nd: 'filter', mcuv: 'filter', 'pront lens cap': 'filter',
  'studio lightning': 'light', 'photo & video lights': 'light', 'smart phone led video light': 'light', videolight: 'light',
  'cob led video light': 'light', 'specialty lighting': 'light', 'cod led lightning': 'light', spotlight: 'light', led: 'light',
  'light modifiers': 'light_mod', softbox: 'light_mod', 'lighting accessories': 'light_mod', 'lighting accessories1': 'light_mod',
  'lighting projector': 'light_mod', 'strobe lighting': 'flash', 'light stands & mounting': 'light_stand', 'light stand': 'light_stand',
  tripod: 'tripod', 'mobile tripod': 'tripod', 'video tripod & monopod': 'tripod', 'video tripods & supports': 'tripod',
  armstand: 'arm', 'armstand mobi': 'arm', 'phone holder': 'phone_mount', 'smart phone video rig/grip': 'phone_grip',
  'support accessories': 'rig', 'camera support gear': 'rig', 'supports & rigs': 'rig', 'handle grip': 'rig',
  sony: 'cage', fujifilm: 'cage', nikon: 'cage', canon: 'cage', 'phone gimbals': 'gimbal', 'camera gimbal': 'gimbal',
  'camera gimbals': 'gimbal', 'gimbal/ stabilizers': 'gimbal', 'gimbal (phone & camera)': 'gimbal', 'gimbal accessories': 'gimbal_accessory',
  slider: 'slider', 'axis series': 'slider', monitor: 'monitor', monitor1: 'monitor', monitors: 'monitor', monitors1: 'monitor',
  'camera monitor': 'monitor', 'monitor mobile': 'selfie_monitor', 'mobile monitor': 'selfie_monitor', 'synco shimbol': 'selfie_monitor',
  'camcoder & webcam': 'webcam', 'camcorder & webcam': 'webcam', 'production switchers & controllers': 'switcher',
  livestream: 'switcher', 'combo livestream': 'combo', 'wireless video transmission systems': 'wireless_video',
  'wireless video transmission': 'wireless_video', 'pro photo & video battery': 'battery', battery: 'battery', batterynew: 'battery',
  adapter: 'battery', 'cable & adapter': 'cable', 'bag series': 'bag', 'dry cabinet': 'dry_cabinet', 'fog machine': 'fog',
  'smoke genie': 'fog', smoke: 'fog', 'may tao khoi': 'fog', fan: 'fan', teleprompter: 'teleprompter', teleprompters: 'teleprompter',
  'camera cleaning': 'cleaning', cleaning: 'cleaning', 'may tinh bang': 'tablet', projector: 'light_mod'
};

// The part of a name that says what it fits, not what it is.
const COMPAT_SPLIT = /\s(?:danh cho|dung cho|su dung cho|cho|for|tuong thich(?: voi)?|ho tro|compatible with|phu hop(?: voi| cho)?)\s/;
// The part that lists extras in the box or built-in features.
const EXTRA_SPLIT = /\s(?:kem(?: theo)?|tich hop|with|di kem|ket hop|co (?:man hinh|pin|den|mic|remote))\s/;

function flat(value = '') {
  return ` ${fold(value).replace(/[^a-z0-9]+/g, ' ').trim()} `;
}

// A name is a few phrases ("Bộ Chụp Ảnh Cho DJI Osmo Action 6 - Telesin StreetGrip Kit S6-FMS-36"):
// each is cut into what the goods are (head), what they fit (compat) and what comes along (extra).
// `roles` gives the same per word: 'h', 'c' or 'x'.
const SEGMENT = /\s+[-–—|]+\s*|\s*[-–—|]+\s+|\s*\|{1,2}\s*|;/;
function splitName(name = '') {
  const segments = String(name || '').split(SEGMENT).map(flat).filter(text => text.trim());
  const cut = (text, pattern, min) => {
    const match = pattern.exec(text);
    return match && match.index >= min ? match.index : -1;
  };
  const heads = [];
  const compats = [];
  const extras = [];
  const roles = [];
  segments.forEach(text => {
    const compatAt = cut(text, COMPAT_SPLIT, 0);
    const extraAt = cut(text, EXTRA_SPLIT, 0);
    const ends = [compatAt, extraAt].filter(index => index >= 0);
    const headEnd = ends.length ? Math.min(...ends) : text.length;
    if (headEnd > 0) heads.push(text.slice(0, headEnd));
    if (compatAt >= 0) compats.push(text.slice(compatAt, extraAt > compatAt ? extraAt : undefined));
    if (extraAt >= 0) extras.push(text.slice(extraAt, compatAt > extraAt ? compatAt : undefined));
    let at = 1;
    text.trim().split(' ').forEach(word => {
      const role = at - 1 < headEnd || headEnd === text.length ? 'h'
        : compatAt >= 0 && at > compatAt && !(extraAt > compatAt && at > extraAt) ? 'c'
          : extraAt >= 0 && at > extraAt && !(compatAt > extraAt && at > compatAt) ? 'x' : 'c';
      roles.push(role);
      at += word.length + 1;
    });
  });
  const join = parts => ` ${parts.map(part => part.trim()).filter(Boolean).join(' / ')} `;
  return { text: flat(name), head: join(heads), compat: join(compats), extra: join(extras), roles };
}

function matchesIn(text) {
  const found = [];
  for (const [type, pattern] of NAME_RULES) {
    const match = pattern.exec(text);
    if (match) found.push({ type, at: match.index, length: match[0].length, text: match[0] });
  }
  return found.sort((a, b) => a.at - b.at || b.length - a.length);
}

// "đèn" and "đen", "pin" and "pịn" fold to the same letters; the accented name settles it.
function dropFalseFriends(found, accentName) {
  return found.filter(item => {
    if (item.type !== 'light') return true;
    const text = ` ${accentName.replace(/[^\p{L}\p{N}]+/gu, ' ')} `;
    return /\s(?:đèn|led|light|lights|lighting|lamp|monolight|spotlight|pavotube|panel)\s/.test(text) || !/\sđen\s/.test(text);
  });
}

// Types whose word often appears first although the goods are something else ("Khung ... slider").
const WEAK = new Set(['rig', 'light', 'cable', 'battery', 'remote', 'filter', 'converter', 'arm', 'cage', 'switcher', 'monitor', 'lens', 'webcam', 'headphone']);
// A bare "Giá đỡ ..." / "Kẹp ..." is whatever shelf the store put it on.
const SHELF_DECIDES = new Set(['arm', 'phone_mount', 'light_stand', 'slider', 'gimbal_accessory', 'phone_grip']);
// "Zeapon Micro 2" is a slider and "HVS0401 Micro 4 Channel" a switcher, not microphones.
const NOT_A_MIC = new Set(['slider', 'switcher', 'wireless_video', 'converter']);
const SIGNAL_WORDS = /\b(?:hdmi|sdi|tin hieu|video|usb|lightning|fiber|dp|vga|ndi|trs|trrs|xlr|3 5mm|type c|audio|am thanh|jack|dc)\b/;

function productTypes(product = {}) {
  const name = product.name || product.title || '';
  const accentName = cleanAccent(name);
  const parts = splitName(name);
  const category = fold(product.category || '').trim();
  const storeType = STORE_CATEGORIES[category] || '';
  const inHead = dropFalseFriends(matchesIn(parts.head), accentName);
  // A phone lens or phone clamp is told by what follows "cho".
  const wide = matchesIn(parts.extra.trim() ? `${parts.head}${parts.compat}`.replace(/[\s/]+/g, ' ') : parts.text).filter(item => ['phone_lens', 'phone_mount', 'gimbal_accessory'].includes(item.type));
  let main = inHead[0]?.type || '';
  const headTypes = inHead.map(item => item.type);

  if (/^\s?(?:combo|bo kit|kit)\b/.test(parts.head.trim()) && new Set(headTypes.filter(type => type !== 'rig')).size > 2) main = 'combo';
  const phoneLens = wide.find(item => item.type === 'phone_lens');
  if (phoneLens && ['lens', 'filter', '', 'rig', 'phone_grip'].includes(main) && !/\bmm (?:f|t)\s?\d/.test(parts.text)) {
    main = main === 'phone_grip' ? main : 'phone_lens';
  }
  if (main === 'rig' && wide.some(item => item.type === 'phone_mount')) main = 'phone_mount';
  if (main === 'mic' && NOT_A_MIC.has(storeType)) main = storeType;
  if (/^(?:dau|bo) chuyen/.test(inHead[0]?.text || '') && main === inHead[0].type && !SIGNAL_WORDS.test(parts.text)) main = 'rig';
  if (main === 'lens' && storeType === 'light_mod') main = 'light_mod';
  if (main === 'gimbal' && /\b(?:protector|bag|case|plate|clamp|holder|strap|battery|charger|cable|adapter)\b/.test(parts.head)) main = 'gimbal_accessory';
  if (main === 'rig' && SHELF_DECIDES.has(storeType)) main = storeType;
  if (['rig', 'battery', 'light'].includes(main) && wide.some(item => item.type === 'gimbal_accessory')) main = 'gimbal_accessory';
  if (storeType === 'phone_lens' && ['lens', 'filter', '', 'rig'].includes(main)) main = 'phone_lens';
  // The store files it under a type the name also mentions: trust the store over a weak first word.
  // A name that opens with "Cáp ..." or "Bộ chuyển ..." is that, whatever it plugs into.
  const opensWithConnector = ['cable', 'converter'].includes(main) && inHead[0].at <= 1;
  if (main && storeType && main !== storeType && WEAK.has(main) && !opensWithConnector && headTypes.includes(storeType)) main = storeType;
  if (!main) main = storeType || matchesIn(parts.text)[0]?.type || '';

  const types = new Set([main].filter(Boolean));
  // What a kit also contains, and the store's own filing, stay as secondary types.
  const secondary = new Set([...headTypes, storeType].filter(type => type && !types.has(type)));
  return { main, secondary: [...secondary], storeType, parts };
}

module.exports = { LABELS, NAME_RULES, STORE_CATEGORIES, flat, productTypes, splitName };
