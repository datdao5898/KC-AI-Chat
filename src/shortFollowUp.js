// Short follow-up messages that name no product of their own ("em cảm ơn ạ", "ok ạ", "dạ",
// "nhầm đơn rồi ạ", "181 Trương Văn Bang", "cả 2", "Nikon Z6") were searched in the catalog as
// if they were a new product question: the words plus the category guessed from the
// conversation brought up 3 random products, which the reply then offered (judge: lost_context /
// wrong_product, 16 of 36 short messages rejected 14-21/12). Now:
//   - thanks only            -> a short fixed reply, no model, no search
//   - no product named        -> no catalog search; the reply keeps to the product being discussed
//   - a camera/phone alone    -> read as "does the product being discussed fit my <device>?"

function plain(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/đ/g, 'd')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const stripAnalysis = text => String(text || '').split('[Internal image analysis')[0].trim();

// Words that only carry politeness or address; dropped before deciding what is left.
const FILLER = new Set(('a ah ak ạ nha nhe nhé nhaa ne nek vay vậy ha hả shop ban bạn em anh chi chị c e a mình minh '
  + 'toi tôi tui minh nhieu lam luon nhá nhaa với voi giup gium dum ad admin an').split(' '));

const THANKS = /\b(cam on|cam ơn|camon|thank|thanks|thank you|tks|thks|thanks you|cảm ơn|ty)\b/;
// Nothing else but acknowledgement ("ok", "dạ vâng", "được rồi ạ").
const ACK_WORDS = new Set('ok oke oki okie okay okela da vang u uh uk um uhm duoc dc roi rui hieu ro nhan biet'.split(' '));

function words(text) {
  return plain(stripAnalysis(text)).split(' ').filter(Boolean);
}

function isThanksOnly(text = '') {
  const t = plain(stripAnalysis(text));
  if (!t || !THANKS.test(t) || t.split(' ').length > 8) return false;
  const rest = t.replace(THANKS, ' ').split(' ').filter(w => w && !FILLER.has(w) && !ACK_WORDS.has(w) && !['roi', 'rui', 'nhieu'].includes(w));
  return rest.length === 0;
}

function isAckOnly(text = '') {
  const w = words(text).filter(x => !FILLER.has(x));
  return w.length > 0 && w.length <= 3 && w.every(x => ACK_WORDS.has(x));
}

// A camera or phone named on its own ("Nikon Z6", "A7c ạ", "máy em là R50", "ip 15 pro max").
const DEVICE_BRAND = String.raw`(?:nikon|sony|canon|fuji|fujifilm|panasonic|lumix|olympus|om system|leica|iphone|ip|samsung|galaxy|xiaomi|redmi|oppo|vivo|pixel)`;
const DEVICE_MODEL = String.raw`(?:a7[a-z0-9]*(?: ?(?:ii|iii|iv|v|c|cii|r|s|iv))?|a6\d{3}|a9[a-z0-9]*|zv ?e?\d+[a-z]*|fx\d+|r\d{1,2}[a-z]?(?: ?(?:mark|mk) ?ii)?|eos ?\w+|m50|z ?\d{1,2}[a-z]?(?: ?ii)?|zf|zfc|x ?[a-z]{1,2}\d{1,3}[a-z]?|gh\d|g\d{2,3}|s\d|s\d{2}(?: ?ultra| ?plus)?|\d{1,2}(?: ?pro)?(?: ?max| ?plus)?|\d{1,2} ?(?:prm|pm))`;
const DEVICE_LEAD = String.raw`(?:(?:may|máy|cua|của|em|minh|toi|anh|chi|dung|dùng|la|là|dang|đang|xai|xài|cho)\s+){0,4}`;
const DEVICE_ONLY = new RegExp(String.raw`^${DEVICE_LEAD}(?:${DEVICE_BRAND}\s*)?${DEVICE_MODEL}$`);

function deviceOnlyName(text = '') {
  const w = words(text).filter(x => !FILLER.has(x) || /^(may|cua|dung|la|dang|xai|cho)$/.test(x));
  if (!w.length || w.length > 6) return '';
  const joined = w.join(' ');
  if (!DEVICE_ONLY.test(joined)) return '';
  // Bare digits ("15", "2") are quantities or sizes, not a device.
  const named = joined.replace(new RegExp(`^${DEVICE_LEAD}`), '').trim();
  if (/^\d+$/.test(named)) return '';
  // A model alone with no brand must look like a camera code (letters + digits).
  if (!new RegExp(`^${DEVICE_BRAND}\\b`).test(named) && !/[a-z]/.test(named)) return '';
  return stripAnalysis(text).replace(/\s*(ạ|a|nhé|nha)\s*$/i, '').trim();
}

const PRODUCT_NOUN = /\b(flash|den|led|mic|micro|microphone|lens|len|ong kinh|kinh loc|filter|gimbal|tripod|chan may|chan|tui|balo|pin|sac|cap|day|webcam|camera|man hinh|monitor|ngam|tay cam|gia do|khung|cage|softbox|tan sang|o cung|the nho|loa|tai nghe|nhac chu|teleprompter|op|kep|gay|adapter|bo chuyen|hub|remote|dieu khien)\b/;

