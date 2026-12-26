const { isPhoneCorrection, isValidVnPhone, isValidTaxCode, digitsOf } = require('./customerInfo');
const { getOrCreateCustomer, clearCustomerPhone, getOrCreateConversation, saveMessage, getRecentMessages, updateCustomerLearning, updateConversationSummary, flagHandoff, updateConversationContext, setConversationAutoReply, markConversationTest } = require('./db');
const { isBotOptOutRequest, optOutAcknowledgement, OPT_OUT_REASON, HANDOFF_REASON } = require('./botOptOut');
const { classifyIntent } = require('./intent');
const { generateReply, summarizeConversation, summarizeConversationFast, detectMessageLanguage, extractContactInfo } = require('./ai');
const { isBareGreeting, understandCustomerMessage, translateReply, runInLanguageScope, setCurrentMessageLanguage } = require('./messageLanguage');
const { notifyStaff, notifyNewMessage } = require('./staffAlert');
const { logAiResponse } = require('./aiTrace');
const {
  buildSourceContext,
  resolveCustomerBrand,
  applyCustomerBranding
} = require('./sourceRegistry');
const { judgeAiReply } = require('./replyJudge');
const { getReplySchedule, aiReplyDecision } = require('./replySchedule');

const STAFF_HOURS_REASON = 'Tin nhắn trong giờ làm việc: nhân viên trả lời';
const { analyzeProductImages } = require('./mediaVision');
const { resolveConversationContext, updateContextFromReply } = require('./conversationContext');
const { parseCustomerMessage } = require('./customerIntentParser');
const { validateAiReply } = require('./replyValidator');
const { enforceVerifiedContactInfo } = require('./storeContacts');

