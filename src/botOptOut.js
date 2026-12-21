// A customer who asks to stop the automatic replies ("bỏ cái trả lời tự động đi", "tắt bot",
// "cho gặp người thật") gets no more AI replies in that conversation: auto_reply goes off with
// reason 'customer_request', staff are alerted, and every later message of theirs reaches Lark.
// Staff turn the AI back on from the admin page. Rules only, no model call.

const OPT_OUT_REASON = 'customer_request';
const HANDOFF_REASON = 'Khách yêu cầu tắt trả lời tự động, muốn nhân viên trả lời';

// Lowercase, đ→d, diacritics dropped, so typed-without-accents messages match too.
function plain(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/đ/g, 'd')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

// What the customer wants gone: the bot, never a product feature ("chế độ tự động", "tự động tắt").
const BOT = String.raw`(?:(?:cai |che do |phan |tinh nang )?(?:tra loi|tin nhan|nhan tin|rep|chat|phan hoi) tu dong|auto ?(?:reply|rep|chat)|chat ?bot|bot|robot|may tra loi|tong dai tu dong)`;
// "bỏ / tắt / dừng / ngừng / thôi / gỡ / hủy / không cần"; "dung" is not a verb here: without
// accents it is also "dùng" (use), so only the accented "dừng" counts (checked on the raw text).
const STOP = String.raw`(?:bo|tat|ngung|thoi|go|huy|dep|khong can|ko can|k can|kh can|hong can)`;
// "dung" left out for the same reason: "đừng" is checked on the accented text.
const NEG = String.raw`(?:khong|ko|k|kh|hong|deo)`;
const PEOPLE = String.raw`(?:nguoi that|nhan vien that|nguoi tra loi that|nguoi chu khong phai bot)`;

const PATTERNS = [
  // "bỏ cái trả lời tự động đi", "tắt bot giùm", "shop tắt chatbot đi"
  new RegExp(String.raw`\b${STOP}\b(?: \S+){0,3} ${BOT}\b`),
  // "không muốn nói chuyện với bot", "đừng trả lời tự động nữa", "ko chat với máy trả lời"
  new RegExp(String.raw`\b${NEG}\b(?: \S+){0,4} (?:voi )?${BOT}\b(?! hay)`),
  // "cho mình gặp người thật", "muốn nói chuyện với nhân viên thật"
  new RegExp(String.raw`\b(?:cho|muon|can|xin|gap|noi chuyen voi|chat voi|lam viec voi)\b(?: \S+){0,3} ${PEOPLE}\b`),
  // "bot trả lời phiền quá, tắt đi" — the bot named, then a stop word
  new RegExp(String.raw`\b${BOT}\b(?: \S+){0,6} \b(?:tat|bo|ngung) (?:di|dum|giup|gium|luon)\b`)
];

// "chatbot hay nhân viên đang trả lời vậy?" asks who is there; it is not a request to stop.
const QUESTION_ONLY = [
  /\b(?:chat ?bot|bot|may|tu dong|ai) hay (?:nguoi|nhan vien|ng)\b/,
  /\b(?:nguoi that|nhan vien) hay (?:chat ?bot|bot|may|tu dong|ai)\b/,
  /\bco phai (?:la )?(?:chat ?bot|bot|may tra loi|tra loi tu dong)\b/,
  /\bla (?:chat ?bot|bot|may tra loi|tra loi tu dong) (?:a|ha|hả|ak|ah|phai khong|ko|k|khong)\b/
];

function isBotOptOutRequest(text = '') {
  const raw = String(text || '').toLowerCase();
  if (!raw.trim()) return false;
  // "dừng trả lời tự động", "dừng bot" (accented only, see STOP)
  if (/dừng(?: \S+){0,3} (?:cái |phần )?(?:trả lời tự động|tin nhắn tự động|chat ?bot|bot|auto)/.test(raw)) return true;
  // "đừng trả lời tự động nữa", "đừng để bot trả lời"
  if (/đừng(?: \S+){0,3} (?:cái )?(?:trả lời tự động|tin nhắn tự động|nhắn tin tự động|chat ?bot|bot|robot|máy trả lời|auto)(?:\s|$|[.,!])/.test(raw)) return true;
  const t = plain(raw);
  const askedToStop = PATTERNS.some(pattern => pattern.test(t));
  if (!askedToStop) return false;
  // A pure "is this a bot?" question with no stop word stays a question.
  if (QUESTION_ONLY.some(pattern => pattern.test(t)) && !new RegExp(String.raw`\b${STOP}\b`).test(t)) return false;
  return true;
}

function optOutAcknowledgement(sourceName = '') {
  const shop = String(sourceName || '').trim() || 'shop';
  return `Dạ em đã tắt trả lời tự động cho cuộc trò chuyện này. Nhân viên ${shop} sẽ trực tiếp trả lời anh/chị ạ.`;
}

module.exports = { isBotOptOutRequest, optOutAcknowledgement, OPT_OUT_REASON, HANDOFF_REASON };
