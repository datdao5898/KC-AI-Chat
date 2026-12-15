// Brand knowledge (brand_faq.md of the source): about 200 general Q&As per brand. It is far
// too long to send whole, so only the few entries closest to the customer's question are used.
//   BRAND_FAQ_MODE  off (default) | shadow (only log what would be used) | on (the reply
//                   model and the judge both read the matched entries)
const fs = require('fs');
const path = require('path');
const { normalizeText, readKnowledgeFile } = require('./knowledgeSections');
const { hasPhoneNumber } = require('./customerInfo');
const { chatCompletion } = require('./llmClient');

const SHADOW_LOG = path.join(__dirname, '..', 'data', 'brand_faq_shadow.log');
const BRANDS = ['telesin', 'nanlite', 'ulanzi', 'obsbot', 'viltrox', 'zhiyun', 'comica', 'fifine', 'synco', 'boya', 'kase'];
// Brands without entries: a question about them must not get another brand's answer.
const OTHER_BRANDS = ['godox', 'hollyland', 'smallrig', 'sigma', 'rode', 'maono', 'saramonic', 'takstar', 'aputure', 'amaran', 'nisi', 'neewer', 'colbor', 'feelworld', 'benro'];
// Product-line names that identify the brand on their own.
const LINE_BRANDS = { xtalk: 'synco', boyalink: 'boya', boyamic: 'boya', nanlink: 'nanlite', pavotube: 'nanlite', forza: 'nanlite', fiveray: 'zhiyun', molus: 'zhiyun', weebill: 'zhiyun', ampligame: 'fifine', amplitank: 'fifine' };
const STOP_WORDS = new Set(('a ah anh chi em minh toi shop ben ban co khong ko k kh hk duoc dc la thi ma va hay hoac cua cho voi nay do kia cai con chiec nhu the nao sao gi bao nhieu '
  + 'nha nhe nhi oi da vay ha hong hoi can muon xin giup su dung xai dung bi phai lam nen de trong ngoai tren duoi cac nhung mot nhieu rat qua them ve tu tai khi neu san pham sp hang tat ca may tich hop se').split(' '));
// Stock, price, order and policy questions are answered from live data and policies.md.
const NOT_KNOWLEDGE = /\b(gia|bao nhieu tien|con (hang|ko|khong|k)|san hang|co hang|ve hang|het hang|dat hang|mua hang|shop con|la bao nhieu|(mau|loai) nao|ben (ban|minh|em|shop|b|m) (co )?con|don hang|ma don|giao hang|ship|bao hanh|hoa don|vat|doi tra|hoan tien|dai ly|bao gia|so luong)\b/;
// The message has to ask something; "OBSBOT Meet 2" or "mua đèn nanlite" is a product lookup.
const QUESTION = /\b(la gi|gi|khac|so sanh|hay|sao|nao|khong|ko|k|kh|hk|hong|chua|tot|nen|dau|cach|huong dan|bi|loi|tac dung|de lam gi|duoc|dc|bao loi|motor overload|nhap nhay|am mau|ket ren|bao (lau|xa|nhieu|sau))\b/;
const BUYING = /\b((?<!nen )mua|dat nhe|lay (cho|em|nhe|nha|\d|mot|hai)|chot|tu van|gui (link|hinh|anh))\b/;
const MODEL_TOKEN = /^(?=.*\d)(?=.*[a-z])[a-z0-9]{2,}$/;
// Units and common standards that look like model codes but are not.
const NOT_MODEL = /^(4k|2k|8k|1080p|3d|ps4|ps5|\d+(mm|w|v|m|k|ghz|bit))$/;
const SYNONYMS = [
  [/\b(dt|dthoai|dien thoai|iphone|android|smartphone)\b/g, m => `${m} dien thoai`],
  [/\b(mic|micro|microphone)\b/g, () => 'micro'],
  [/\b(filter|kinh loc)\b/g, () => 'filter'],
  [/\b(chan may|tripod)\b/g, () => 'tripod'],
  [/\b(lens|len|ong kinh)\b/g, () => 'lens'],
  [/\b(ff|fullframe|full frame)\b/g, () => 'fullframe'],
  [/\b(aps c|apsc|crop)\b/g, () => 'apsc'],
  [/\b(ps4|ps5|xbox)\b/g, () => 'console'],
  [/\b((cua|hang|thuong hieu) nuoc nao|o dau san xuat|san xuat o dau|xuat xu|trung quoc)\b/g, () => 'xuatxu'],
  [/\b(tien hoan|hoan lai tien|hoan tien|refund)\b/g, () => 'hoantien'],
  [/\b(ma giam gia|ma uu dai|ma khuyen mai|voucher|coupon)\b/g, () => 'voucher'],
  [/\b(mien phi van chuyen|mien phi ship|free ?ship)\b/g, () => 'freeship'],
  [/\b(shipper|nguoi giao hang|nhan vien giao hang|ben giao hang)\b/g, () => 'shipper'],
  [/\b(phi ship|phi van chuyen|phi giao hang|phi giao|tien ship)\b/g, () => 'phiship'],
  [/\b(don vi van chuyen|ben van chuyen)\b/g, () => 'donvivanchuyen'],
  [/\b(ck|chuyen khoan)\b/g, () => 'chuyenkhoan'],
  [/\b(tru tien|bi tru)\b/g, () => 'trutien'],
  [/\b(2|hai) lan\b/g, () => 'hailan'],
  [/\b(bao hanh)\b/g, () => 'baohanh'],
  [/\b(chinh hang|hang that|hang auth|hang fake|hang gia)\b/g, () => 'chinhhang'],
  [/\b(thay doi|doi)\b/g, () => 'doi'],
  [/\b(thu (7|bay)|t7|cuoi tuan)\b/g, () => 'thubay'],
  [/\b(chu nhat|cn)\b/g, () => 'chunhat'],
  [/\b(so serial|serial|so seri|seri)\b/g, () => 'serial'],
  [/\b(len nguon)\b/g, () => 'lennguon'],
  [/\b(kien hang|goi hang|buu kien|thung hang|kien)\b/g, () => 'kienhang'],
  [/\bwi fi\b/g, () => 'wifi'],
  [/\b(bt|bluetooth)\b/g, () => 'bluetooth'],
  [/\b(nhap nhay|chop chop|flicker)\b/g, () => 'nhapnhay'],
  [/\b(khac nhau|khac gi|khac|so sanh)\b/g, () => 'khacnhau'],
  [/\b(may tinh|laptop|pc)\b/g, () => 'maytinh'],
  [/\b(may anh|camera)\b/g, () => 'mayanh'],
  [/\b(chong on|khu on|giam on|loc on)\b/g, () => 'chongon'],
  [/\b(chong nuoc|khang nuoc)\b/g, () => 'chongnuoc'],
  [/\b(chong rung)\b/g, () => 'chongrung']
];