function normalizeForMatch(text) {
  return String(text || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[đĐ]/g, 'd')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function isPolicyFollowUpText(text, intent) {
  const normalized = normalizeForMatch(text);
  return intent === 'warranty'
    || /\b(full vat|vat|hoa don|xuat hoa don|xuat vat|bao hanh|doi tra|chinh sach|warranty|return policy|invoice)\b/i.test(normalized);
}

function isVatInvoiceFollowUpText(text) {
  const normalized = normalizeForMatch(text);
  return /\b(full vat|vat|hoa don|xuat hoa don|xuat vat|invoice)\b/i.test(normalized);
}

function isGenericConsultationRequest(text, intent) {
  const normalized = normalizeForMatch(text);
  const words = normalized.split(/\s+/).filter(Boolean);
  if (!['product_search', 'general'].includes(intent)) return false;
  const genericWords = new Set([
    'anh', 'chi', 'em', 'minh', 'toi', 'shop', 'ben', 'co', 'khong', 'a',
    'tu', 'van', 'gioi', 'thieu', 'goi', 'y', 'san', 'pham', 'sp', 'can',
    'cho', 'hoi', 'mua', 'muon', 'tim', 'hieu', 'do', 'quay', 'phim', 'chup',
    'phu', 'kien', 'lens', 'micro', 'mic', 'den', 'tripod', 'gimbal', 'filter', 'camera'
  ]);
  const hasSpecificIdentity = words.some(word => !genericWords.has(word));
  return words.length <= 10
    && /\b(tu van|gioi thieu|goi y|san pham|sp|can tu van|cho hoi|can mua|muon mua|tim hieu|do quay phim|do quay chup|phu kien)\b/i.test(normalized)
    && !hasSpecificIdentity
    && !/\b(gia|bao nhieu|con hang|co hang|model|sku|ulanzi|synco|viltrox|maono|boya|fifine|nanlite|zhiyun)\b/i.test(normalized);
}

function isUnresolvedReplySource(aiSource = '') {
  const source = String(aiSource || '').trim();
  return source === 'rule_no_catalog_match'
    || source === 'provider_no_catalog_match'
    || source === 'fallback'
    || source === 'fallback_product_specs'
    || source === 'guardrail_fallback'
    || source === 'guardrail_fallback_product_specs';
}

function detectHandoff({ text, intent, aiError, ragProducts, aiSource = '' }) {
  const t = String(text || '').toLowerCase();
  const normalized = normalizeForMatch(text);
  // A hotline/address request answered from the FAQ contact section is resolved; the
  // reply itself raises a handoff when that source has no contact data.
  if (aiSource === 'rule_source_store_info') return { needed: false };
  if (intent === 'human') return { needed: true, reason: 'Khách yêu cầu gặp nhân viên' };
  if (/(không phản hồi|khong phan hoi|chưa phản hồi|chua phan hoi|không ai trả lời|khong ai tra loi|gọi lại|goi lai|liên hệ lại|lien he lai|khiếu nại|khieu nai|bảo hành lỗi|bao hanh loi)/i.test(t)) {
    return { needed: true, reason: 'Khách cần follow-up/khiếu nại' };
  }
  if (/(còn hàng|có hàng|tồn kho|còn không|con hang|co hang|ton kho|con khong|co ban khong)/i.test(normalized) || /\b(?:available|in stock)\b/i.test(t)) {
    return { needed: true, reason: 'Khách hỏi thông tin tồn kho/còn hàng' };
  }
  if (/\b(hoi|hỏi).{0,30}(tu van|tư vấn|gioi thieu|giới thiệu)|\b(tu van|tư vấn).{0,30}(sai|nham|nhầm|lac de|lạc đề)|\b(dang hoi|đang hỏi).{0,50}(tu van|tư vấn)/i.test(normalized)) {
    return { needed: true, reason: 'Khách phản hồi AI tư vấn sai/lạc đề' };
  }
  // A deterministic catalog fallback can still be useful when the provider fails.
  // Escalate only when the failure also leaves us without product evidence.
  if (aiError && (!ragProducts || ragProducts.length === 0)) {
    return { needed: true, reason: 'AI lỗi và chưa có dữ liệu đủ chắc chắn để trả lời' };
  }
  if (isVatInvoiceFollowUpText(text)) {
    return { needed: false };
  }
  if (isPolicyFollowUpText(text, intent)) {
    return { needed: false };
  }
  if (
    ['buy', 'price', 'product_search', 'product_specs', 'order'].includes(intent)
    && (!ragProducts || ragProducts.length === 0)
    && !isGenericConsultationRequest(text, intent)
    && isUnresolvedReplySource(aiSource)
  ) {
    return { needed: true, reason: 'Không có dữ liệu sản phẩm phù hợp trong RAG' };
  }
  return { needed: false };
}

function handoffAppendText(lang) {
  if (lang === 'en') {
    return 'I have also forwarded this to KingCom staff for checking, to avoid giving incorrect advice. Please share your phone number or the exact model so our staff can support you faster.';
  }
  if (lang === 'zh') {
    return '我也已将此信息转交给 KingCom 员工确认，以避免提供错误建议。请留下电话号码或具体型号，方便员工更快协助您。';
  }
  return 'Dạ em đã chuyển thông tin này cho nhân viên KingCom kiểm tra để tránh tư vấn sai. Anh/chị cho em xin thêm số điện thoại hoặc model cụ thể để tư vấn viên hỗ trợ nhanh hơn ạ.';
}

// The handoff still alerts staff (Lark); the reply is no longer padded with "em đã chuyển
// nhân viên… cho em xin số điện thoại hoặc model" (anh chose this on 2026-12-01: it was
// appended to complete answers, e.g. after the judge's corrected reply). Only an empty
// reply gets that sentence, so the customer is never left with nothing.
function improveNoDataReply(reply, handoff, customerText = '') {
  if (!handoff?.needed || handoff.replyComplete) return reply;
  if (!String(reply || '').trim()) return handoffAppendText(detectMessageLanguage(customerText));
  return reply;
}

// Nothing to say about products: the model is unavailable, or every sentence was removed.
function buildStaffOnlyReply(language = 'vi') {
  if (language === 'en') return 'I have forwarded your message to KingCom staff. They will reply to you as soon as possible.';
  if (language === 'zh') return '我已将您的消息转交给 KingCom 员工，工作人员会尽快回复您。';
  return 'Dạ em đã chuyển tin nhắn của anh/chị cho nhân viên KingCom, nhân viên sẽ phản hồi anh/chị sớm nhất ạ.';
}

function buildJudgeRejectedReply(customerText = '') {
  const lang = detectMessageLanguage(customerText);
  if (lang === 'en') {
    return 'I am checking again to avoid giving incorrect advice. I cannot safely confirm a matching product from the current data, so I have forwarded this to KingCom staff for a more accurate check.';
  }
  if (lang === 'zh') {
    return '我会重新核对，避免提供错误建议。目前我无法从现有资料中安全确认匹配的产品，因此已转交 KingCom 员工进一步确认。';
  }
  return 'Dạ em kiểm tra lại để tránh tư vấn sai. Hiện em chưa thể xác nhận chắc chắn sản phẩm phù hợp trong dữ liệu hiện tại, nên em đã chuyển thông tin cho nhân viên KingCom kiểm tra chính xác hơn ạ.';
}

function normalizeCustomerReply(reply) {
  return String(reply || '')
    .replace(/\*\*/g, '')
    .replace(/[\u200D\uFE0E\uFE0F]/g, '')
    .replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, '')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function contactAcknowledgement(language = 'vi') {
  if (language === 'en') {
    return 'I already have the phone number you provided and will use it for staff follow-up when needed.';
  }
  if (language === 'zh') {
    return '\u6211\u5df2\u8bb0\u5f55\u60a8\u63d0\u4f9b\u7684\u7535\u8bdd\u53f7\u7801\uff0c\u5982\u9700\u4eba\u5de5\u8ddf\u8fdb\uff0c\u5de5\u4f5c\u4eba\u5458\u4f1a\u4f7f\u7528\u8be5\u53f7\u7801\u8054\u7cfb\u60a8\u3002';
  }
  return 'D\u1ea1 em \u0111\u00e3 c\u00f3 s\u1ed1 \u0111i\u1ec7n tho\u1ea1i anh/ch\u1ecb cung c\u1ea5p v\u00e0 s\u1ebd d\u00f9ng s\u1ed1 n\u00e0y \u0111\u1ec3 nh\u00e2n vi\u00ean h\u1ed7 tr\u1ee3 khi c\u1ea7n \u1ea1.';
}

function contactNumberAnswer(customer, language = 'vi') {
  const phone = String(customer?.phone || '').trim();
  if (!phone) return contactAcknowledgement(language);
  if (language === 'en') return `The phone number you provided is ${phone}.`;
  if (language === 'zh') return `\u60a8\u521a\u63d0\u4f9b\u7684\u7535\u8bdd\u53f7\u7801\u662f ${phone}\u3002`;
  return `D\u1ea1, s\u1ed1 \u0111i\u1ec7n tho\u1ea1i anh/ch\u1ecb \u0111\u00e3 cung c\u1ea5p l\u00e0 ${phone} \u1ea1.`;
}

function isPhoneNumberQuestion(text) {
  const normalized = normalizeForMatch(text);
  return /\b(sdt|so dien thoai|so dt|phone number|contact number|telephone number)\b/i.test(normalized)
    && /\b(la gi|la so may|so may|vua gui|vua cung cap|minh gui|minh vua|toi gui|toi vua|my|provided|gave|sent)\b/i.test(normalized);
}

function isContactSubmission(text) {
  const contact = extractContactInfo(text);
  return Boolean(contact.phone);
}

function stripUnneededPhoneAcknowledgement(reply, customerText = '') {
  if (isPhoneNumberQuestion(customerText) || isContactSubmission(customerText)) return String(reply || '');
  return String(reply || '')
    .replace(/(?:^|\n+)\s*D\u1ea1\s+em\s+\u0111\u00e3\s+c\u00f3\s+s\u1ed1\s+\u0111i\u1ec7n\s+tho\u1ea1i\s+anh\/ch\u1ecb\s+cung\s+c\u1ea5p\s+v\u00e0\s+s\u1ebd\s+d\u00f9ng\s+s\u1ed1\s+n\u00e0y\s+\u0111\u1ec3\s+nh\u00e2n\s+vi\u00ean\s+h\u1ed7\s+tr\u1ee3\s+khi\s+c\u1ea7n\s+\u1ea1\.?/giu, '\n')
    .replace(/(?:^|\n+)\s*I already have the phone number you provided and will use it for staff follow-up when needed\.?/giu, '\n');
}

function asksForPhoneAgain(text) {
  const raw = String(text || '');
  const normalized = normalizeForMatch(raw);
  const mentionsPhone = /\b(so dien thoai|sdt|phone number|contact number|telephone number)\b/i.test(normalized)
    || /[\u7535\u8bdd\u96fb\u8a71][\u53f7\u865f]?[\u7801\u78bc]?/u.test(raw);
  if (!mentionsPhone) return false;
  return /\b(cho .* xin|de lai|vui long|cung cap|chia se|gui .* so|may i have|please share|please leave|please provide|share your|leave your|provide your)\b/i.test(normalized)
    || /(?:\u8bf7|\u8acb)(?:\u7559\u4e0b|\u63d0\u4f9b|\u53d1\u9001|\u767c\u9001)/u.test(raw);
}

// "mã đơn hoặc số điện thoại đặt hàng" -> "mã đơn": the sentence still asks for something the
// shop does not have. Dropping it whole left empty or half replies (19-26/12: 2 empty, 6 cut).
const PHONE_WORDS = '(?:số điện thoại|sđt|sdt|số đt)(?:\\s+(?:đặt hàng|mua hàng|nhận hàng|đặt đơn|liên hệ))?(?:\\s*\\([\\d\\s.]+\\))?';
const PHONE_AFTER = new RegExp(`\\s*(?:,|\\/|hoặc|hay|và|cùng|kèm)\\s*(?:cả\\s+)?${PHONE_WORDS}`, 'giu');
const PHONE_BEFORE = new RegExp(`${PHONE_WORDS}\\s*(?:,|\\/|hoặc|hay|và|cùng|kèm)\\s*(?=(?:mã|tên|model|link|địa chỉ|email|hình|ảnh)(?!\\p{L}))`, 'giu');

function withoutPhoneAlternative(sentence = '') {
  const source = String(sentence).normalize('NFC');
  const kept = source.replace(PHONE_AFTER, '').replace(PHONE_BEFORE, '');
  return kept !== source && !asksForPhoneAgain(kept) ? kept : '';
}

function avoidRepeatedContactRequest(reply, customer = {}, customerText = '') {
  if (!String(customer?.phone || '').trim()) return String(reply || '');

  const language = detectMessageLanguage(customerText || reply);
  const shouldAnswerPhoneQuestion = isPhoneNumberQuestion(customerText);
  const parts = String(reply || '').split(/(\n+|(?<=[.!?\u3002\uff01\uff1f])\s+)/u);
  let replaced = false;
  const cleaned = parts.map(part => {
    if (!asksForPhoneAgain(part)) return part;
    const kept = shouldAnswerPhoneQuestion ? '' : withoutPhoneAlternative(part);
    if (kept) return kept;
    if (replaced) return '';
    replaced = true;
    return shouldAnswerPhoneQuestion ? contactNumberAnswer(customer, language) : '';
  }).join('');

  return stripUnneededPhoneAcknowledgement(cleaned, customerText)
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function estimateHumanReplyDelayMs(reply, elapsedMs) {
  if (process.env.HUMAN_REPLY_DELAY_ENABLED === 'false') return 0;
  const text = String(reply || '');
  const minMs = Number(process.env.HUMAN_REPLY_DELAY_MIN_MS || 900);
  const maxMs = Number(process.env.HUMAN_REPLY_DELAY_MAX_MS || 6500);
  const perCharMs = Number(process.env.HUMAN_REPLY_DELAY_MS_PER_CHAR || 10);
  const perLineMs = Number(process.env.HUMAN_REPLY_DELAY_MS_PER_LINE || 220);
  const jitterMs = Number(process.env.HUMAN_REPLY_DELAY_JITTER_MS || 500);
  const lineCount = Math.max(1, text.split(/\r?\n/).filter(Boolean).length);
  const targetMs = Math.max(minMs, (text.length * perCharMs) + (lineCount * perLineMs));
  const jitter = jitterMs > 0 ? Math.floor(Math.random() * jitterMs) : 0;
  return Math.max(0, Math.min(maxMs, targetMs + jitter) - elapsedMs);
}

function updateConversationSummaryInBackground(conversationId, customerId, customer, language = 'vi') {
  if (process.env.AUTO_SUMMARY === 'false') return;
  setTimeout(async () => {
    try {
      const summaryMessages = await getRecentMessages(conversationId, 20);
      let summary = '';
      if (process.env.AUTO_AI_SUMMARY !== 'false') {
        const attempts = Math.max(1, Number(process.env.AUTO_SUMMARY_RETRIES || 2));
        for (let attempt = 1; attempt <= attempts && !summary; attempt += 1) {
          try {
            summary = await summarizeConversation({
              messages: summaryMessages,
              customer,
              language,
              fallbackOnError: false
            });
          } catch (error) {
            console.warn(`auto summary attempt ${attempt}/${attempts} failed:`, error.message);
            if (attempt < attempts) {
              await sleep(Number(process.env.AUTO_SUMMARY_RETRY_DELAY_MS || 500));
            }
          }
        }
      }
      if (!summary) summary = summarizeConversationFast({ messages: summaryMessages, customer });
      if (summary) await updateConversationSummary(conversationId, customerId, summary);
    } catch (e) {
      console.error('auto summary error:', e.message);
    }
  }, Number(process.env.AUTO_SUMMARY_DELAY_MS || 250));
}

function parseRawJson(rawJson) {
  if (!rawJson) return {};
  if (typeof rawJson === 'object') return rawJson;
  try {
    return JSON.parse(rawJson);
  } catch {
    return {};
  }
}

function enrichHistoryWithMediaContext(messages = []) {
  return (messages || []).map(message => {
    const raw = parseRawJson(message.raw_json);
    const searchText = String(raw?._media?.vision?.searchText || '').trim();
    if (!searchText) return message;
    return {
      ...message,
      text: `${message.text || '[Customer sent a product image]'}\n[Internal image analysis: ${searchText}]`
    };
  });
}

function parseMessageTimestamp(value) {
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'number') return Number.isFinite(value) ? value : NaN;
  const raw = String(value || '').trim();
  if (!raw) return NaN;
  const hasTimezone = /(?:z|[+-]\d{2}:?\d{2})$/i.test(raw);
  const normalized = hasTimezone || !/^\d{4}-\d{2}-\d{2}[t\s]\d{2}:\d{2}/i.test(raw)
    ? raw
    : `${raw.replace(' ', 'T')}Z`;
  return new Date(normalized).getTime();
}

function trimHistoryToActiveSession(messages = [], maxGapMinutes = Number(process.env.CONVERSATION_CONTEXT_MAX_GAP_MINUTES || 360)) {
  const rows = [...(messages || [])];
  if (rows.length < 2) return rows;
  const maxGapMs = Math.max(1, Number(maxGapMinutes) || 360) * 60 * 1000;
  let sessionStart = 0;

  for (let index = rows.length - 1; index > 0; index--) {
    const currentTime = parseMessageTimestamp(rows[index].created_at || rows[index].createdAt || 0);
    const previousTime = parseMessageTimestamp(rows[index - 1].created_at || rows[index - 1].createdAt || 0);
    if (!Number.isFinite(currentTime) || !Number.isFinite(previousTime) || currentTime <= 0 || previousTime <= 0) continue;
    if (currentTime - previousTime > maxGapMs) {
      sessionStart = index;
      break;
    }
  }

  return rows.slice(sessionStart);
}

function buildImageFallbackReply(customerText = '') {
  const language = detectMessageLanguage(customerText);
  if (language === 'en') {
    return 'I received the product image, but I could not identify it reliably. Please send a clearer photo of the product label or model code. I have also forwarded the image to KingCom staff for checking.';
  }
  if (language === 'zh') {
    return '我已收到产品图片，但目前无法可靠识别。请补充一张更清晰的产品标签或型号照片；我也已将图片转交给 KingCom 员工进一步确认。';
  }
  return 'Dạ em đã nhận được hình ảnh sản phẩm nhưng chưa thể nhận dạng chắc chắn. Anh/chị gửi thêm ảnh rõ phần nhãn hoặc mã model giúp em; em cũng đã chuyển hình cho nhân viên KingCom kiểm tra thêm ạ.';
}

// testMode (admin test chat): same AI pipeline, but the conversation is hidden from the
// dashboard, no staff alert is created or sent, and the reply carries debug details.
function announceNewMessage(payload) {
  notifyNewMessage(payload).catch(e => console.error('notifyNewMessage error:', e.message));
}

// Seconds to wait for the customer to stop typing before replying (REPLY_MERGE_WINDOW_SECONDS,
// default 15). Only for channels the AI pushes replies to (Zalo, Facebook): the website
// widget locks its send button until the reply arrives, so it never sends a burst.
function replyMergeWindowMs({ sendFn, testMode } = {}) {
  if (testMode || !sendFn) return 0;
  const seconds = Number(process.env.REPLY_MERGE_WINDOW_SECONDS ?? 15);
  return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : 0;
}

const latestInboundByConversation = new Map();

// True when no newer message arrived in this conversation during the window.
async function waitForQuietConversation(conversationId, messageId, windowMs) {
  const key = String(conversationId);
  const token = String(messageId);
  latestInboundByConversation.set(key, token);
  await sleep(windowMs);
  if (latestInboundByConversation.get(key) !== token) return false;
  latestInboundByConversation.delete(key);
  return true;
}

// Customer messages after the last outbound message (AI or staff), oldest first.
function collectCustomerBurst(messages = []) {
  const burst = [];
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].direction !== 'in') break;
    burst.unshift(messages[i]);
  }
  return burst;
}

