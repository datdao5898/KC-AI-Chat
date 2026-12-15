// When the keyword search finds no product for a product question, a small model rewrites
// the customer's words into catalog search terms and the search runs once more.
// 2026-12-14: "telesin 18prm len 2x" found nothing (18PRM read as a model code) and the
// customer was told Telesin lenses are not sold; a person reads it as "Telesin lens 2x for
// iPhone 18 Pro Max" at once. The rewrite only proposes search words: the products, prices
// and stock still come from the catalog search.
//
// SEARCH_REWRITE_MODE: on (default) | shadow (rewrite and log, keep the old result) | off.
const fs = require('fs');
const path = require('path');
const { chatCompletion } = require('./llmClient');

const LOG_FILE = path.join(__dirname, '..', 'data', 'search_rewrite.log');

function searchRewriteMode() {
  // Under `node --test` it is off unless a test turns it on: no model calls, no log lines.
  const fallback = process.env.NODE_TEST_CONTEXT ? 'off' : 'on';
  const mode = String(process.env.SEARCH_REWRITE_MODE || fallback).trim().toLowerCase();
  return ['on', 'shadow', 'off'].includes(mode) ? mode : 'on';
}

function askSmallModel(prompt) {
  return chatCompletion({
    model: process.env.SUMMARY_MODEL || process.env.OPENAI_MODEL || 'gpt-5.4-mini',
    temperature: 0,
    timeoutMs: 8000,
    maxOutputTokens: 200,
    maxAttempts: 2,
    retryMaxOutputTokens: 400,
    reasoningEffort: process.env.OPENAI_REASONING_EFFORT || 'minimal',
    messages: [{ role: 'user', content: prompt }]
  });
}

function buildRewritePrompt(userText = '', history = []) {
  const recent = (history || []).slice(-4)
    .map(m => `${m.sender_type === 'customer' ? 'Khách' : 'Shop'}: ${String(m.text || '').slice(0, 200)}`)
    .join('\n');
  return `Khách nhắn cho shop bán thiết bị quay chụp, livestream, phụ kiện điện thoại. Tìm theo từ khóa trong danh mục sản phẩm của shop không ra kết quả.

${recent ? `Hội thoại gần đây:\n${recent}\n\n` : ''}Tin nhắn mới nhất của khách: ${String(userText || '').slice(0, 600)}

Viết lại tin nhắn mới nhất thành từ khóa để tìm sản phẩm khách đang hỏi: hãng, loại sản phẩm (tiếng Việt hoặc tiếng Anh như tên sản phẩm hay ghi), model, phiên bản.
- Viết tắt và lỗi gõ đổi ra đầy đủ: "ip18prm"/"18prm" = iPhone 18 Pro Max, "len" = lens, "tripot" = tripod, "mic" = micro.
- Thiết bị khách đang dùng (điện thoại, máy ảnh) ghi sau chữ "cho", ví dụ "Telesin lens 2x cho iPhone 18 Pro Max".
- Bỏ lời chào, số lượng, giá, câu hỏi còn hàng/giao hàng.
- Không đoán thêm hãng hay model khách không nhắc.
Nếu khách không hỏi một sản phẩm cụ thể thì trả lời đúng chữ NONE.
Chỉ trả lời MỘT dòng từ khóa, không giải thích.`;
}

function cleanRewrite(answer = '') {
  const line = String(answer || '').split(/\r?\n/).map(s => s.trim()).find(Boolean) || '';
  const cleaned = line.replace(/^["'`]+|["'`.]+$/g, '').replace(/^(từ khóa|tu khoa|keywords?)\s*:\s*/i, '').trim();
  if (!cleaned || /^none$/i.test(cleaned) || cleaned.length > 120) return '';
  return cleaned;
}

async function rewriteSearchQuery({ userText = '', history = [], askModel = askSmallModel } = {}) {
  if (searchRewriteMode() === 'off') return '';
  try {
    return cleanRewrite(await askModel(buildRewritePrompt(userText, history)));
  } catch (error) {
    console.error('Search rewrite error:', error.message);
    return '';
  }
}

function logSearchRewrite(entry = {}) {
  try {
    fs.appendFileSync(LOG_FILE, `${JSON.stringify({ ts: new Date().toISOString(), mode: searchRewriteMode(), ...entry })}\n`);
  } catch (error) {
    console.error('Search rewrite log error:', error.message);
  }
}

module.exports = { rewriteSearchQuery, logSearchRewrite, searchRewriteMode, cleanRewrite, buildRewritePrompt };