/**
 * True when the message names no product of its own and should be answered from the
 * conversation, not by a new catalog search.
 * signals: customer_intent.signals of the parsed message (category_source, brand_source).
 * asksForProducts: the caller's own detectors (alternative request, budget, guidance...).
 */
// A question keeps the normal path (stock, specs, compatibility and FAQ answers live there).
function looksLikeQuestion(text = '') {
  const raw = stripAnalysis(text);
  if (raw.includes('?') || /\bmấy\b/i.test(raw)) return true;
  // Trailing address/politeness words ("còn hàng không shop", "được không ạ") do not end the question.
  const t = plain(raw).replace(/(?:\s+(?:shop|ad|admin|ban|em|anh|chi|c|e|nhe|nha|a|ạ))+$/, '');
  return /\b(khong|ko|k|chua|ha|hả|nhi|nhe|chu|a|ah|ak)$/.test(t) && /\b(co|con|duoc|dc|dung|het|phai|la|bao|sao|nao)\b/.test(t)
    || /\b(bao nhieu|bao nhiu|bao nhieo|bn tien|gia|bao lau|bao gio|the nao|nhu the nao|tai sao|vi sao|o dau|cho nao|khi nao|luc nao|nao|gi|chua|duoc khong|dc khong|dc ko|duoc ko|co khong|co ko|khong a|ko a|ko ạ|nhi)\b/.test(t);
}

function isContextOnlyFollowUp({ userText = '', intent = '', signals = {}, modelTokens = [], asksForProducts = false } = {}) {
  const raw = String(userText || '');
  if (intent && intent !== 'general') return false;
  if (looksLikeQuestion(raw)) return false;
  if (raw.includes('[Internal image analysis')) return false;
  if (/https?:\/\//i.test(raw)) return false;
  if (asksForProducts) return false;
  const w = words(raw);
  if (!w.length || w.length > 7) return false;
  if (signals.category_source === 'message' || signals.brand_source === 'message') return false;
  if ((modelTokens || []).length) return false;
  // A product noun of its own ("E hỏi flash mà", "đèn", "lens") is a product question.
  if (PRODUCT_NOUN.test(plain(stripAnalysis(raw)))) return false;
  // Asking for a product code, link, quote or advice is a product request ("Shop gửi mã chân GoPro").
  if (/\b(gui ma|gui link|gui lai link|bao gia|tu van|goi y|ma nao|ma gi)\b/.test(plain(stripAnalysis(raw)))) return false;
  return true;
}

function thanksReply({ history = [], customerBrand = 'KingCom' } = {}) {
  const lastOut = [...(history || [])].reverse().find(m => m.sender_type !== 'customer');
  const waitingForStaff = lastOut && /nhân viên|nhan vien/i.test(String(lastOut.text || ''));
  const brand = String(customerBrand || '').trim() || 'KingCom';
  return waitingForStaff
    ? `Dạ vâng ạ, nhân viên ${brand} sẽ phản hồi anh/chị sớm nhất ạ.`
    : `Dạ không có gì ạ. Anh/chị cần hỗ trợ thêm cứ nhắn ${brand} nhé.`;
}

const CONTEXT_ONLY_NOTE = 'Ghi chu: tin nhan moi cua khach la cau noi tiep, KHONG neu san pham moi (vi du: xac nhan, cam on, dia chi, ma don, so luong, phan nan, bao loi). '
  + 'Tra loi dung y cau do dua tren lich su hoi thoai. Chi nhac san pham dang ban (neu co) khi can. '
  + 'TUYET DOI KHONG gioi thieu, liet ke hay goi y san pham khac. Cau nay khong can du lieu san pham, khong noi "em kiem tra lai de tranh tu van sai".';

function deviceNote(device, currentProductName = '') {
  if (!currentProductName) {
    return `Ghi chu: khach chi neu thiet bi cua ho: "${device}". Doc lich su de hieu khach dang tra loi cau hoi nao (vi du dang hoi phu kien cho may nay) va tra loi theo do. `
      + 'Chua co san pham cu the trong du lieu: ghi nhan model may va noi em/nhan vien kiem tra mau phu hop. '
      + 'TUYET DOI KHONG tu dua ra san pham, gia hay link.';
  }
  return `Ghi chu: khach chi neu thiet bi cua ho: "${device}". Hieu la khach hoi san pham dang ban${currentProductName ? ` (${currentProductName})` : ''} co dung duoc voi thiet bi nay khong. `
    + 'Chi khang dinh tuong thich neu mo ta san pham ghi ro; neu khong ro thi noi em chuyen nhan vien kiem tra tuong thich. '
    + 'TUYET DOI KHONG gioi thieu san pham khac (khung, phu kien danh cho may do...).';
}

module.exports = { isThanksOnly, isAckOnly, deviceOnlyName, looksLikeQuestion, isContextOnlyFollowUp, thanksReply, CONTEXT_ONLY_NOTE, deviceNote };