const IMAGE_PLACEHOLDER = '[Khách gửi hình ảnh sản phẩm]';

// One text for the whole burst: the customer's words joined in order, plus what the
// image recognition found in any photos they sent.
function mergeBurstText(burst = []) {
  const texts = [];
  const imageNotes = [];
  let imageCount = 0;
  for (const message of burst) {
    const messageText = String(message.text || '').trim();
    if (messageText && messageText !== IMAGE_PLACEHOLDER) texts.push(messageText);
    const media = parseRawJson(message.raw_json)?._media;
    if (media) {
      imageCount += 1;
      if (media.vision?.recognized && media.vision.searchText) imageNotes.push(media.vision.searchText);
    }
  }
  const text = texts.join('\n');
  const stored = burst.map(message => String(message.text || '').trim()).filter(Boolean).join('\n');
  const customerText = text || (imageCount ? 'Khách gửi hình ảnh sản phẩm.' : '');
  const processing = imageNotes.length
    ? `${customerText}\n\n[Internal image analysis: ${imageNotes.join(' | ')}]`
    : (customerText || 'Khách gửi hình ảnh sản phẩm và cần hỗ trợ nhận dạng.');
  return { text, stored, processing };
}

function processIncoming(message) {
  return runInLanguageScope(() => handleIncoming(message));
}

