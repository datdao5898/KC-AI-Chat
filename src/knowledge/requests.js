// Requests with a fixed, checked answer: the shop's address, a person to talk to, what the shop
// sells. The older rules match pieces of words without accents, so "bản cứng có dấu" was read as
// "ở đâu", "gói lại" as "gọi lại", "bàn giao" as "bán gì", and the customer got the shop's address
// or introduction. Here each request needs its own words; anything else goes to the AI.
const { cleanAccent, fold, hasAccents } = require('./text');

const plainText = text => fold(text).replace(/[^a-z0-9@]+/g, ' ').trim();
const countWords = plain => (plain ? plain.split(' ').length : 0);

const CONTACT = '(?:dia chi|dchi|hotline|tong dai|so dien thoai|sdt|so dt|so lien he|so zalo)';
const ASKS_PLACE = [
  new RegExp(`\\b(?:xin|cho|hoi|biet|(?:shop|ban|b) gui)\\b(?: \\w+){0,4} ${CONTACT}\\b`),
  /\b(?:dia chi|dchi|showroom|cua hang|chi nhanh|van phong|kho|shop|store)\b(?: \w+){0,6} (?:o dau|cho nao|may gio)\b/,
  /\b(?:dia chi|dchi)\b(?: \w+){0,8} bao nhieu\b|\b(?:qua|den|toi|ghe) (?:dia chi|dchi) nao\b/,
  /\bco (?:cua hang|showroom|chi nhanh)\b/,
  /\b(?:mo|dong) cua\b(?: \w+){0,5} (?:may gio|gio nao)\b|\bgio (?:mo cua|lam viec)\b|\blam viec\b(?: \w+){0,4} may gio\b/
];
const ONLY_PLACE = /^(?:(?:da|a|e|em|anh|chi|shop|ban) )*(?:dia chi|dchi|hotline|address)(?: (?:shop|cua hang|ben (?:minh|em|ban)|o (?:dau|hcm|hn|ha noi|sai gon)|a|ah|nhe|nha|em|sao))*$/;
// The customer's own address, a delivery, an invoice, a complaint, or a place already named.
const OTHER_PLACE = /@|\b(?:giao|ship|shipper|nhan hang|dat xe|grab|hoa don|hd|vat|mail|email|file|scan|ke toan|cskh|shopee|lazada|tiktok|tiki|bao hanh|sua|phan hoi|khong ai|ko ai|k ai|khi nao|van (?:chuyen|don)|dia chi (?:nay|do|kia|tren|nhu tren|nhan|moi|cua (?:minh|em|anh|chi))|gui (?:ve|vao|toi|den|hang|san pham|video)|o q\d)\b/;
// "Mình cho e sđt": the customer hands over theirs.
const HANDS_OVER = /^(?:da )?(?:minh|em|e|anh|a|chi|c|toi) (?:cho|gui)\b/;

// The shop's address, hotline or opening hours.
function asksShopContact(text = '') {
  const plain = plainText(text);
  if (!plain || countWords(plain) > 24 || OTHER_PLACE.test(plain) || HANDS_OVER.test(plain) || /\d{8,}/.test(plain.replace(/ /g, ''))) return false;
  return ASKS_PLACE.some(pattern => pattern.test(plain)) || ONLY_PLACE.test(plain);
}

const PERSON = '(?:nhan vien|nv|tu van vien|nguoi that|admin|quan ly|cskh|chuyen vien|ky thuat vien|staff|human|agent)';
const ASKS_PERSON = new RegExp(`\\b(?:gap|noi chuyen|chat|ket noi|trao doi|can|muon|cho|lien he|goi|chuyen|ho tro tu|talk to|speak)\\b(?: \\w+){0,5} ${PERSON}\\b`);
const ASKS_IF_BOT = /\b(?:chat ?bot|robot|tra loi tu dong|nguoi that|nguoi hay may|may hay nguoi|(?:la|hay|dung|tat|gap|voi) bot|bot (?:hay|a|ha|tl|tra loi)|ai hay (?:nhan vien|nv|nguoi))\b/;
const NOBODY_CALLED = /\b(?:khong|ko|k|chua|sao) (?:thay |duoc |co )?(?:ai|nguoi) (?:lien he|goi|tra loi|rep)\b|\bchua (?:duoc|dc) (?:goi|lien he)\b|\bda (?:de|cho|gui) (?:sdt|so)\b/;

// A person to talk to, a call back, or the question whether this is a bot.
function asksForPerson(text = '') {
  const plain = plainText(text);
  const words = countWords(plain);
  if (!plain || words > 30) return false;
  if (ASKS_IF_BOT.test(plain)) return true;
  if (words > 16 || /\b(?:shipper|mail|email)\b/.test(plain)) return false;
  if (NOBODY_CALLED.test(plain)) return true;
  const accented = cleanAccent(text);
  const callBack = hasAccents(text) ? /(?<!\p{L})gọi (?:lại|điện|cho|qua)(?!\p{L})/u.test(accented) : /\bgoi (?:lai|dien|cho)\b/.test(plain);
  return callBack || ASKS_PERSON.test(plain);
}

// "Shop bán gì", "bên mình có những mặt hàng nào".
function asksWhatShopSells(text = '') {
  const plain = plainText(text);
  if (!plain || countWords(plain) > 16) return false;
  const sells = hasAccents(text) ? /(?<!\p{L})(?:bán|có|kinh doanh)(?!\p{L})/u.test(cleanAccent(text)) : /\b(?:ban|co|kinh doanh)\b/.test(plain);
  return sells && (/\b(?:ban|kinh doanh) (?:(?:nhung|cac|may|loai) )*(?:gi|(?:mat hang|san pham|sp|do|hang|loai|mon)(?: \w+)? (?:gi|nao))\b/.test(plain)
    || /\bco (?:nhung |cac )?(?:mat hang|san pham|sp) (?:gi|nao)\b/.test(plain)
    || /\bchi ban (?:moi|mot|1)\b/.test(plain)
    || /\b(?:danh muc|catalog|catalogue)\b/.test(plain));
}

module.exports = { asksForPerson, asksShopContact, asksWhatShopSells };