const cache = new Map();

function canonical(text) {
  let value = normalizeText(text);
  for (const [pattern, replacement] of SYNONYMS) value = value.replace(pattern, replacement);
  return value;
}

function tokens(text) {
  return [...new Set(canonical(text).split(' ').filter(word => word && word.length > 1 && !STOP_WORDS.has(word)))];
}

function brandsIn(text, list = BRANDS) {
  const words = new Set(normalizeText(text).split(' '));
  return list.filter(brand => words.has(brand) || (list === BRANDS && Object.entries(LINE_BRANDS).some(([line, owner]) => owner === brand && words.has(line))));
}

function modelTokens(text) {
  return normalizeText(text).split(' ').filter(word => MODEL_TOKEN.test(word) && !NOT_MODEL.test(word));
}

function parseBrandFaq(markdown = '') {
  const entries = [];
  let current = null;
  for (const line of String(markdown).split(/\r?\n/)) {
    const heading = line.match(/^###\s+(FAQ-\d+)\s*(?:\[([^\]]+)\]\s*)?\|\s*(.+)$/);
    if (heading) {
      current = { id: heading[1], tag: heading[2] || '', question: heading[3].split('|')[0].trim(), phrasings: heading[3].split('|').map(tokens), answer: '' };
      entries.push(current);
    } else if (/^##?\s/.test(line)) {
      current = null;
    } else if (current && line.trim()) {
      current.answer += `${current.answer ? '\n' : ''}${line.trim()}`;
    }
  }
  return entries.filter(entry => entry.answer).map(entry => ({
    ...entry,
    tokens: tokens(entry.question),
    brands: brandsIn(`${entry.question} ${entry.answer}`),
    models: modelTokens(entry.question)
  }));
}

function loadIndex(sourceKey, file = 'brand_faq.md') {
  const text = readKnowledgeFile(file, sourceKey);
  const cacheKey = `${file}|${sourceKey}`;
  const cached = cache.get(cacheKey);
  if (cached && cached.text === text) return cached;
  const entries = parseBrandFaq(text);
  const frequency = new Map();
  entries.forEach(entry => entry.tokens.forEach(token => frequency.set(token, (frequency.get(token) || 0) + 1)));
  const index = { text, entries, weight: token => Math.log(1 + (entries.length + 1) / ((frequency.get(token) || 0) + 0.5)) };
  cache.set(cacheKey, index);
  return index;
}

function matchBrandFaq({ userText = '', sourceKey = '', conversationContext = {}, limit = 3, minScore = 0.45 } = {}) {
  const message = normalizeText(userText);
  if (!message) return [];
  // Such messages belong to live data or policies.md unless they repeat an entry almost word for word.
  const otherTopic = NOT_KNOWLEDGE.test(message) || BUYING.test(message) || !QUESTION.test(message);
  const { entries, weight } = loadIndex(sourceKey);
  if (!entries.length) return [];

  const context = conversationContext || {};
  const contextText = `${context.current_brand || ''} ${context.current_product_name || ''}`;
  if (brandsIn(userText, OTHER_BRANDS).length) return [];
  const named = brandsIn(userText);
  const brands = named.length ? named : brandsIn(contextText);
  const otherBrandContext = !named.length && brandsIn(contextText, OTHER_BRANDS).length > 0;
  const models = new Set(modelTokens(`${userText} ${contextText}`));
  const query = tokens(userText);
  // A bare brand or model name is a product lookup, not a question.
  const content = query.filter(token => !BRANDS.includes(token) && !MODEL_TOKEN.test(token));
  if (!content.length || (otherTopic && query.length < 4)) return [];

  const sum = list => list.reduce((total, token) => total + weight(token), 0);
  const queryWeight = sum(query);
  return entries
    .filter(entry => (entry.models.length
      ? entry.models.some(model => models.has(model))
      : !entry.brands.length || (!otherBrandContext && (!brands.length || entry.brands.some(brand => brands.includes(brand))))))
    .map(entry => {
      const shared = entry.tokens.filter(token => query.includes(token));
      // The brand alone never makes a match.
      if (!shared.some(token => !BRANDS.includes(token) && !MODEL_TOKEN.test(token))) return { entry, score: 0 };
      const score = 2 * sum(shared) / (queryWeight + sum(entry.tokens));
      return { entry, score };
    })
    // An entry about one brand, asked without naming any brand, needs a close match too.
    .filter(item => item.score >= (otherTopic ? 0.85 : item.entry.brands.length && !item.entry.models.length && !brands.length ? 0.75 : minScore))
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map(({ entry, score }) => ({ id: entry.id, question: entry.question, answer: entry.answer, score: Number(score.toFixed(2)) }));
}

// Order, delivery, refund, warranty and technical questions (service_faq.md). These answer
// before the general policy section, so the match has to be strong. Entries tagged
// [dữ liệu thật] or [chính sách] are reference only: live data or policies.md answers them.
const STAFF_TAG = 'chuyển NV';
const REFERENCE_TAGS = ['dữ liệu thật', 'chính sách'];
// Stock and price questions, and a message that names a product to buy, stay with the catalog.
const LIVE_DATA = /\b(con hang|co hang|san hang|het hang|bao gia|gia bao nhieu|bao nhieu tien|con (khong|ko|k) )\b/;

// The subject of an entry: without it the shared words mean something else.
const SUBJECTS = ['baohanh', 'hoantien', 'voucher', 'thubay', 'phiship', 'serial', 'firmware', 'flash', 'trutien', 'chuyenkhoan', 'cod', 'gop', 'ngat', 'vat'];

function matchServiceFaq({ userText = '', sourceKey = '', limit = 4, minScore = 0.4 } = {}) {
  const message = normalizeText(userText);
  if (!message || LIVE_DATA.test(message) || hasPhoneNumber(String(userText))) return [];
  const { entries, weight } = loadIndex(sourceKey, 'service_faq.md');
  const query = tokens(userText);
  if (!entries.length || !query.length) return [];
  const sum = list => list.reduce((total, token) => total + weight(token), 0);
  const queryWeight = sum(query);
  const ranked = entries
    .filter(entry => !REFERENCE_TAGS.includes(entry.tag))
    .flatMap(entry => entry.phrasings.map(phrasing => ({ ...entry, tokens: phrasing })))
    .filter(entry => SUBJECTS.every(subject => !entry.tokens.includes(subject) || query.includes(subject)))
    .map(entry => {
      const shared = entry.tokens.filter(token => query.includes(token));
      return { entry, score: 2 * sum(shared) / (queryWeight + sum(entry.tokens)), shared: shared.length };
    })
    .filter(item => item.score >= (item.shared < 2 ? 0.6 : minScore))
    .sort((a, b) => b.score - a.score);
  return ranked
    .filter((item, index) => ranked.findIndex(other => other.entry.id === item.entry.id) === index)
    .slice(0, limit)
    .map(({ entry, score }) => ({ id: entry.id, question: entry.question, answer: entry.answer, staff: entry.tag === STAFF_TAG, score: Number(score.toFixed(2)) }));
}

function faqText(items = []) {
  return items.map(item => `Hỏi: ${item.question}\nĐáp: ${item.answer}`).join('\n\n');
}

// Shared words are not shared meaning ("gửi e mã vận đơn" is not a cancelled order), so a small
// model picks the entry that answers the message, or none. The pick is remembered so the judge
// checks the reply against the same entry.
const picks = new Map();
const pickKey = ({ userText = '', sourceKey = '' }) => `${sourceKey}|${userText}`;

function askSmallModel(prompt) {
  return chatCompletion({
    model: process.env.SUMMARY_MODEL || process.env.OPENAI_MODEL || 'gpt-5.4-mini',
    temperature: 0,
    timeoutMs: 8000,
    maxOutputTokens: 500,
    maxAttempts: 2,
    retryMaxOutputTokens: 1000,
    reasoningEffort: process.env.OPENAI_REASONING_EFFORT || 'minimal',
    messages: [{ role: 'user', content: prompt }]
  });
}

async function pickServiceFaq({ userText = '', sourceKey = '', history = [], askModel = askSmallModel } = {}) {
  if (brandFaqMode() !== 'on') return null;
  const candidates = matchServiceFaq({ userText, sourceKey });
  if (!candidates.length) return null;
  let picked = null;
  try {
    const recent = (history || []).slice(-4).map(m => `${m.sender_type === 'customer' ? 'Khách' : 'Shop'}: ${String(m.text || '').slice(0, 200)}`).join('\n');
    const answer = await askModel(`Khách nhắn cho shop bán thiết bị quay chụp. Chọn câu hỏi mẫu có CÙNG Ý với tin nhắn mới nhất của khách.

Câu hỏi mẫu:
${candidates.map((item, index) => `${index + 1}. ${item.question}`).join('\n')}

${recent ? `Hội thoại gần đây:\n${recent}\n\n` : ''}Tin nhắn mới nhất: ${userText}

Chỉ khi có từ 2 câu mẫu cùng một chủ đề mới xét thêm kiểu câu hỏi: khách hỏi cách làm ("làm sao biết, cách nào, kiểm tra thế nào") thì chọn câu hướng dẫn cách làm; khách hỏi xác nhận ("có… không, phải… không") thì chọn câu xác nhận. Một câu mẫu đúng chủ đề thì cứ chọn, dù khách hỏi theo kiểu nào. Chỉ chọn khi khách thật sự đang hỏi hoặc gặp đúng việc đó. Chỉ trùng vài từ, khách đang cung cấp thông tin, ra yêu cầu khác hoặc nói chuyện khác thì trả lời 0. Trả lời đúng MỘT con số, không giải thích.`);
    const number = Number((String(answer || '').match(/\d+/) || [0])[0]);
    picked = candidates[number - 1] || null;
  } catch (error) {
    console.error('Service FAQ pick error:', error.message);
    picked = candidates[0].score >= 0.9 ? candidates[0] : null;
  }
  picks.set(pickKey({ userText, sourceKey }), picked);
  if (picks.size > 200) picks.delete(picks.keys().next().value);
  return picked;
}

function pickedServiceFaqText(options = {}) {
  const picked = brandFaqMode() === 'on' ? picks.get(pickKey(options)) : null;
  return picked ? faqText([picked]) : '';
}

function aiRulesText(sourceKey = '') {
  return readKnowledgeFile('ai_rules.md', sourceKey).split(/\r?\n/).filter(line => line.startsWith('- ')).join('\n');
}

function brandFaqMode() {
  const mode = String(process.env.BRAND_FAQ_MODE || 'off').trim().toLowerCase();
  return ['on', 'shadow'].includes(mode) ? mode : 'off';
}

// Text for the reply and judge prompts; empty unless BRAND_FAQ_MODE=on.
function brandFaqText(options = {}) {
  if (brandFaqMode() !== 'on') return '';
  return faqText(matchBrandFaq(options));
}

function logBrandFaqShadow({ userText = '', sourceKey = '', result = {} } = {}) {
  if (brandFaqMode() !== 'shadow' || hasPhoneNumber(String(userText))) return;
  try {
    const matches = matchBrandFaq({ userText, sourceKey, conversationContext: result.conversationContext });
    if (!matches.length) return;
    fs.appendFile(SHADOW_LOG, `${JSON.stringify({
      ts: new Date().toISOString(),
      sourceKey,
      userText,
      matches: matches.map(({ id, question, score }) => ({ id, question, score })),
      aiSource: result.aiSource,
      reply: result.reply
    })}\n`, 'utf8', error => {
      if (error) console.error('Brand FAQ shadow log error:', error.message);
    });
  } catch (error) {
    console.error('Brand FAQ shadow error:', error.message);
  }
}

module.exports = { matchServiceFaq, pickServiceFaq, pickedServiceFaqText, faqText, aiRulesText, matchBrandFaq, parseBrandFaq, brandFaqMode, brandFaqText, logBrandFaqShadow };