async function handleIncoming({ channel, externalUserId, text, externalMessageId, raw, imageUrls = [], visionImageInputs = [], customerAttrs = {}, sendFn, testMode = false }) {
  const startedAt = Date.now();
  let originalText = String(text || '').trim();
  const mediaUrls = [...new Set((imageUrls || []).filter(Boolean))].slice(0, 3);
  const visionEnabled = (channel === 'facebook' && process.env.FACEBOOK_IMAGE_RECOGNITION_ENABLED !== 'false')
    || (channel === 'zalo' && process.env.ZALO_IMAGE_RECOGNITION_ENABLED !== 'false');
  const source = buildSourceContext({ channel, raw, customerAttrs });
  const customerBrand = resolveCustomerBrand(source);
  const vision = mediaUrls.length
    ? await analyzeProductImages({
        imageUrls: mediaUrls,
        imageInputs: visionImageInputs,
        customerText: originalText,
        sourceName: source.sourceName,
        enabled: visionEnabled
      })
    : null;
  let storedText = originalText || (mediaUrls.length ? '[Khách gửi hình ảnh sản phẩm]' : '');
  const buildProcessingText = customerText => (vision?.recognized && vision.searchText
    ? `${customerText || 'Khách gửi hình ảnh sản phẩm.'}\n\n[Internal image analysis: ${vision.searchText}]`
    : (customerText || 'Khách gửi hình ảnh sản phẩm và cần hỗ trợ nhận dạng.'));
  let processingText = buildProcessingText(originalText);
  const rawWithMedia = mediaUrls.length
    ? {
        ...(raw && typeof raw === 'object' ? raw : { original: raw }),
        _media: { imageUrls: mediaUrls, vision }
      }
    : raw;
  const contactInfo = extractContactInfo(originalText);
  const enrichedCustomerAttrs = { ...customerAttrs };
  if (contactInfo.name) enrichedCustomerAttrs.name = contactInfo.name;
  if (contactInfo.phone) enrichedCustomerAttrs.phone = contactInfo.phone;
  if (contactInfo.email) enrichedCustomerAttrs.email = contactInfo.email;
  if (contactInfo.companyName) enrichedCustomerAttrs.companyName = contactInfo.companyName;
  if (contactInfo.taxCode) enrichedCustomerAttrs.taxCode = contactInfo.taxCode;
  if (contactInfo.companyAddress) enrichedCustomerAttrs.companyAddress = contactInfo.companyAddress;
  if (contactInfo.invoiceEmail) enrichedCustomerAttrs.invoiceEmail = contactInfo.invoiceEmail;
  let customer = await getOrCreateCustomer(channel, externalUserId, enrichedCustomerAttrs);
  // Repairs a profile that took a tax code for a phone: the customer corrected it, or the
  // saved "phone" has just been given as their tax code.
  const savedPhone = String(customer.phone || '');
  const phoneIsTaxCode = Boolean(contactInfo.taxCode) && digitsOf(contactInfo.taxCode).startsWith(digitsOf(savedPhone)) && Boolean(digitsOf(savedPhone));
  if (savedPhone && !contactInfo.phone && (phoneIsTaxCode || isPhoneCorrection(originalText))) {
    await clearCustomerPhone(customer.id);
    delete enrichedCustomerAttrs.phone;
    if (!contactInfo.taxCode && !customer.tax_code && !isValidVnPhone(savedPhone) && isValidTaxCode(savedPhone)) {
      enrichedCustomerAttrs.taxCode = digitsOf(savedPhone);
    }
    customer = await getOrCreateCustomer(channel, externalUserId, enrichedCustomerAttrs);
  }
  const conversation = await getOrCreateConversation(customer.id, channel, source.sourceKey, source.sourceName, source.sourceGroup);
  if (testMode) await markConversationTest(conversation.id);
  let { intent, confidence } = classifyIntent(processingText);
  let parsedCustomerMessage = parseCustomerMessage(processingText, {
    sourceKey: source.sourceKey,
    sourceName: source.sourceName,
    sourceGroup: source.sourceGroup,
    existingContext: conversation.conversation_context
  });
  const rawWithParsedMessage = {
    ...(rawWithMedia && typeof rawWithMedia === 'object' ? rawWithMedia : (rawWithMedia ? { original: rawWithMedia } : {})),
    _parsedMessage: parsedCustomerMessage
  };
  const inbound = await saveMessage({
    conversationId: conversation.id,
    customerId: customer.id,
    channel,
    externalMessageId,
    direction: 'in',
    senderType: 'customer',
    text: storedText,
    rawJson: rawWithParsedMessage,
    intent,
    sourceGroup: source.sourceGroup,
    sourceKey: source.sourceKey,
    sourceName: source.sourceName
  });
  await updateCustomerLearning(customer.id, conversation.id, intent, processingText);

  const recentMessages = await getRecentMessages(conversation.id, 12);
  let history = enrichHistoryWithMediaContext(trimHistoryToActiveSession(recentMessages));
  let conversationContext = resolveConversationContext({
    userText: processingText,
    history,
    existingContext: conversation.conversation_context,
    intent,
    sourceKey: source.sourceKey,
    sourceName: source.sourceName,
    sourceGroup: source.sourceGroup,
    parsedMessage: parsedCustomerMessage
  });
  await updateConversationContext(conversation.id, conversationContext);

  // The customer asked to stop the automatic replies ("bỏ cái trả lời tự động đi"): the AI is
  // turned off for this conversation, staff are alerted, the customer gets one confirmation
  // (none if staff are already chatting), and every later message goes to Lark (see below).
  if (conversation.auto_reply !== 0 && isBotOptOutRequest(originalText)) {
    // Earlier messages of the same burst, still waiting to be merged, get no AI reply either.
    latestInboundByConversation.set(String(conversation.id), String(inbound.id));
    await setConversationAutoReply(conversation.id, false, OPT_OUT_REASON);
    const staffPauseMinutes = Number(process.env.STAFF_ACTIVE_PAUSE_MINUTES ?? 30);
    const lastStaff = [...recentMessages].reverse().find(message => message.sender_type === 'staff');
    const staffRecentlyActive = Boolean(lastStaff) && Date.now() - parseMessageTimestamp(lastStaff.created_at) < staffPauseMinutes * 60 * 1000;
    if (!testMode) {
      const alertId = await flagHandoff({
        conversationId: conversation.id,
        customerId: customer.id,
        channel,
        reason: HANDOFF_REASON,
        message: storedText,
        sourceGroup: source.sourceGroup,
        sourceKey: source.sourceKey,
        sourceName: source.sourceName
      });
      notifyStaff(alertId, { channel, externalUserId, intent, reason: HANDOFF_REASON, text: storedText, conversationId: conversation.id, sourceGroup: source.sourceGroup, sourceKey: source.sourceKey, sourceName: source.sourceName }).catch(e => console.error('notifyStaff error:', e.message));
    }
    const reply = staffRecentlyActive ? '' : optOutAcknowledgement(source.sourceName);
    let deliveryStatus = !reply ? 'not_sent_staff_active' : (sendFn ? 'pending' : 'returned_via_http');
    let deliveryError = '';
    if (reply && sendFn) {
      try {
        const sendResult = await sendFn(externalUserId, reply, { channel, raw, source, conversation, customer });
        deliveryStatus = sendResult?.dryRun ? 'dry_run' : 'sent';
      } catch (e) {
        deliveryStatus = 'failed';
        deliveryError = e.message || String(e);
        console.error('send opt-out confirmation error:', deliveryError);
      }
    }
    if (reply) {
      await saveMessage({
        conversationId: conversation.id,
        customerId: customer.id,
        channel,
        direction: 'out',
        senderType: 'ai',
        text: reply,
        rawJson: { reply_to: inbound.id, botOptOut: true },
        intent,
        aiUsed: false,
        deliveryStatus,
        deliveryError,
        sourceGroup: source.sourceGroup,
        sourceKey: source.sourceKey,
        sourceName: source.sourceName
      });
    }
    logAiResponse({
      channel,
      externalUserId,
      conversationId: conversation.id,
      testMode,
      inboundMessageId: inbound.id,
      intent,
      confidence,
      customerText: processingText,
      parsedCustomerMessage,
      skipped: 'customer_opted_out',
      reply,
      handoffNeeded: true,
      handoffReason: HANDOFF_REASON,
      deliveryStatus,
      deliveryError
    });
    return { ok: deliveryStatus !== 'failed', skipped: 'customer_opted_out', conversationId: conversation.id, customerId: customer.id, intent, confidence, reply, aiUsed: false, needsHuman: true, handoffReason: HANDOFF_REASON, deliveryStatus, deliveryError };
  }

  const autoReply = testMode || (process.env.AUTO_REPLY !== 'false' && conversation.auto_reply !== 0);
  if (!autoReply) {
    logAiResponse({
      channel,
      externalUserId,
      conversationId: conversation.id,
      inboundMessageId: inbound.id,
      intent,
      confidence,
      customerText: processingText,
      imageCount: mediaUrls.length,
      visionRecognized: !!vision?.recognized,
      visionError: vision?.error || '',
      parsedCustomerMessage,
      skipped: 'auto_reply_off'
    });
    if (!testMode) {
      const customerAsked = conversation.auto_reply_off_reason === OPT_OUT_REASON;
      announceNewMessage({
        channel, externalUserId, customer, text: storedText,
        status: customerAsked
          ? 'Khách đã yêu cầu tắt trả lời tự động, AI không trả lời, nhân viên cần trả lời (bật lại AI trong trang quản trị)'
          : 'Hội thoại đã tắt AI tự trả lời, nhân viên cần trả lời',
        everyMessage: customerAsked,
        conversationId: conversation.id, sourceName: source.sourceName, sourceKey: source.sourceKey
      });
    }
    return { ok: true, skipped: 'auto_reply_off', conversationId: conversation.id };
  }

  // Reply schedule: during staff hours the AI stays silent; the conversation is flagged
  // for staff, with one notification per conversation (not per message).
  const schedule = testMode ? null : await getReplySchedule();
  if (schedule && !aiReplyDecision(schedule).aiReplies) {
    logAiResponse({
      channel,
      externalUserId,
      conversationId: conversation.id,
      inboundMessageId: inbound.id,
      intent,
      confidence,
      customerText: processingText,
      parsedCustomerMessage,
      skipped: 'staff_hours'
    });
    const reason = STAFF_HOURS_REASON;
    const staffEngaged = Number(conversation.needs_human) === 1 && conversation.handoff_status === 'in_progress';
    const alreadyAlerted = Number(conversation.needs_human) === 1 && conversation.handoff_status === 'open';
    if (!staffEngaged) {
      const alertId = await flagHandoff({
        conversationId: conversation.id,
        customerId: customer.id,
        channel,
        reason,
        message: storedText,
        sourceGroup: source.sourceGroup,
        sourceKey: source.sourceKey,
        sourceName: source.sourceName
      });
      if (schedule.notifyStaff && !alreadyAlerted) {
        notifyStaff(alertId, { channel, externalUserId, intent, reason, text: storedText, conversationId: conversation.id, sourceGroup: source.sourceGroup, sourceKey: source.sourceKey, sourceName: source.sourceName }).catch(e => console.error('notifyStaff error:', e.message));
      }
    }
    // The staff alert covers the first message; later ones still reach Lark one by one.
    if (schedule.notifyStaff && (staffEngaged || alreadyAlerted)) {
      announceNewMessage({ channel, externalUserId, customer, text: storedText, status: `${reason}${staffEngaged ? ' (nhân viên đang xử lý hội thoại này)' : ''}`, conversationId: conversation.id, sourceName: source.sourceName, sourceKey: source.sourceKey });
    }
    return { ok: true, skipped: 'staff_hours', conversationId: conversation.id };
  }

  // Staff replying in the Zalo OA inbox are recorded as staff messages; while they are
  // actively chatting, the AI stays out of the conversation and only alerts Lark.
  const staffActiveMinutes = Number(process.env.STAFF_ACTIVE_PAUSE_MINUTES ?? 30);
  const lastStaffMessage = [...recentMessages].reverse().find(message => message.sender_type === 'staff');
  const staffActive = !testMode && channel === 'zalo' && staffActiveMinutes > 0 && lastStaffMessage
    && Date.now() - parseMessageTimestamp(lastStaffMessage.created_at) < staffActiveMinutes * 60 * 1000;
  if (staffActive) {
    logAiResponse({
      channel,
      externalUserId,
      conversationId: conversation.id,
      inboundMessageId: inbound.id,
      intent,
      confidence,
      customerText: processingText,
      parsedCustomerMessage,
      skipped: 'staff_active'
    });
    announceNewMessage({ channel, externalUserId, customer, text: storedText, status: `Nhân viên đã trả lời trong ${staffActiveMinutes} phút gần đây, AI không trả lời`, conversationId: conversation.id, sourceName: source.sourceName, sourceKey: source.sourceKey });
    return { ok: true, skipped: 'staff_active', conversationId: conversation.id };
  }

  // Merge a burst: wait until the customer has been quiet for the merge window; only the
  // newest message's handler replies, once, to every customer message since the last reply.
  let burstHasText = Boolean(originalText);
  const mergeWindowMs = replyMergeWindowMs({ sendFn, testMode });
  if (mergeWindowMs > 0) {
    const latest = await waitForQuietConversation(conversation.id, inbound.id, mergeWindowMs);
    if (!latest) {
      logAiResponse({ channel, externalUserId, conversationId: conversation.id, inboundMessageId: inbound.id, intent, confidence, customerText: processingText, parsedCustomerMessage, skipped: 'merged_into_later_message' });
      return { ok: true, skipped: 'merged', conversationId: conversation.id };
    }
    const freshMessages = await getRecentMessages(conversation.id, 20);
    const burst = collectCustomerBurst(freshMessages);
    if (!burst.length) {
      // Staff (or another reply) answered while we were waiting.
      logAiResponse({ channel, externalUserId, conversationId: conversation.id, inboundMessageId: inbound.id, intent, confidence, customerText: processingText, parsedCustomerMessage, skipped: 'answered_during_merge_wait' });
      return { ok: true, skipped: 'answered_during_merge_wait', conversationId: conversation.id };
    }
    if (burst.length > 1) {
      const merged = mergeBurstText(burst);
      burstHasText = Boolean(merged.text);
      originalText = merged.text;
      storedText = merged.stored;
      processingText = merged.processing;
      ({ intent, confidence } = classifyIntent(processingText));
      parsedCustomerMessage = parseCustomerMessage(processingText, {
        sourceKey: source.sourceKey,
        sourceName: source.sourceName,
        sourceGroup: source.sourceGroup,
        existingContext: conversation.conversation_context
      });
      history = enrichHistoryWithMediaContext(trimHistoryToActiveSession(freshMessages.slice(-12)));
      conversationContext = resolveConversationContext({
        userText: processingText,
        history,
        existingContext: conversation.conversation_context,
        intent,
        sourceKey: source.sourceKey,
        sourceName: source.sourceName,
        sourceGroup: source.sourceGroup,
        parsedMessage: parsedCustomerMessage
      });
    }
  }

  // Done only here: messages the AI stays silent on above need no model call.
  const understood = await understandCustomerMessage({ text: originalText, history });
  const customerLanguage = understood?.language || '';
  const foreignCustomer = Boolean(customerLanguage) && customerLanguage !== 'vi';
  const vietnameseText = foreignCustomer ? understood.vietnamese : originalText;
  if (understood) setCurrentMessageLanguage('vi');
  if (foreignCustomer) {
    processingText = buildProcessingText(vietnameseText);
    ({ intent, confidence } = classifyIntent(processingText));
    parsedCustomerMessage = parseCustomerMessage(processingText, {
      sourceKey: source.sourceKey,
      sourceName: source.sourceName,
      sourceGroup: source.sourceGroup,
      existingContext: conversation.conversation_context
    });
    conversationContext = resolveConversationContext({
      userText: processingText,
      history,
      existingContext: conversation.conversation_context,
      intent,
      sourceKey: source.sourceKey,
      sourceName: source.sourceName,
      sourceGroup: source.sourceGroup,
      parsedMessage: parsedCustomerMessage
    });
  }
  const freshCustomer = await getOrCreateCustomer(channel, externalUserId, enrichedCustomerAttrs);
  const mediaRecognitionFailed = mediaUrls.length > 0 && !vision?.recognized && !burstHasText;
  const replyResult = mediaRecognitionFailed
    ? {
        reply: buildImageFallbackReply(vietnameseText),
        aiUsed: 0,
        aiError: false,
        aiErrorMessage: vision?.error || '',
        aiSource: 'vision_fallback',
        searchQuery: '',
        ragProducts: []
      }
    : await generateReply({
        channel,
        userText: processingText,
        history,
        customer: freshCustomer,
        intent,
        sourceKey: source.sourceKey,
        sourceName: source.sourceName,
        sourceGroup: source.sourceGroup,
        conversationContext
      });
  const {
    reply: rawReply,
    aiUsed,
    aiError,
    aiErrorMessage,
    aiSource,
    searchQuery,
    ragProducts,
    webSources = [],
    webSearchRequests = 0,
    conversationContext: replyConversationContext,
    handoff: replyHandoff,
    safeFallback = false
  } = replyResult;
  const effectiveConversationContext = replyConversationContext && typeof replyConversationContext === 'object'
    ? replyConversationContext
    : conversationContext;
  const generatedReply = rawReply;
  const baseHandoff = mediaRecognitionFailed
    ? { needed: true, reason: `Không nhận dạng được hình ảnh sản phẩm ${{ facebook: 'Facebook', zalo: 'Zalo' }[channel] || 'website'}` }
    : (replyHandoff?.needed
      ? replyHandoff
      : detectHandoff({ text: processingText, intent, aiError, ragProducts, aiSource }));
  let handoff = baseHandoff;
  let reply = applyCustomerBranding(
    normalizeCustomerReply(improveNoDataReply(generatedReply, handoff, vietnameseText || processingText)),
    customerBrand,
    ragProducts
  );
  reply = avoidRepeatedContactRequest(reply, freshCustomer, vietnameseText || processingText);
  const validation = validateAiReply({
    userText: processingText,
    history,
    reply,
    ragProducts,
    webSources,
    conversationContext: effectiveConversationContext,
    customerBrand,
    expectedLanguage: detectMessageLanguage(processingText, history),
    multiItemQuote: Boolean(effectiveConversationContext.customer_intent?.multi_item_quote),
    knowledge: replyResult.knowledge || null
  });
  if (!validation.ok) {
    handoff = {
      needed: true,
      reason: validation.reason || 'Validator chặn câu trả lời có dữ liệu không khớp'
    };
    reply = applyCustomerBranding(
      normalizeCustomerReply(validation.reply),
      customerBrand,
      ragProducts
    );
    reply = avoidRepeatedContactRequest(reply, freshCustomer, vietnameseText || processingText);
  }
  const judge = await judgeAiReply({
    channel,
    userText: processingText,
    history,
    reply,
    ragProducts,
    validation,
    intent,
    sourceKey: source.sourceKey,
    sourceName: source.sourceName,
    sourceGroup: source.sourceGroup,
    customerBrand,
    customer: freshCustomer,
    aiSource: validation.ok ? aiSource : 'validator_safe_fallback',
    searchQuery,
    webSources,
    conversationContext: effectiveConversationContext,
    agentEvidence: replyResult.agentEvidence || '',
    handoff
  });
  if (!judge.approve) {
    if (judge.correctedReply) {
      reply = applyCustomerBranding(
        normalizeCustomerReply(judge.correctedReply),
        customerBrand,
        ragProducts
      );
    } else {
      reply = applyCustomerBranding(
        normalizeCustomerReply(buildJudgeRejectedReply(vietnameseText || processingText)),
        customerBrand,
        ragProducts
      );
    }
    if (judge.needsHandoff || !judge.correctedReply) {
      handoff = {
        needed: true,
        reason: judge.reason || 'AI judge chặn câu trả lời có độ liên quan thấp'
      };
    }
    reply = applyCustomerBranding(
      normalizeCustomerReply(improveNoDataReply(reply, handoff, vietnameseText || processingText)),
      customerBrand,
      ragProducts
    );
  }
  reply = applyCustomerBranding(reply, customerBrand, ragProducts);
  reply = avoidRepeatedContactRequest(reply, freshCustomer, vietnameseText || processingText);
  // Model unavailable (24/12: OpenRouter 403 all morning): the fixed fallbacks guessed products
  // and pasted the VAT policy. Only say staff will reply. `understood` null plus a judge error
  // means two separate calls failed, which also covers unjudged catalog lookups.
  const staffOnlyReply = () => applyCustomerBranding(
    buildStaffOnlyReply(foreignCustomer ? 'vi' : detectMessageLanguage(vietnameseText || processingText, history)),
    customerBrand
  );
  const providerDown = Boolean(aiError || (!understood && judge?.error)) && !safeFallback && !isBareGreeting(originalText);
  if (providerDown) {
    reply = staffOnlyReply();
    if (!handoff.needed) handoff = { needed: true, reason: 'AI đang lỗi, khách chưa được trả lời nội dung' };
  }
  // Last gate: hotline/address must match the source FAQ contact section, whichever step produced the reply.
  const contactGuard = enforceVerifiedContactInfo(reply, {
    sourceKey: source.sourceKey,
    userText: vietnameseText || processingText,
    history,
    // The customer's own tax code may be quoted back; it is not a store number.
    customerPhone: [freshCustomer?.phone, freshCustomer?.tax_code].filter(Boolean).join(', '),
    lang: detectMessageLanguage(processingText, history)
  });
  if (!contactGuard.ok) {
    reply = contactGuard.reply;
    if (contactGuard.needsHandoff) handoff = { needed: true, reason: contactGuard.reason };
  }
  // Never send or record an empty reply.
  if (!String(reply || '').trim()) {
    reply = staffOnlyReply();
    if (!handoff.needed) handoff = { needed: true, reason: 'AI không có câu trả lời cho khách' };
  }
  const finalConversationContext = updateContextFromReply({
    context: effectiveConversationContext,
    ragProducts: providerDown ? [] : ragProducts,
    reply,
    sourceKey: source.sourceKey
  });
  await updateConversationContext(conversation.id, finalConversationContext);
  const vietnameseReply = reply;
  const translation = foreignCustomer
    ? await translateReply({ reply, customerText: originalText || storedText })
    : null;
  if (translation) {
    reply = translation.reply;
    if (translation.error) console.warn(`Reply not translated: ${translation.error}`);
  }
  const humanDelayMs = testMode ? 0 : estimateHumanReplyDelayMs(reply, Date.now() - startedAt);
  if (humanDelayMs > 0) await sleep(humanDelayMs);

  if (handoff.needed && !testMode) {
    const alertId = await flagHandoff({
      conversationId: conversation.id,
      customerId: customer.id,
      channel,
      reason: handoff.reason,
      message: storedText,
      sourceGroup: source.sourceGroup,
      sourceKey: source.sourceKey,
      sourceName: source.sourceName
    });
    notifyStaff(alertId, { channel, externalUserId, intent, reason: handoff.reason, text: storedText, conversationId: conversation.id, sourceGroup: source.sourceGroup, sourceKey: source.sourceKey, sourceName: source.sourceName }).catch(e => console.error('notifyStaff error:', e.message));
  }

  let deliveryStatus = sendFn ? 'pending' : 'returned_via_http';
  let deliveryError = '';
  let sendResult = null;
  if (sendFn) {
    try {
      sendResult = await sendFn(externalUserId, reply, { channel, raw, source, conversation, customer });
      deliveryStatus = sendResult?.dryRun ? 'dry_run' : 'sent';
    } catch (e) {
      deliveryStatus = 'failed';
      deliveryError = e.message || String(e);
      console.error('send message error:', deliveryError);
      const alertId = await flagHandoff({
        conversationId: conversation.id,
        customerId: customer.id,
        channel,
        reason: 'Không gửi được tin nhắn trả lời tự động',
        message: deliveryError,
        sourceGroup: source.sourceGroup,
        sourceKey: source.sourceKey,
        sourceName: source.sourceName
      });
      notifyStaff(alertId, { channel, externalUserId, intent, reason: 'Không gửi được tin nhắn trả lời tự động', text: `${storedText}\n\nLỗi gửi: ${deliveryError}`, conversationId: conversation.id, sourceGroup: source.sourceGroup, sourceKey: source.sourceKey, sourceName: source.sourceName }).catch(err => console.error('notifyStaff error:', err.message));
    }
  }

  // Handoff and delivery-failure alerts already notified staff about this message.
  if (!testMode && !handoff.needed && deliveryStatus !== 'failed') {
    announceNewMessage({ channel, externalUserId, customer: freshCustomer, text: storedText, status: deliveryStatus === 'dry_run' ? 'AI đã trả lời (chạy thử, không gửi cho khách)' : 'AI đã trả lời', reply, conversationId: conversation.id, sourceName: source.sourceName, sourceKey: source.sourceKey });
  }

  await saveMessage({
    conversationId: conversation.id,
    customerId: customer.id,
    channel,
    direction: 'out',
    senderType: 'ai',
    text: reply,
    rawJson: {
      reply_to: inbound.id,
      customerLanguage,
      vietnameseText: foreignCustomer ? vietnameseText : '',
      vietnameseReply: foreignCustomer ? vietnameseReply : '',
      translationError: translation?.error || '',
      handoff,
      validation,
      judge,
      judgeError: judge?.error || '',
      sendResult,
      aiError: !!aiError,
      humanDelayMs,
      webSources,
      webSearchRequests,
      conversationContext: finalConversationContext
    },
    intent,
    aiUsed,
    deliveryStatus,
    deliveryError,
    sourceGroup: source.sourceGroup,
    sourceKey: source.sourceKey,
    sourceName: source.sourceName
  });

  logAiResponse({
    channel,
    externalUserId,
    conversationId: conversation.id,
    testMode,
    inboundMessageId: inbound.id,
    intent,
    confidence,
    customerText: processingText,
    imageCount: mediaUrls.length,
    visionRecognized: !!vision?.recognized,
    visionConfidence: typeof vision?.confidence === 'number' ? vision.confidence : undefined,
    visionProductType: vision?.productType || '',
    visionBrand: vision?.brand || '',
    visionModel: vision?.model || '',
    visionError: vision?.error || '',
    parsedCustomerMessage,
    aiSource: aiSource || (aiUsed ? 'provider' : 'rule_or_fallback'),
    aiUsed: !!aiUsed,
    aiError: !!aiError,
    aiErrorMessage,
    searchQuery,
    webSearchRequests,
    webSources,
    ragProductCount: Array.isArray(ragProducts) ? ragProducts.length : 0,
    ragProducts: (ragProducts || []).slice(0, 5).map(p => ({
      name: p.name || p.title || '',
      sku: p.sku || '',
      price: p.price || p.gia || '',
      url: p.url || p.link || p.product_url || '',
      ...(p.selected_variant ? { variant: p.selected_variant } : {})
    })),
    sourceGroup: source.sourceGroup,
    sourceKey: source.sourceKey,
    sourceName: source.sourceName,
    conversationContext: finalConversationContext,
    humanDelayMs,
    reply,
    customerLanguage,
    vietnameseReply: foreignCustomer ? vietnameseReply : '',
    translationError: translation?.error || '',
    validatorBlocked: validation.ok ? false : true,
    validatorReason: validation.reason || '',
    judgeApproved: !!judge?.approve,
    judgeSkipped: judge?.skipped || '',
    judgeReason: judge?.reason || '',
    judgeInferredNeed: judge?.inferredCustomerNeed || '',
    judgeRiskType: judge?.riskType || '',
    judgeSeverity: judge?.severity || '',
    judgeConfidence: typeof judge?.confidence === 'number' ? judge.confidence : undefined,
    judgeNeedsHandoff: !!judge?.needsHandoff,
    judgeCorrectedReply: judge?.correctedReply || '',
    judgeCorrectedSimilarity: typeof judge?.correctedSimilarity === 'number' ? judge.correctedSimilarity : undefined,
    judgeError: judge?.error || '',
    contactGuardReason: contactGuard.ok ? '' : contactGuard.reason,
    handoffNeeded: handoff.needed,
    handoffReason: handoff.reason || '',
    deliveryStatus,
    deliveryError
  });

  if (!testMode) updateConversationSummaryInBackground(conversation.id, customer.id, freshCustomer, 'vi');

  const result = { ok: deliveryStatus !== 'failed', conversationId: conversation.id, customerId: customer.id, intent, confidence, reply, aiUsed, aiError: !!aiError, aiErrorMessage, needsHuman: handoff.needed, handoffReason: handoff.reason || '', deliveryStatus, deliveryError, humanDelayMs };
  if (!testMode) return result;
  return {
    ...result,
    debug: {
      sourceKey: source.sourceKey,
      sourceName: source.sourceName,
      aiSource: aiSource || (aiUsed ? 'provider' : 'rule_or_fallback'),
      customerLanguage,
      vietnameseText: foreignCustomer ? vietnameseText : '',
      vietnameseReply: foreignCustomer ? vietnameseReply : '',
      translationError: translation?.error || '',
      draftReply: generatedReply,
      validator: validation.ok ? null : validation.reason,
      judge: judge ? {
        approved: !!judge.approve,
        skipped: judge.skipped || '',
        riskType: judge.riskType || '',
        reason: judge.reason || '',
        correctedReply: judge.correctedReply || ''
      } : null,
      contactGuard: contactGuard.ok ? null : contactGuard.reason,
      wouldAlertStaff: handoff.needed,
      ragProducts: (ragProducts || []).slice(0, 5).map(p => p.name || p.title || ''),
      webSources,
      webSearchRequests,
      error: aiErrorMessage || ''
    }
  };
}

module.exports = {
  collectCustomerBurst,
  mergeBurstText,
  replyMergeWindowMs,
  processIncoming,
  detectHandoff,
  normalizeCustomerReply,
  estimateHumanReplyDelayMs,
  improveNoDataReply,
  avoidRepeatedContactRequest,
  trimHistoryToActiveSession,
  parseMessageTimestamp
};
