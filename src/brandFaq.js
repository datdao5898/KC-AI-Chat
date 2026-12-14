// Brand knowledge (brand_faq.md of the source): about 200 general Q&As per brand. It is far
// too long to send whole, so only the few entries closest to the customer's question are used.
//   BRAND_FAQ_MODE  off (default) | shadow (only log what would be used) | on (the reply
//                   model and the judge both read the matched entries)
const fs = require('fs');
const path = require('path');
const { normalizeText, readKnowledgeFile } = require('./knowledgeSections');
const { hasPhoneNumber } = require('./customerInfo');

const SHADOW_LOG = path.join(__dirname, '..', 'data', 'brand_faq_shadow.log');
const BRANDS = ['nanlite', 'ulanzi', 'obsbot', 'viltrox', 'zhiyun', 'comica', 'fifine', 'synco', 'boya', 'kase'];
// Brands without entries: a question about them must not get another brand's answer.
const OTHER_BRANDS = ['telesin', 'godox', 'hollyland', 'smallrig', 'sigma', 'rode', 'maono', 'saramonic', 'takstar', 'aputure', 'amaran', 'nisi', 'neewer', 'colbor', 'feelworld', 'benro'];
// Product-line names that identify the brand on their own.
const LINE_BRANDS = { xtalk: 'synco', boyalink: 'boya', boyamic: 'boya', nanlink: 'nanlite', pavotube: 'nanlite', forza: 'nanlite', fiveray: 'zhiyun', molus: 'zhiyun', weebill: 'zhiyun', ampligame: 'fifine', amplitank: 'fifine' };
const STOP_WORDS = new Set(('a ah anh chi em minh toi shop ben ban co khong ko k kh hk duoc dc la thi ma va hay hoac cua cho voi nay do kia cai con chiec nhu the nao sao gi bao nhieu '
  + 'nha nhe nhi oi da vay ha hong hoi can muon xin giup su dung xai dung bi phai lam nen de trong ngoai tren duoi cac nhung mot nhieu rat qua them ve tu tai khi neu san pham sp hang tat ca may tich hop se').split(' '));
// Stock, price, order and policy questions are answered from live data and policies.md.
const NOT_KNOWLEDGE = /\b(gia|bao nhieu tien|con (hang|ko|khong|k)|san hang|co hang|ve hang|het hang|dat hang|mua hang|shop con|la bao nhieu|(mau|loai) nao|ben (ban|minh|em|shop|b|m) (co )?con|don hang|ma don|giao hang|ship|bao hanh|hoa don|vat|doi tra|hoan tien|dai ly|bao gia|so luong)\b/;
// The message has to ask something; "OBSBOT Meet 2" or "mua đèn nanlite" is a product lookup.
const QUESTION = /\b(la gi|gi|khac|so sanh|hay|sao|nao|khong|ko|k|kh|hk|hong|chua|tot|nen|cach|huong dan|bi|loi|tac dung|de lam gi|duoc|dc|bao loi|motor overload|nhap nhay|am mau|ket ren|bao (lau|xa|nhieu|sau))\b/;
const BUYING = /\b(mua|dat nhe|lay|chot|tu van|gui (link|hinh|anh))\b/;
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
    const heading = line.match(/^###\s+(FAQ-\d+)\s*\|\s*(.+)$/);
    if (heading) {
      current = { id: heading[1], question: heading[2].trim(), answer: '' };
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

function loadIndex(sourceKey) {
  const text = readKnowledgeFile('brand_faq.md', sourceKey);
  const cached = cache.get(sourceKey);
  if (cached && cached.text === text) return cached;
  const entries = parseBrandFaq(text);
  const frequency = new Map();
  entries.forEach(entry => entry.tokens.forEach(token => frequency.set(token, (frequency.get(token) || 0) + 1)));
  const index = { text, entries, weight: token => Math.log(1 + (entries.length + 1) / ((frequency.get(token) || 0) + 0.5)) };
  cache.set(sourceKey, index);
  return index;
}

function matchBrandFaq({ userText = '', sourceKey = '', conversationContext = {}, limit = 3, minScore = 0.45 } = {}) {
  const message = normalizeText(userText);
  if (!message || NOT_KNOWLEDGE.test(message) || BUYING.test(message) || !QUESTION.test(message)) return [];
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
  if (!content.length) return [];

  const sum = list => list.reduce((total, token) => total + weight(token), 0);
  const queryWeight = sum(query);
  return entries
    .filter(entry => (entry.models.length
      ? entry.models.some(model => models.has(model))
      : !entry.brands.length || (!otherBrandContext && entry.brands.some(brand => brands.includes(brand)))))
    .map(entry => {
      const shared = entry.tokens.filter(token => query.includes(token));
      // The brand alone never makes a match.
      if (!shared.some(token => !BRANDS.includes(token) && !MODEL_TOKEN.test(token))) return { entry, score: 0 };
      const score = 2 * sum(shared) / (queryWeight + sum(entry.tokens));
      return { entry, score };
    })
    .filter(item => item.score >= minScore)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map(({ entry, score }) => ({ id: entry.id, question: entry.question, answer: entry.answer, score: Number(score.toFixed(2)) }));
}

function brandFaqMode() {
  const mode = String(process.env.BRAND_FAQ_MODE || 'off').trim().toLowerCase();
  return ['on', 'shadow'].includes(mode) ? mode : 'off';
}

// Text for the reply and judge prompts; empty unless BRAND_FAQ_MODE=on.
function brandFaqText(options = {}) {
  if (brandFaqMode() !== 'on') return '';
  return matchBrandFaq(options).map(item => `Hỏi: ${item.question}\nĐáp: ${item.answer}`).join('\n\n');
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

module.exports = { matchBrandFaq, parseBrandFaq, brandFaqMode, brandFaqText, logBrandFaqShadow };
