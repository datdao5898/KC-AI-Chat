const {
  buildContext,
  queryWords,
  getPriceExtremes,
  isPriceExtremeQuery,
  requestedPriceExtremes,
  extractMaxPrice,
  extractExactPrice,
  findProductsByExactPrice,
  loadProducts,
  stockStatus,
  stockStatusText,
  loadTextFile,
  inStockAlternatives,
  extractProductPageUrls,
  parsePriceNumber,
  normalize,
  matchesRequiredCategory,
  searchProducts,
  isQuantityToken
} = require('./rag');
const {
  readSourceConfig,
  resolveCustomerBrand,
  applyCustomerBranding
} = require('./sourceRegistry');
const { answerProductGuidanceFromWeb, answerProductSpecsFromWeb } = require('./webGuidance');
const { readProductPageContext } = require('./productPageReader');
const { applyAskedVariant, applyLinkedVariants, linkedVariantNote, variantPriceText } = require('./productVariant');
const { chatCompletion } = require('./llmClient');
const { extractCustomerInfo, hasPhoneNumber, isPhoneCorrection } = require('./customerInfo');
const { currentMessageLanguage } = require('./messageLanguage');
const { buildStoreContactReply, buildContactPromptBlock, isStoreContactRequest, getVerifiedContact } = require('./storeContacts');
const { buildPolicyAnswer, detectPolicyTopic, storeIntroLines, technicalSupportLines, policySectionText } = require('./policyAnswers');
const { buildOrderSupportAnswer, detectOrderSupportTopic, orderSupportHandoff, stripInternalAnalysis } = require('./orderSupport');
const { brandFaqText, logBrandFaqShadow, pickServiceFaq, faqText, aiRulesText } = require('./brandFaq');
const {
  normalizeContext,
  resolveConversationContext,
  contextSearchText,
  buildClarificationReply,
  isContextualProductFollowUp,
  isAlternativeProductRequest,
  inferRequestedCategory,
  findExplicitProduct
} = require('./conversationContext');
const { isThanksOnly, deviceOnlyName, isContextOnlyFollowUp, thanksReply, CONTEXT_ONLY_NOTE, deviceNote } = require('./shortFollowUp');
const { structuredMessageSearchText, isMultiItemQuoteRequest } = require('./customerIntentParser');
const { buildStaffStylePromptBlock } = require('./staffStyle');
const { rewriteSearchQuery, logSearchRewrite, searchRewriteMode } = require('./searchRewrite');
const { runAgent, agentMode, agentEligible, logShadow } = require('./agent');
const { asksForPerson, asksShopContact, asksWhatShopSells, logRagShadow, lookUp, ragEngine } = require('./knowledge');
const { knowledgePrompt, promisesStaff } = require('./knowledge/prompt');
const { extractClaimedPrices } = require('./replyValidator');

async function callOpenAI(prompt, timeoutMs, modelOverride) {
  const model = modelOverride || process.env.OPENAI_MODEL || 'gpt-5.4-mini';
  const maxOutputTokens = Number(process.env.OPENAI_MAX_OUTPUT_TOKENS || 700);
  const formattedPrompt = `${prompt}

Yêu cầu định dạng bắt buộc:
- Trả lời bằng văn bản thuần, không dùng markdown.
- Không dùng ký tự ** để in đậm.
- Không dùng emoji hoặc icon trang trí.`;

  // Reply uses a little creativity for natural customer-service wording.
  const configuredMaxAttempts = Number(process.env.OPENAI_MAX_ATTEMPTS || 0);
  const legacyRetries = Math.max(0, Number(process.env.OPENAI_EMPTY_RESPONSE_RETRIES || 1));
  const maxAttempts = configuredMaxAttempts > 0 ? configuredMaxAttempts : legacyRetries + 1;
  return chatCompletion({
    model,
    temperature: 0.3,
    timeoutMs,
    maxOutputTokens,
    maxAttempts,
    retryMaxOutputTokens: Math.max(maxOutputTokens * 2, 1200),
    reasoningEffort: process.env.OPENAI_REASONING_EFFORT || 'minimal',
    messages: [{ role: 'user', content: formattedPrompt }]
  });
}

function formatPrice(price) {
  const raw = String(price || '').trim();
  if (/^\$/.test(raw) || /\busd\b/i.test(raw)) {
    const n = Number(raw.replace(/[^0-9.]/g, ''));
    return Number.isFinite(n) && n > 0
      ? `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
      : raw;
  }
  const n = parsePriceNumber(raw);
  return n ? `${n.toLocaleString('vi-VN')}đ` : (price || 'liên hệ');
}

const VIETNAMESE_MARKS = /[ăâđêôơưáàảãạắằẳẵặấầẩẫậéèẻẽẹếềểễệíìỉĩịóòỏõọốồổỗộớờởỡợúùủũụứừửữựýỳỷỹỵ]/i;
const VIETNAMESE_PHRASES = [
  'ben minh', 'bao nhieu', 'san pham', 'tu van', 'con hang', 'dia chi', 'giao hang', 'the nao', 'nhu the'
];
const VIETNAMESE_WORDS = new Set([
  'anh', 'chi', 'em', 'minh', 'toi', 'khong', 'ko', 'co', 'mua', 'gia', 'bao',
  'xem', 'nao', 'gi', 'dau', 'duoc', 'nhe', 'nha', 'oi', 'vay', 'cho', 'cua', 'kiem',
  'nhanh', 'thanh', 'toan', 'giao', 'mo', 'gio', 'lam', 'sao', 'hoi', 'nay', 'voi', 'roi',
  'nhu', 'tren', 'moi', 'biet', 'thay', 'nhan'
]);
const AMBIGUOUS_VIETNAMESE_WORDS = new Set(['ban', 'k', 'con', 'hang', 'den', 'chan', 'may', 'can']);
const ENGLISH_WORDS = /\b(hello|hi|please|pls|thanks|thank|i|im|i'm|am|are|looking|look|for|need|want|buy|do|does|have|carry|sell|available|stock|price|how|much|can|you|your|is|the|this|that|what|when|where|which|who|why|time|store|open|opening|close|closed|hours|tell|about|mobile|phone|smartphone|tripod|camera|microphone|light)\b/gi;

// Word-based guess, used only when the language model is unavailable. Otherwise everything
// runs in Vietnamese and the reply is translated at the end (see messageLanguage.js).
// The language is the customer's own words; image analysis (e.g. a Chinese bank
// receipt) appended to the text must not switch the reply language.
function detectMessageLanguageFromText(text) {
  const raw = stripInternalAnalysis(text);
  if (!raw) return 'vi';

  if (/[\u3400-\u9FFF\uF900-\uFAFF]/.test(raw)) return 'zh';

  const normalized = normalize(raw);
  if (VIETNAMESE_MARKS.test(raw)) return 'vi';

  // Whole words only: as substrings "em" would match "item" and "chi" "machine".
  const tokens = normalized.split(/\s+/).filter(Boolean);
  const spaced = ` ${normalized} `;
  if (
    VIETNAMESE_PHRASES.some(phrase => spaced.includes(` ${phrase} `))
    || tokens.some(token => VIETNAMESE_WORDS.has(token))
  ) return 'vi';

  // "may" or "hang" are words in both languages, so they lose to more English words.
  const ambiguousHits = tokens.filter(token => AMBIGUOUS_VIETNAMESE_WORDS.has(token)).length;
  const englishHits = (raw.match(ENGLISH_WORDS) || []).length;
  return englishHits > ambiguousHits ? 'en' : 'vi';
}

function detectMessageLanguage(text, history = []) {
  const identified = currentMessageLanguage();
  if (identified) return identified;

  const raw = stripInternalAnalysis(text);
  const detected = detectMessageLanguageFromText(raw);
  const tokens = raw.split(/\s+/).filter(Boolean);
  const hasStrongSignal = /[\u3400-\u9FFF\uF900-\uFAFF]/.test(raw)
    || /[ăâđêôơưáàảãạắằẳẵặấầẩẫậéèẻẽẹếềểễệíìỉĩịóòỏõọốồổỗộớờởỡợúùủũụứừửữựýỳỷỹỵ]/i.test(raw)
    || /\b(hello|please|looking|price|how much|warranty|invoice)\b/i.test(raw);
  const numberedShortListItem = /^\s*\d{1,2}[\.)]\s+/.test(raw)
    && tokens.length <= 4
    && !hasStrongSignal;
  if ((tokens.length > 2 && !numberedShortListItem) || hasStrongSignal || !Array.isArray(history) || !history.length) return detected;

  const previousCustomerMessage = [...history].reverse().find(message => {
    if (message?.sender_type !== 'customer') return false;
    const prior = String(message.text || '').trim();
    return prior && prior !== raw;
  });
  return previousCustomerMessage
    ? detectMessageLanguageFromText(previousCustomerMessage.text)
    : detected;
}

function isEnglishMessage(text) {
  return detectMessageLanguage(text) === 'en';
}

function isAvailabilityQuestion(text) {
  const raw = String(text || '');
  const norm = normalize(raw);
  // Nếu câu hỏi có nhắc tới phụ kiện, tính năng, hoặc hỏi chi tiết, tuyệt đối không được coi là câu hỏi "còn hàng không" đơn giản
  if (/(kem|remote|phu kien|pin|day cap|tinh nang|chuc nang|mau|size|bao hanh)/i.test(norm)) return false;
  return /\b(?:do|does)\s+(?:you|u|kingcom|shop|store)?\s*(?:have|carry|sell)\b/i.test(raw)
    || /\b(?:available|in stock|stock status)\b/i.test(raw)
    || /(co hang|con hang|san pham nay co khong|ben em co ban|ben em con hang|shop co ban|shop con hang|dang ban|con khong)/i.test(norm);
}

function isStartingPriceQuery(text) {
  return /\b(gia tu bao nhieu|tu bao nhieu|gia khoang bao nhieu|starting price)\b/i.test(normalize(text));
}

function isShortSpecificFollowUp(text) {
  const normalized = normalize(text);
  const words = queryWords(text);
  return /\b(thi sao|thì sao|con|còn|vay|vậy)\b/i.test(`${normalized} ${String(text || '').toLowerCase()}`)
    && words.length <= 4
    && words.some(w => w.length >= 4 && !['den', 'light', 'micro', 'lens', 'hang'].includes(w));
}

const extractContactInfo = extractCustomerInfo;

function isContactInfoMessage(text) {
  const contact = extractContactInfo(text);
  return Boolean(contact.phone || contact.name);
}

function buildInvoiceInfoReply(info, lang = 'vi', brand = 'KingCom') {
  const company = info.companyName || '';
  const taxCode = info.taxCode || '';
  if (lang === 'en') {
    const subject = [company, taxCode ? `tax code ${taxCode}` : ''].filter(Boolean).join(', ');
    return `Thank you, I have received your invoice details${subject ? ` (${subject})` : ''}${info.phone ? ` and your phone number ${info.phone}` : ''}. I have forwarded them to ${brand} staff to check and confirm with you.`;
  }
  if (lang === 'zh') {
    const subject = [company, taxCode ? `税号 ${taxCode}` : ''].filter(Boolean).join('，');
    return `谢谢，我已收到您的发票信息${subject ? `（${subject}）` : ''}${info.phone ? `和电话号码 ${info.phone}` : ''}，并已转交 ${brand} 员工核对确认。`;
  }
  const subject = [company ? `của ${company}` : '', taxCode ? `(MST ${taxCode})` : ''].filter(Boolean).join(' ');
  return `Dạ em đã nhận thông tin xuất hóa đơn${subject ? ` ${subject}` : ''}${info.phone ? ` và số điện thoại ${info.phone}` : ''}. Em đã chuyển nhân viên ${brand} kiểm tra và xác nhận với anh/chị ạ.`;
}

function buildPhoneCorrectionReply(lang = 'vi') {
  if (lang === 'en') return 'I am sorry for the mix-up. I have removed that number from your contact details. If you would like staff to call you, please share your phone number.';
  if (lang === 'zh') return '很抱歉弄错了，我已从您的联系信息中删除该号码。如需工作人员致电，请提供您的电话号码。';
  return 'Dạ em xin lỗi anh/chị vì đã nhận nhầm số. Em đã bỏ số đó khỏi thông tin liên hệ. Nếu anh/chị muốn nhân viên gọi lại, anh/chị cho em xin số điện thoại nhé ạ.';
}

// RAG_ENGINE=v2: what the shop's data says about this message, plus FAQ and policies.
function knowledgeContext({ userText, history, conversationContext, sourceKey }) {
  const found = lookUp({ text: userText, history, context: conversationContext, sourceKey });
  return { context: `${found.evidence}\n\n${buildContext('', { sourceKey, topK: 0 }).context}`, products: found.products };
}

// The code decides what the customer sent and hands it to staff; the model writes the reply
// from those facts, the FAQ and the catalog, so a question in the same message is answered too.
// The fixed replies above are used only when the model cannot answer.
async function composeCustomerInfoReply({ situation, info, userText, history, lang, sourceKey, customerBrand, contactInstruction, conversationContext }) {
  const isInvoice = situation === 'invoice';
  const fallback = isInvoice ? buildInvoiceInfoReply(info, lang, customerBrand) : buildPhoneCorrectionReply(lang);
  const handoff = {
    needed: true,
    replyComplete: true,
    reason: isInvoice ? 'Khách gửi thông tin xuất hóa đơn, cần nhân viên xác nhận' : 'Khách báo số đã lưu không phải số điện thoại'
  };
  const searchQuery = isInvoice ? info.remainingText : '';
  const { context, products } = ragEngine() === 'v2'
    ? knowledgeContext({ userText, history, conversationContext, sourceKey })
    : buildContext(searchQuery, {
        sourceKey,
        topK: searchQuery ? 3 : 0,
        includeDescriptions: true,
        descriptionMaxChars: 800,
        requireIdentityMatch: true
      });
  const facts = isInvoice
    ? [
        'Khách vừa gửi thông tin xuất hóa đơn. Hệ thống đã nhận dạng, lưu vào hồ sơ và chuyển nhân viên kiểm tra:',
        info.companyName ? `- Tên công ty: ${info.companyName}` : '',
        info.taxCode ? `- Mã số thuế: ${info.taxCode}` : '',
        info.companyAddress ? `- Địa chỉ công ty: ${info.companyAddress}` : '',
        info.invoiceEmail ? `- Email nhận hóa đơn: ${info.invoiceEmail}` : '',
        info.phone ? `- Số điện thoại của khách: ${info.phone}` : '',
        'Việc cần làm: xác nhận đã nhận thông tin xuất hóa đơn, nêu tên công ty và mã số thuế để khách đối chiếu, nói đã chuyển nhân viên kiểm tra và xác nhận. Nếu tin nhắn còn nhắc sản phẩm hoặc câu hỏi khác thì trả lời luôn theo dữ liệu tham khảo. Không hứa thời điểm xuất hóa đơn nếu dữ liệu không ghi. Không xin lại thông tin khách đã gửi.'
      ]
    : [
        'Khách vừa báo số mà shop đã ghi nhận trước đó không phải số điện thoại. Hệ thống đã bỏ số đó khỏi thông tin liên hệ và báo nhân viên.',
        'Việc cần làm: xin lỗi ngắn gọn vì nhận nhầm, nói đã bỏ số đó khỏi thông tin liên hệ. Không gọi số đó là số điện thoại. Nếu cần nhân viên gọi lại thì mời khách cho số điện thoại đúng.'
      ];
  const historyText = (history || []).slice(-8).map(m => `[${m.sender_type === 'customer' ? 'Khách hàng' : customerBrand}]: ${m.text}`).join('\n');
  const languageRule = lang === 'en'
    ? 'Reply in English only.'
    : lang === 'zh' ? 'Reply in Simplified Chinese only.' : 'Trả lời bằng tiếng Việt.';
  const prompt = `Bạn là nhân viên tư vấn của ${customerBrand}. ${storeIntroPromptLine(sourceKey)} Trả lời ngắn gọn, lịch sự, tự nhiên như người thật đang chat với khách.

${buildContactPromptBlock(sourceKey)}

Thông tin liên hệ của khách: ${contactInstruction}

${facts.filter(Boolean).join('\n')}

Lịch sử gần đây:
${historyText}

Dữ liệu tham khảo:
${context}

Tin nhắn mới nhất của khách: ${userText}

Quy tắc:
- Xưng "em", gọi khách là "anh/chị", mở đầu bằng "Dạ". Không xưng là AI, bot hay trợ lý ảo.
- Chỉ nêu giá, sản phẩm, link và chính sách có trong "Dữ liệu tham khảo", không tự tạo thông tin. Thiếu dữ liệu thì nói nhân viên ${customerBrand} sẽ kiểm tra.
- Địa chỉ và hotline của cửa hàng chỉ dùng đúng phần thông tin liên hệ cửa hàng ở trên.

${buildStaffStylePromptBlock({ userText, intent: 'customer_info', lang })}
${languageRule}`;

  try {
    const rawReply = await callOpenAI(
      applyCustomerBranding(prompt, customerBrand, products),
      Number(process.env.AI_TIMEOUT_MS || 45000)
    );
    const sanitized = sanitizeProviderReply(rawReply, fallback);
    return {
      reply: hasUnapprovedProductUrl(sanitized, products) ? fallback : sanitized,
      aiUsed: 1,
      aiError: false,
      aiSource: 'provider_customer_info',
      searchQuery,
      ragProducts: products,
      handoff,
      conversationContext
    };
  } catch (e) {
    console.error('Customer info reply error:', e.message);
    return {
      reply: fallback,
      // Only repeats what the customer sent, so it may be sent while the model is down.
      safeFallback: true,
      aiUsed: 0,
      aiError: true,
      aiErrorMessage: e.message,
      aiSource: 'fallback',
      searchQuery,
      ragProducts: [],
      handoff,
      conversationContext
    };
  }
}

// The code only knows that the product match is unsure; the model reads the actual message and
// decides whether to ask which model the customer means or to answer a question that is not
// about a product at all (opening hours, address, policy...). The fixed text is used only when
// the model cannot answer.
async function composeClarificationReply({ userText, history, lang, sourceKey, customerBrand, contactInstruction, options = [], categories = [], fallback, fallbackSource, searchQuery, conversationContext }) {
  const candidates = (options || []).map(item => ({
    name: productDisplayName({
      name: item.name || item.title || item.current_product_name || '',
      sku: item.sku || item.current_product_sku || ''
    }, ''),
    url: item.url || item.link || item.product_url || item.current_product_url || ''
  })).filter(item => item.name).slice(0, 3);
  const candidateLines = candidates.map(item => `- ${item.name}${item.url ? ` (${item.url})` : ''}`);
  const categoryLines = (categories || []).map(categoryLabel).filter(Boolean).map(label => `- ${label}`);
  const { context } = buildContext('', { sourceKey, topK: 0 });
  const historyText = (history || []).slice(-8).map(m => `[${m.sender_type === 'customer' ? 'Khách hàng' : customerBrand}]: ${m.text}`).join('\n');
  const languageRule = lang === 'en'
    ? 'Reply in English only.'
    : lang === 'zh' ? 'Reply in Simplified Chinese only.' : 'Trả lời bằng tiếng Việt.';
  const prompt = `Bạn là nhân viên tư vấn của ${customerBrand}. ${storeIntroPromptLine(sourceKey)} Trả lời ngắn gọn, lịch sự, tự nhiên như người thật đang chat với khách.

${buildContactPromptBlock(sourceKey)}

Thông tin liên hệ của khách: ${contactInstruction}

Hệ thống tìm sản phẩm chưa chắc khách đang nói tới sản phẩm nào.
${candidateLines.length ? `Các mẫu gần khớp nhất:\n${candidateLines.join('\n')}` : ''}
${categoryLines.length ? `Các nhóm sản phẩm có thể liên quan:\n${categoryLines.join('\n')}` : ''}

Lịch sử gần đây:
${historyText}

Dữ liệu tham khảo (FAQ, chính sách):
${context}

Tin nhắn mới nhất của khách: ${userText}

Việc cần làm:
- Đọc kỹ tin nhắn mới nhất. Nếu khách không hỏi về sản phẩm (ví dụ giờ làm việc, địa chỉ, giao hàng, bảo hành, chính sách) thì trả lời đúng câu đó theo dữ liệu tham khảo và không nhắc tới các mẫu ở trên.
- Nếu khách hỏi về sản phẩm mà chưa rõ mẫu nào, hỏi lại ngắn gọn khách đang hỏi mẫu nào, có thể nêu các mẫu gần khớp ở trên. Chưa nêu giá hay thông số khi chưa rõ mẫu.
- Không tự tạo sản phẩm, giá, link hay chính sách ngoài dữ liệu ở trên.
- Xưng "em", gọi khách là "anh/chị", mở đầu bằng "Dạ". Không xưng là AI, bot hay trợ lý ảo.

${buildStaffStylePromptBlock({ userText, intent: 'product_search', lang })}
${languageRule}`;

  const base = {
    searchQuery,
    ragProducts: [],
    conversationContext
  };
  try {
    const rawReply = await callOpenAI(
      applyCustomerBranding(prompt, customerBrand, []),
      Number(process.env.AI_TIMEOUT_MS || 45000)
    );
    const sanitized = sanitizeProviderReply(rawReply, '');
    if (!sanitized || hasUnapprovedProductUrl(sanitized, candidates)) {
      return { ...base, reply: fallback, aiUsed: 1, aiError: false, aiSource: fallbackSource };
    }
    return { ...base, reply: sanitized, aiUsed: 1, aiError: false, aiSource: 'provider_clarification' };
  } catch (e) {
    console.error('Clarification reply error:', e.message);
    return { ...base, reply: fallback, aiUsed: 0, aiError: true, aiErrorMessage: e.message, aiSource: fallbackSource };
  }
}

// Short follow-up that names no new product (see shortFollowUp.js): answered from the
// conversation and, at most, the product being discussed; never a fresh product list.
async function composeContextFollowUpReply({ channel, userText, history, customer, intent, sourceKey, customerBrand, messageLanguage, contactInstruction, products = [], note, conversationContext }) {
  const { context: knowledge } = buildContext('', { sourceKey, topK: 0 });
  const productBlock = products.length
    ? products.map((product, index) => productLine(product, index + 1)).join('\n\n')
    : '(khong co san pham dang ban)';
  const historyText = (history || []).slice(-10).map(m => `[${m.sender_type === 'customer' ? 'Khách hàng' : customerBrand}]: ${m.text}`).join('\n');
  const languageRule = messageLanguage === 'en'
    ? 'Reply in English only.'
    : messageLanguage === 'zh' ? 'Reply in Simplified Chinese only.' : 'Trả lời bằng tiếng Việt.';
  const prompt = `Bạn là nhân viên tư vấn của ${customerBrand}. ${storeIntroPromptLine(sourceKey)} Trả lời ngắn gọn (1-3 câu), lịch sự, tự nhiên như người thật đang chat với khách.

${buildContactPromptBlock(sourceKey)}

Thông tin liên hệ của khách: ${contactInstruction}
Thông tin khách đã học: ${customer?.profile_summary || ''}

Lịch sử gần đây:
${historyText}

Sản phẩm đang bàn trong hội thoại:
${productBlock}

Dữ liệu tham khảo (FAQ, chính sách):
${knowledge}

Tin nhắn mới nhất của khách: ${userText}

${note}

Việc cần làm:
- Trả lời đúng ý tin nhắn mới nhất theo lịch sử: khách xác nhận/đồng ý thì ghi nhận ngắn gọn và nói bước tiếp theo; khách gửi địa chỉ, mã đơn, số lượng thì ghi nhận; khách báo nhầm, lỗi hoặc phàn nàn thì xin lỗi ngắn, ghi nhận và nói nhân viên sẽ kiểm tra.
- Nếu nhân viên đang xử lý (lịch sử có câu chuyển nhân viên, hẹn báo giá, hẹn kiểm tra), nói nhân viên sẽ phản hồi sớm, không tự trả lời thay phần nhân viên đã hẹn.
- Giá, tồn kho, thông số chỉ lấy từ "Sản phẩm đang bàn"; không có thì không nêu.
- Không tự tạo sản phẩm, giá, link hay chính sách ngoài dữ liệu ở trên. Không hỏi lại thông tin khách đã gửi trong lịch sử.
- Xưng "em", gọi khách là "anh/chị", mở đầu bằng "Dạ". Không xưng là AI, bot hay trợ lý ảo.

${buildStaffStylePromptBlock({ userText, intent, channel, lang: messageLanguage })}
${languageRule}`;

  const base = { searchQuery: '', ragProducts: products.slice(0, 1), conversationContext };
  const fallback = buildContextFollowUpFallback(history, customerBrand);
  try {
    const rawReply = await callOpenAI(
      applyCustomerBranding(prompt, customerBrand, products),
      Number(process.env.AI_TIMEOUT_MS || 45000)
    );
    const sanitized = sanitizeProviderReply(rawReply, '');
    if (!sanitized || hasUnapprovedProductUrl(sanitized, products)) {
      return { ...base, reply: fallback, aiUsed: 1, aiError: false, aiSource: 'rule_context_followup' };
    }
    return { ...base, reply: sanitized, aiUsed: 1, aiError: false, aiSource: 'provider_context_followup' };
  } catch (e) {
    console.error('Context follow-up reply error:', e.message);
    return { ...base, reply: fallback, aiUsed: 0, aiError: true, aiErrorMessage: e.message, aiSource: 'rule_context_followup' };
  }
}

function buildContextFollowUpFallback(history = [], customerBrand = 'KingCom') {
  const lastOut = [...(history || [])].reverse().find(m => m.sender_type !== 'customer');
  const brand = String(customerBrand || '').trim() || 'KingCom';
  return lastOut && /nhân viên/i.test(String(lastOut.text || ''))
    ? `Dạ vâng ạ, em đã ghi nhận. Nhân viên ${brand} sẽ phản hồi anh/chị sớm nhất ạ.`
    : `Dạ vâng ạ, em đã ghi nhận. Anh/chị cần hỗ trợ thêm gì cứ nhắn ${brand} nhé.`;
}

// Product lists and "not in catalog" replies used to be fixed templates. The code still finds
// the products; the model only picks and presents them (or says the item was not found), so
// the reply follows the customer's actual need. Any invented link falls back to the template.
// AI_COMPOSE_RULE_REPLIES=false restores the templates.
function composeRuleRepliesEnabled() {
  return process.env.AI_COMPOSE_RULE_REPLIES !== 'false';
}

function productEvidenceLine(product = {}, index = 1) {
  const name = product.name || product.title || product.sku || `Sản phẩm ${index}`;
  const price = formatPrice(product._price || product.price || product.compare_at_price || product.gia || '');
  const url = product.url || product.link || product.product_url || '';
  const brand = product.vendor || product.brand || '';
  const about = String(product.ai_summary || product.description || '').replace(/\s+/g, ' ').trim().slice(0, 220);
  return [
    `${index}. ${name}`,
    brand ? `Hãng: ${brand}` : '',
    `Giá: ${price}`,
    `Tình trạng hàng: ${stockStatusText(product)}`,
    url ? `Link: ${url}` : '',
    about ? `Mô tả: ${about}` : ''
  ].filter(Boolean).join(' | ');
}

async function composeProductListReply({
  kind = 'list',
  userText,
  history,
  products = [],
  lang = 'vi',
  sourceKey,
  customerBrand,
  contactInstruction = '',
  category = '',
  excludedBrand = '',
  intent = '',
  channel = '',
  base = {},
  fallback,
  fallbackSource
}) {
  const shown = (products || []).slice(0, 6);
  // The template lists the first 3; "already recommended" must only hold what the reply showed.
  const fallbackResult = { ...base, ragProducts: shown.slice(0, 3), reply: fallback, aiUsed: 0, aiError: false, aiSource: fallbackSource };
  if (!composeRuleRepliesEnabled()) return fallbackResult;
  const historyText = (history || []).slice(-8).map(m => `[${m.sender_type === 'customer' ? 'Khách hàng' : customerBrand}]: ${m.text}`).join('\n');
  const languageRule = lang === 'en'
    ? 'Reply in English only.'
    : lang === 'zh' ? 'Reply in Simplified Chinese only.' : 'Trả lời bằng tiếng Việt.';
  const task = kind === 'no_match'
    ? [
        'Hệ thống đã tìm trong catalog hiện tại nhưng KHÔNG thấy sản phẩm/model khách hỏi.',
        'Việc cần làm: trả lời 1-2 câu ngắn. Nói thật là hiện chưa thấy sản phẩm đó (gọi đúng tên khách nhắc) trong danh mục của shop. Không gợi ý sản phẩm khác, không nêu giá, không gửi link.',
        `Mời khách gửi link, hình hoặc model chính xác để kiểm tra, và nói nhân viên ${customerBrand} sẽ kiểm tra lại giúp. Chỉ nhắc chuyện nhân viên một lần.`
      ].join('\n')
    : [
        category ? `Khách đang tìm nhóm sản phẩm: ${categoryLabel(category)}.` : '',
        excludedBrand ? `Khách KHÔNG muốn hãng ${excludedBrand}; tuyệt đối không giới thiệu sản phẩm của hãng này.` : '',
        kind === 'alternative' ? 'Khách muốn xem lựa chọn khác với mẫu đã nhắc trước đó.' : '',
        'Việc cần làm: từ danh sách sản phẩm bên dưới, chọn 2-3 mẫu khớp nhất với nhu cầu khách (loại sản phẩm, thiết bị đang dùng, mục đích, ngân sách nếu có).',
        'Bỏ mẫu không đúng loại khách hỏi (ví dụ đầu bi, tay cầm, phụ kiện khi khách hỏi chân máy) và mẫu trùng nhau. Nếu không mẫu nào thật sự phù hợp thì nói ngắn gọn và hỏi thêm nhu cầu.',
        'Mỗi mẫu một dòng: tên ngắn gọn, giá, tình trạng hàng, link; có thể thêm nửa câu vì sao hợp với khách nếu mô tả có nói.',
        'Sau danh sách, hỏi một câu ngắn để tư vấn sát hơn.'
      ].filter(Boolean).join('\n');

  const prompt = `Bạn là nhân viên tư vấn của ${customerBrand}. ${storeIntroPromptLine(sourceKey)} Trả lời ngắn gọn, tự nhiên như người thật đang chat với khách.

${buildContactPromptBlock(sourceKey)}

Thông tin liên hệ của khách: ${contactInstruction}

Lịch sử gần đây:
${historyText}

Tin nhắn mới nhất của khách: ${userText}

${task}

${shown.length ? `Sản phẩm tìm được trong catalog (nguồn duy nhất được dùng):\n${shown.map((p, i) => productEvidenceLine(p, i + 1)).join('\n')}` : ''}

Quy tắc:
- Chỉ nêu sản phẩm có trong danh sách trên; tên, giá, link chép đúng. Không tự thêm sản phẩm, giá, khuyến mãi, thông số hay chính sách.
- Tình trạng hàng chỉ nói "còn hàng"/"hết hàng" (theo chi nhánh nếu dữ liệu có), không nói số lượng; "chưa rõ" thì không khẳng định còn hàng.
- Xưng "em", gọi khách là "anh/chị", mở đầu bằng "Dạ". Không xưng là AI, bot hay trợ lý ảo.
${buildStaffStylePromptBlock({ userText, intent, channel, lang })}
${languageRule}`;

  try {
    const rawReply = await callOpenAI(applyCustomerBranding(prompt, customerBrand, shown), Number(process.env.AI_TIMEOUT_MS || 45000));
    const sanitized = sanitizeProviderReply(rawReply, '');
    const badUrl = kind === 'no_match' ? /https?:\/\//i.test(sanitized) : hasUnapprovedProductUrl(sanitized, shown);
    if (!sanitized || badUrl) return { ...fallbackResult, aiUsed: 1 };
    const replyNorm = normalize(sanitized);
    const mentioned = shown.filter(p => {
      const url = String(p.url || p.link || p.product_url || '').replace(/\/+$/, '');
      return (url && sanitized.includes(url)) || (p.sku && replyNorm.includes(normalize(p.sku)));
    });
    return {
      ...base,
      ragProducts: mentioned.length ? mentioned : shown.slice(0, 3),
      reply: sanitized,
      aiUsed: 1,
      aiError: false,
      aiSource: kind === 'no_match' ? 'provider_no_catalog_match' : 'provider_product_list'
    };
  } catch (e) {
    console.error('Product list reply error:', e.message);
    return { ...fallbackResult, aiError: true, aiErrorMessage: e.message };
  }
}

// The code picks the policy section (VAT, warranty, shipping...) from policies.md; the model
// answers the customer's actual question using only that section's lines, so "giá đã gồm VAT
// chưa" gets a direct answer instead of the whole section. The verbatim quote is the fallback.
async function composePolicyReply({ userText, history, lang, sourceKey, customerBrand, policy }) {
  const fallback = { reply: policy.reply, aiUsed: 0, aiError: false, aiSource: 'rule_policy', ragProducts: [], handoff: policy.handoff };
  // Installment keeps its approved sentence verbatim ("đang tích hợp" must not become "đã có").
  if (policy.handoff?.needed || policy.topic === 'installment') return fallback;
  const historyText = (history || []).slice(-6).map(m => `[${m.sender_type === 'customer' ? 'Khách hàng' : customerBrand}]: ${m.text}`).join('\n');
  const languageRule = lang === 'en'
    ? 'Reply in English only.'
    : lang === 'zh' ? 'Reply in Simplified Chinese only.' : 'Trả lời bằng tiếng Việt.';
  const prompt = `Bạn là nhân viên tư vấn của ${customerBrand}. Trả lời ngắn gọn, lịch sự, tự nhiên như người thật đang chat với khách.

Chính sách liên quan của ${customerBrand} (nguồn duy nhất được dùng):
${policy.reply.replace(/^[^\n]*\n/, '')}

Lịch sử gần đây:
${historyText}

Tin nhắn mới nhất của khách: ${userText}

Quy tắc:
- Câu đầu tiên trả lời thẳng điều khách hỏi. Chỉ nêu những ý trong chính sách ở trên liên quan tới câu hỏi; khách hỏi chung về chính sách thì mới nêu đủ các ý.
- Giữ đúng nội dung và con số của chính sách, không thêm, không suy diễn, không hứa điều chính sách không ghi. Chính sách không có câu trả lời thì nói nhân viên ${customerBrand} sẽ kiểm tra.
- Ý trả lời có kèm điều kiện (sau khi kiểm tra xác nhận, còn đủ hộp/phụ kiện, trong bao nhiêu ngày) hoặc giấy tờ khách cần gửi (mã đơn, model, ảnh/video) thì nêu luôn điều kiện và giấy tờ đó, không hứa suông.
${policy.topic === 'service_faq' ? '- Trả lời theo câu trả lời mẫu, nêu đủ các ý chính của nó (cách làm, thông tin khách cần gửi, điều kiện); không thay bằng một câu cam kết chung.\n' : ''}- Không gửi link, không nêu sản phẩm.
- Xưng "em", gọi khách là "anh/chị", mở đầu bằng "Dạ". Không xưng là AI, bot hay trợ lý ảo.
${aiRulesText(sourceKey)}

${languageRule}`;

  try {
    const rawReply = await callOpenAI(applyCustomerBranding(prompt, customerBrand, []), Number(process.env.AI_TIMEOUT_MS || 45000));
    const sanitized = sanitizeProviderReply(rawReply, '');
    if (!sanitized || /https?:\/\//i.test(sanitized)) return fallback;
    return { ...fallback, reply: sanitized, aiUsed: 1, aiSource: 'provider_policy' };
  } catch (e) {
    console.error('Policy reply error:', e.message);
    return { ...fallback, aiError: true, aiErrorMessage: e.message };
  }
}

function buildContactInfoReply(userText, lang = 'vi') {
  if (!isContactInfoMessage(userText)) return null;
  const { phone, name } = extractContactInfo(userText);
  const displayName = name || '';

  if (lang === 'en') {
    if (phone) return `Thank you, I have received your phone number ${phone}${displayName ? ` and contact name ${displayName}` : ''}. I will forward it to KingCom staff for follow-up.`;
    return `Thank you, I have noted your contact information${displayName ? ` as ${displayName}` : ''}.`;
  }

  if (lang === 'zh') {
    if (phone) return `谢谢，我已收到您的电话号码 ${phone}${displayName ? ` 和联系人 ${displayName}` : ''}，并会转交给 KingCom 员工跟进。`;
    return `谢谢，我已记录您的联系信息${displayName ? `：${displayName}` : ''}。`;
  }

  if (phone) {
    return `Dạ em đã nhận được số điện thoại ${phone}${displayName ? ` và thông tin liên hệ ${displayName}` : ''}. Em sẽ chuyển thông tin cho nhân viên KingCom liên hệ tư vấn sớm ạ.`;
  }
  return `Dạ em đã ghi nhận thông tin của anh/chị${displayName ? ` là ${displayName}` : ''}. KingCom sẽ dùng thông tin này để hỗ trợ anh/chị tốt hơn ạ.`;
}

function productDisplayName(product, fallback = 'product') {
  const name = product?.name || product?.title || product?.sku || fallback;
  return String(name).replace(/\s*-\s*default title\s*$/i, '').trim() || fallback;
}

function isConversationStopRequest(text = '') {
  const normalized = normalize(text);
  return /\b(khong can ho tro|ko can ho tro|khong can nua|ko can nua|khong nhan nua|ko nhan nua|dung nhan|dung gui|thoi khong can|thoi ko can|khong lam phien|ko lam phien|stop|no need|no more|do not message)\b/i.test(normalized);
}

function buildConversationStopReply(lang = 'vi', customerBrand = 'KingCom') {
  if (lang === 'en') return `Understood. I will stop here. If you need support later, please message ${customerBrand} anytime.`;
  if (lang === 'zh') return `好的，我先不打扰您了。之后如需协助，可以随时联系 ${customerBrand}。`;
  return `Dạ vâng ạ. Em sẽ dừng tại đây. Khi nào cần hỗ trợ thêm, anh/chị cứ nhắn ${customerBrand} nhé.`;
}

function isStaffContactFollowUp(text = '') {
  const normalized = normalize(text);
  return /\b(sao (?:khong|ko|chua) ai lien he|chua ai lien he|khong ai lien he|ko ai lien he|chua thay ai goi|khong thay ai goi|ko thay ai goi|chua duoc goi lai|chua duoc lien he|da de so dien thoai|da de sdt)\b/i.test(normalized);
}

function buildStaffContactFollowUpReply(lang = 'vi', customerBrand = 'KingCom', hasSavedPhone = false, isWebsiteChat = false) {
  const brand = String(customerBrand || 'KingCom').trim() || 'KingCom';
  if (lang === 'en') {
    return `I am sorry that ${brand} staff have not contacted you yet. I have escalated the follow-up${hasSavedPhone ? ' using the contact information you already provided' : ''}.${isWebsiteChat ? ' You can also continue messaging here, and staff will reply in this chat when available.' : ''}`;
  }
  if (lang === 'zh') {
    return `\u5f88\u62b1\u6b49 ${brand} \u7684\u5de5\u4f5c\u4eba\u5458\u5c1a\u672a\u8054\u7cfb\u60a8\u3002\u6211\u5df2\u518d\u6b21\u4f18\u5148\u8f6c\u4ea4\u8ddf\u8fdb${hasSavedPhone ? '\uff0c\u5e76\u4f1a\u4f7f\u7528\u60a8\u4e4b\u524d\u63d0\u4f9b\u7684\u8054\u7cfb\u65b9\u5f0f' : ''}\u3002${isWebsiteChat ? '\u60a8\u4e5f\u53ef\u4ee5\u7ee7\u7eed\u5728\u6b64\u7559\u8a00\uff0c\u5de5\u4f5c\u4eba\u5458\u5728\u7ebf\u540e\u4f1a\u5728\u8fd9\u91cc\u56de\u590d\u3002' : ''}`;
  }
  return `D\u1ea1 em xin l\u1ed7i v\u00ec nh\u00e2n vi\u00ean ${brand} ch\u01b0a li\u00ean h\u1ec7 l\u1ea1i anh/ch\u1ecb. Em \u0111\u00e3 nh\u1eafc l\u1ea1i y\u00eau c\u1ea7u n\u00e0y \u0111\u1ec3 b\u1ed9 ph\u1eadn ph\u1ee5 tr\u00e1ch \u01b0u ti\u00ean ki\u1ec3m tra${hasSavedPhone ? ' v\u00e0 s\u1ebd d\u00f9ng th\u00f4ng tin li\u00ean h\u1ec7 anh/ch\u1ecb \u0111\u00e3 cung c\u1ea5p' : ''}.${isWebsiteChat ? ' Anh/ch\u1ecb c\u0169ng c\u00f3 th\u1ec3 ti\u1ebfp t\u1ee5c nh\u1eafn t\u1ea1i \u0111\u00e2y, nh\u00e2n vi\u00ean s\u1ebd ph\u1ea3n h\u1ed3i trong khung chat khi c\u00f3 m\u1eb7t.' : ''}`;
}

function isTechnicalSupportIssue(text = '') {
  const normalized = normalize(text);
  const deviceSignal = /\b(sac|pin|battery|charge|charging)\b/i.test(normalized);
  const symptomSignal = /\b(sac cham|sac lau|khong vao pin|khong len pin|khong day pin|pin khong day|pin tut nhanh|hao pin|sac bi nong|sac ngat|khong nhan sac|charging slowly|not charging)\b/i.test(normalized)
    || /\b\d+\s*(?:phut|tieng|gio|minutes?|hours?)\b.*\b\d{1,3}\b/i.test(normalized);
  return deviceSignal && symptomSignal;
}

async function buildTechnicalSupportReply({
  userText = '',
  history = [],
  sourceKey = '',
  sourceConfig = {},
  lang = 'vi',
  customerBrand = 'KingCom',
  conversationContext = {}
} = {}) {
  if (!isTechnicalSupportIssue(userText)) return null;
  const productQuery = conversationContext.current_product_sku || conversationContext.current_product_name || '';
  const product = productQuery
    ? searchProducts(productQuery, 1, { sourceKey, requireIdentityMatch: true })[0] || null
    : null;

  if (product) {
    const webGuidance = await answerProductGuidanceFromWeb({
      userText,
      history,
      products: [product],
      sourceConfig,
      customerBrand,
      language: lang
    });
    if (webGuidance.ok) {
      return {
        reply: webGuidance.reply,
        aiUsed: 1,
        aiSource: 'provider_web_technical_support',
        products: [product],
        webSources: webGuidance.webSources,
        webSearchRequests: webGuidance.webSearchRequests,
        handoff: { needed: false }
      };
    }
    if (webGuidance.error) console.warn('Technical support web search skipped after error:', webGuidance.error);
  }

  const faqLines = lang === 'vi' ? technicalSupportLines(sourceKey) : [];
  const reply = faqLines.length
    ? `Dạ, anh/chị tham khảo giúp em các bước kiểm tra cơ bản:\n${faqLines.map(line => `- ${line}`).join('\n')}\nEm cũng đã chuyển nhân viên ${customerBrand} hỗ trợ thêm ạ.`
    : lang === 'en'
      ? `I have forwarded this technical issue to ${customerBrand} staff. Please share the exact product model and a short video of the issue so they can check it accurately.`
      : lang === 'zh'
        ? `我已将此技术问题转交 ${customerBrand} 工作人员。请提供具体产品型号和问题视频，方便准确检查。`
        : `Dạ em đã chuyển vấn đề kỹ thuật này cho nhân viên ${customerBrand}. Anh/chị gửi giúp em model sản phẩm và video tình trạng lỗi để nhân viên kiểm tra chính xác ạ.`;
  return {
    reply,
    aiUsed: 0,
    aiSource: 'rule_technical_support',
    products: product ? [product] : [],
    webSources: [],
    webSearchRequests: 0,
    handoff: { needed: true, reason: 'Khách cần hỗ trợ kỹ thuật' }
  };
}

const REPLACEMENT_PART_RULES = [
  { key: 'receiver', label: 'receiver/RX r\u1eddi', pattern: /\b(receiver|rx|bo nhan|dau thu)\b/i },
  { key: 'transmitter', label: 'transmitter/TX r\u1eddi', pattern: /\b(transmitter|tx|bo phat|dau phat)\b/i },
  { key: 'cable', label: 'd\u00e2y c\u00e1p thay th\u1ebf', pattern: /\b(cap|cable|day cap)\b/i },
  { key: 'battery', label: 'pin thay th\u1ebf', pattern: /\b(pin|battery)\b/i }
];

function replacementPartRequest(text = '') {
  const normalized = normalize(text);
  const replacementSignal = /\b(roi|rieng|thay the|mua them|mua bo sung|bi mat|lam mat|bi hong|hong|replacement|spare|separate)\b/i.test(normalized);
  if (!replacementSignal) return null;
  return REPLACEMENT_PART_RULES.find(rule => rule.pattern.test(normalized)) || null;
}

const REPLACEMENT_QUERY_STOPWORDS = new Set([
  'anh', 'chi', 'em', 'minh', 'toi', 'shop', 'ben', 'co', 'khong', 'can', 'muon',
  'mua', 'tim', 'cho', 'hoi', 'roi', 'rieng', 'thay', 'the', 'them', 'bo', 'sung',
  'bi', 'mat', 'hong', 'replacement', 'spare', 'separate', 'receiver', 'rx',
  'transmitter', 'tx', 'cap', 'cable', 'day', 'pin', 'battery', 'dau', 'thu', 'phat'
]);

function replacementModelTokens(text = '') {
  return queryWords(text)
    .filter(token => token.length >= 3)
    .filter(token => !REPLACEMENT_QUERY_STOPWORDS.has(token));
}

function buildReplacementPartReply(userText = '', sourceKey = '', lang = 'vi', customerBrand = 'KingCom') {
  const part = replacementPartRequest(userText);
  if (!part) return null;
  const modelTokens = replacementModelTokens(userText);
  const candidates = loadProducts({ sourceKey }).filter(product => {
    const title = normalize(`${product.name || product.title || ''} ${product.category || ''}`);
    if (!part.pattern.test(title)) return false;
    if (!modelTokens.length) return true;
    const tokenMatches = modelTokens.filter(token => title.includes(token)).length;
    return tokenMatches >= Math.min(2, modelTokens.length);
  });

  if (candidates.length) {
    const product = candidates[0];
    const name = productDisplayName(product);
    const price = formatPrice(product._price || product.price || product.compare_at_price || product.gia || '');
    const url = product.url || product.link || product.product_url || '';
    const reply = lang === 'en'
      ? `I found this separately listed replacement part in ${customerBrand}'s catalog:\n\n${name}\nPrice: ${price}${url ? `\nLink: ${url}` : ''}`
      : lang === 'zh'
        ? `\u6211\u5728 ${customerBrand} \u76ee\u5f55\u4e2d\u627e\u5230\u4ee5\u4e0b\u5355\u72ec\u5217\u51fa\u7684\u66ff\u6362\u914d\u4ef6\uff1a\n\n${name}\n\u4ef7\u683c: ${price}${url ? `\n\u94fe\u63a5: ${url}` : ''}`
        : `D\u1ea1 em t\u00ecm th\u1ea5y linh ki\u1ec7n thay th\u1ebf \u0111\u01b0\u1ee3c ni\u00eam y\u1ebft ri\u00eang trong catalog ${customerBrand}:\n\n${name}\nGi\u00e1: ${price}${url ? `\nLink: ${url}` : ''}`;
    return { reply, products: [product], handoff: { needed: false } };
  }

  const modelLabel = modelTokens.join(' ').trim();
  const reply = lang === 'en'
    ? `I have not found an exact separately listed ${part.label}${modelLabel ? ` for ${modelLabel}` : ''} in ${customerBrand}'s current catalog. This does not mean the manufacturer has no replacement part or that it is out of stock; staff need to verify the exact part code and compatibility. I have forwarded the request for checking.`
    : lang === 'zh'
      ? `\u6211\u6682\u65f6\u672a\u5728 ${customerBrand} \u5f53\u524d\u76ee\u5f55\u4e2d\u627e\u5230${modelLabel ? `\u9002\u7528\u4e8e ${modelLabel} \u7684` : ''}\u72ec\u7acb ${part.label} \u5546\u54c1\u3002\u8fd9\u4e0d\u4ee3\u8868\u5382\u5bb6\u6ca1\u6709\u8be5\u914d\u4ef6\u6216\u5df2\u7ecf\u7f3a\u8d27\uff1b\u9700\u8981\u5de5\u4f5c\u4eba\u5458\u6838\u5bf9\u51c6\u786e\u914d\u4ef6\u7f16\u53f7\u548c\u517c\u5bb9\u6027\u3002\u6211\u5df2\u8f6c\u4ea4\u8fdb\u4e00\u6b65\u786e\u8ba4\u3002`
      : `D\u1ea1 em ch\u01b0a t\u00ecm th\u1ea5y \u0111\u00fang ${part.label}${modelLabel ? ` cho ${modelLabel}` : ''} \u0111\u01b0\u1ee3c ni\u00eam y\u1ebft ri\u00eang trong catalog hi\u1ec7n t\u1ea1i c\u1ee7a ${customerBrand}. \u0110i\u1ec1u n\u00e0y kh\u00f4ng c\u00f3 ngh\u0129a l\u00e0 h\u00e3ng kh\u00f4ng c\u00f3 linh ki\u1ec7n ho\u1eb7c s\u1ea3n ph\u1ea9m \u0111ang h\u1ebft h\u00e0ng; nh\u00e2n vi\u00ean c\u1ea7n ki\u1ec3m tra \u0111\u00fang m\u00e3 linh ki\u1ec7n v\u00e0 kh\u1ea3 n\u0103ng t\u01b0\u01a1ng th\u00edch. Em \u0111\u00e3 chuy\u1ec3n y\u00eau c\u1ea7u \u0111\u1ec3 ki\u1ec3m tra \u1ea1.`;
  return {
    reply,
    products: [],
    handoff: { needed: true, reason: `C\u1ea7n x\u00e1c minh linh ki\u1ec7n thay th\u1ebf ${part.label} theo \u0111\u00fang model` }
  };
}

function buildAvailabilityReply(userText, products) {
  if (!isAvailabilityQuestion(userText) || !products?.length) return null;

  const product = products[0];
  const name = productDisplayName(product);
  const rawPrice = product._price || product.price || product.compare_at_price || product.gia || '';
  const url = product.url || product.link || product.product_url || '';
  const lang = detectMessageLanguage(userText);
  const chinese = lang === 'zh';
  const english = lang === 'en';
  const price = formatPrice(rawPrice);
  const userNorm = normalize(userText);
  const nameNorm = normalize(name);
  const exactEnough = nameNorm && (userNorm.includes(nameNorm) || queryWords(userText).filter(w => nameNorm.includes(w)).length >= 2);
  const intro = exactEnough
    ? (english ? `Yes, ${name} is listed in our catalog.` : `Dạ ${name} đang có trong danh mục sản phẩm của KingCom.`)
    : (english ? `Did you mean ${name}? This product is listed in our catalog.` : `Dạ có phải anh/chị đang hỏi ${name} không ạ? Sản phẩm này đang có trong danh mục của KingCom.`);

  if (chinese) {
    const cnIntro = exactEnough
      ? `${name} 已在 KingCom 产品目录中。`
      : `您是想咨询 ${name} 吗？该产品已在 KingCom 产品目录中。`;
    return [
      cnIntro,
      '',
      name,
      `价格: ${price}`,
      `库存: ${quoteAvailabilityText(product, 'zh')}`,
      url ? `链接: ${url}` : '',
      '',
      '我可以请 KingCom 员工为您确认当前库存。请留下电话号码，或告诉我您想确认哪一个型号。'
    ].filter(Boolean).join('\n');
  }

  if (english) {
    return [
      intro,
      '',
      name,
      `Price: ${price}`,
      `Stock: ${quoteAvailabilityText(product, 'en')}`,
      url ? `Link: ${url}` : '',
      '',
      'I can help check current stock before you order. May I have your phone number, or would you like our staff to confirm availability?'
    ].filter(Boolean).join('\n');
  }

  if (exactEnough && stockStatus(product).status === 'out_of_stock') {
    return [
      `Dạ ${name} hiện đang hết hàng ạ.`,
      '',
      askedVariantLine(product),
      `Giá: ${price}`,
      url ? `Link: ${url}` : '',
      alternativeVariantSentence(product),
      '',
      'Anh/chị cho em xin số điện thoại, nhân viên sẽ kiểm tra thời gian về hàng và báo lại cho mình ạ.'
    ].filter(Boolean).join('\n');
  }

  return [
    intro,
    '',
    name,
    askedVariantLine(product),
    `Giá: ${price}`,
    `Tình trạng: ${quoteAvailabilityText(product)}`,
    url ? `Link: ${url}` : '',
    '',
    'Em có thể chuyển nhân viên kiểm tra tồn kho hiện tại trước khi mình đặt hàng. Anh/chị cho em xin số điện thoại để hỗ trợ nhanh hơn ạ.'
  ].filter(Boolean).join('\n');
}

// Which models of a page that sells several the price and stock below are for.
function askedVariantLine(product = {}) {
  const asked = String(product.asked_variants || '');
  return asked && asked.length <= 120 && !productDisplayName(product).includes(asked) ? `Mẫu: ${asked}` : '';
}

// "MEET FLIP (Black) giá 2.490.000đ đang còn hàng", when the model asked about is sold out.
function alternativeVariantSentence(product = {}) {
  if (stockStatus(product).status !== 'out_of_stock') return '';
  const options = inStockAlternatives(product);
  if (!options.length) return '';
  return `Cùng trang này có ${options.map(variant => `${String(variant.title).trim()} giá ${formatPrice(variantPriceText(variant.price))}`).join(', ')} đang còn hàng, anh/chị có thể tham khảo thêm ạ.`;
}

function productLine(product, index = 1) {
  const name = product.name || product.title || product.sku || `Sản phẩm ${index}`;
  const price = formatPrice(product._price || product.price || product.compare_at_price || product.gia || '');
  const url = product.url || product.link || product.product_url || '';
  return `${index}. ${name}\nGiá: ${price}${url ? `\nLink: ${url}` : ''}`;
}

function quoteAvailabilityText(product = {}, lang = 'vi') {
  const { status } = stockStatus(product);
  if (lang === 'en') return status === 'in_stock' ? 'in stock' : status === 'out_of_stock' ? 'out of stock' : 'staff will confirm stock';
  if (lang === 'zh') return status === 'in_stock' ? '有货' : status === 'out_of_stock' ? '缺货' : '需由工作人员确认库存';
  return status === 'in_stock' ? 'còn hàng' : status === 'out_of_stock' ? 'hết hàng' : 'cần nhân viên xác nhận tồn kho';
}

function findQuoteProduct(query, sourceKey, predicate = () => true) {
  const catalogMatches = loadProducts({ sourceKey }).filter(predicate);
  if (!catalogMatches.length) return null;
  const keys = new Set(catalogMatches.map(product => product.sku || product.url || product.name));
  return searchProducts(query, 20, { sourceKey, requireIdentityMatch: false })
    .find(product => keys.has(product.sku || product.url || product.name))
    || catalogMatches[0];
}

function buildMultiItemQuoteReply({ userText, sourceKey, customerBrand, conversationContext = {} }) {
  const parsed = conversationContext.customer_intent || {};
  const items = [];
  const productQuery = parsed.product_sku || parsed.product || '';
  const requestedProduct = productQuery
    ? searchProducts(productQuery, 1, { sourceKey, requireIdentityMatch: true })[0] || null
    : null;
  if (requestedProduct) items.push({ id: 'primary_product', label: productDisplayName(requestedProduct), product: requestedProduct });

  const normalized = normalize(userText);
  if (/\b(boom arm|gia treo micro|scissor arm|tay arm)\b/i.test(normalized)) {
    const boomArm = findQuoteProduct('boom arm', sourceKey, product => {
      const name = normalize(product.name || product.title || '');
      const bundledMic = /\b(mic|micro|microphone)\b.{0,90}\b(boom arm|arm stand|scissor arm)\b/i.test(name);
      return /\b(boom arm|arm stand|gia treo micro|scissor arm)\b/i.test(name)
        && !bundledMic
        && !/\b(kem boom arm|boom arm kem)\b/i.test(name);
    });
    const catalog = loadProducts({ sourceKey });
    const loadRatedBoomArm = catalog.find(product => {
      const name = normalize(product.name || product.title || '');
      const text = normalize(`${name} ${product.description || ''}`);
      const bundledMic = /\b(mic|micro|microphone)\b.{0,90}\b(boom arm|arm stand|scissor arm)\b/i.test(name);
      return /\b(boom arm|arm stand|gia treo micro|scissor arm)\b/i.test(name)
        && /\b(?:1|2|3|4|5)\s*kg\b/i.test(text)
        && !bundledMic
        && !/\b(kem boom arm|boom arm kem)\b/i.test(name);
    });
    items.push({ id: 'boom_arm', label: 'Boom Arm', product: loadRatedBoomArm || boomArm });
  }

  if (/\b(pop filter|loc am|luoi doi|double layer)\b/i.test(normalized)) {
    const popFilter = findQuoteProduct('pop filter', sourceKey, product => {
      const name = normalize(product.name || product.title || '');
      return /\bpop filter\b/i.test(name) && !/\b(mic|micro|microphone|kit|bo|bundle)\b/i.test(name);
    });
    items.push({ id: 'pop_filter', label: 'Pop Filter lưới đôi', product: popFilter });
  }

  const lines = ['Dạ em đã kiểm tra các hạng mục anh/chị cần theo catalog hiện tại:'];
  const evidenceProducts = [];
  let referenceSubtotal = 0;
  for (const item of items) {
    if (!item.product) {
      lines.push(`- ${item.label}: em chưa tìm thấy mẫu bán rời khớp chính xác trong catalog hiện tại.`);
      continue;
    }
    const product = item.product;
    evidenceProducts.push(product);
    const numericPrice = parsePriceNumber(product.price || product.compare_at_price || product.gia || '');
    if (numericPrice) referenceSubtotal += numericPrice;
    const productName = productDisplayName(product);
    const itemHeading = item.id === 'primary_product' ? productName : item.label;
    const price = formatPrice(product.price || product.compare_at_price || product.gia || '');
    const url = product.url || product.link || product.product_url || '';
    lines.push(`- ${itemHeading}: ${item.id === 'primary_product' ? '' : `${productName}. `}Giá catalog: ${price}. Tình trạng: ${quoteAvailabilityText(product)}.${url ? ` Link: ${url}` : ''}`);
  }

  if (referenceSubtotal > 0) {
    const missingLabels = items.filter(item => !item.product).map(item => item.label);
    lines.push(`- Tạm tính các món đã tìm thấy: ${formatPrice(referenceSubtotal)}.${missingLabels.length ? ` Chưa gồm: ${missingLabels.join(', ')}.` : ''} Đây chưa phải báo giá chốt.`);
  }

  const mic = items.find(item => item.id === 'primary_product')?.product;
  const asksComputerUse = /\b(laptop|may tinh|pc|macbook|windows)\b/i.test(normalized);
  if (mic && asksComputerUse && /\busb\b/i.test(normalize(`${mic.name || ''} ${mic.description || ''}`))) {
    lines.push(`- Kết nối máy tính: catalog của ${productDisplayName(mic)} ghi có kết nối USB; nhân viên sẽ xác nhận tương thích với máy của anh/chị.`);
  }

  const boomArm = items.find(item => item.id === 'boom_arm')?.product;
  if (boomArm) {
    const boomText = normalize(`${boomArm.name || ''} ${boomArm.description || ''} ${boomArm.tags || ''}`);
    const confirmsAdapter = /\b(screw adapter 5 8|adapter 5 8|dau chuyen ren 5 8)\b/i.test(boomText);
    const confirmsClamp = /\b(kep.*ban|thanh kep canh ban|kep gan)\b/i.test(boomText);
    const confirmsCableManagement = /\b(quan ly day|day an|hidden cable|cable management)\b/i.test(boomText);
    const loadMatch = boomText.match(/(?:tai trong[^\d]{0,20}|len den)\s*(\d+(?:[.,]\d+)?)\s*kg/i);
    const details = [
      loadMatch ? `tải trọng ghi nhận ${loadMatch[1]}kg` : '',
      confirmsClamp ? 'có thông tin kẹp cạnh bàn' : '',
      confirmsAdapter ? 'có screw adapter 5/8' : '',
      confirmsCableManagement ? 'có thông tin quản lý dây' : ''
    ].filter(Boolean).join(', ');
    lines.push(`- Boom Arm: ${details || 'catalog chưa ghi đủ thông số lắp đặt'}. ${confirmsCableManagement ? '' : 'Catalog chưa ghi tính năng quản lý dây. '}Catalog chưa xác nhận ren/ngàm có khớp trọn bộ hay không, nên nhân viên cần kiểm tra trước khi chốt.`);
  }

  const warranty = policySectionText(sourceKey, 'warranty');
  lines.push(warranty ? `- Bảo hành theo chính sách:\n${warranty}` : '- Bảo hành: dữ liệu chính sách hiện chưa có thông tin để xác nhận.');
  lines.push('- Ưu đãi trọn bộ, ảnh thực tế và giá cuối cùng: catalog hiện chưa có dữ liệu để xác nhận.');
  lines.push(`Em đã chuyển yêu cầu cho nhân viên ${customerBrand} kiểm tra tồn kho, phụ kiện đi kèm, hình thực tế và báo giá cuối cùng trước khi phản hồi anh/chị.`);

  return {
    reply: lines.join('\n\n'),
    products: [...new Map(evidenceProducts.map(product => [product.sku || product.url || product.name, product])).values()],
    handoff: {
      needed: true,
      reason: 'Yêu cầu báo giá bộ nhiều hạng mục cần xác nhận tồn kho, phụ kiện, ưu đãi hoặc hình thực tế'
    }
  };
}

const MULTI_ITEM_GENERIC_WORDS = new Set([
  'san', 'pham', 'mat', 'hang', 'loai', 'mau', 'model', 'gia', 'do', 'cua',
  'cho', 'may', 'anh', 'camera', 'dien', 'thoai', 'phone', 'tripod', 'adapter',
  'chan', 'gay', 'selfie', 'the', 'nho', 'memory', 'card', 'mic', 'micro',
  'microphone', 'thu', 'am', 'den', 'light', 'led', 'lens', 'filter', 'arm',
  'tay', 'bowl', 'mount'
]);

function extractProductListItems(text = '') {
  const raw = String(text || '').trim();
  if (!raw) return [];
  const items = [];
  const linePattern = /(?:^|\n)\s*(?:[-*]\s+|(\d{1,2})[\.)]\s+)([^\n]+)/g;
  let match;
  while ((match = linePattern.exec(raw)) !== null) {
    const item = String(match[2] || '')
      .replace(/\s+/g, ' ')
      .replace(/[;,.]+$/g, '')
      .trim();
    if (item.length >= 3) items.push(item);
  }

  if (!items.length) {
    const inlinePattern = /(?:^|[\s:])(\d{1,2})[\.)]\s+(.+?)(?=(?:\s+\d{1,2}[\.)]\s+)|$)/g;
    while ((match = inlinePattern.exec(raw)) !== null) {
      const item = String(match[2] || '')
        .replace(/\s+/g, ' ')
        .replace(/[;,.]+$/g, '')
        .trim();
      if (item.length >= 3) items.push(item);
    }
  }

  if (!items.length && /\b(cac|nhung)\s+mat\s+hang\b|\bdanh\s+sach\b/i.test(normalize(raw))) {
    const afterColon = raw.split(':').slice(1).join(':').trim();
    if (afterColon.length >= 3) items.push(afterColon.replace(/\s+/g, ' '));
  }

  const normalizedRaw = normalize(raw);
  const looksLikeProductList = items.length > 1
    || /^\s*\d{1,2}[\.)]\s+/.test(raw)
    || /\b(cac|nhung)\s+mat\s+hang\b|\bdanh\s+sach\b|\bcan\s+(?:tim|tu\s+van)\b/i.test(normalizedRaw);
  if (!looksLikeProductList) return [];

  return [...new Set(items)].slice(0, 8);
}

function strictTokensForListItem(item = '') {
  return queryWords(item)
    .filter(token => token.length >= 5 || /[a-z]+\d|\d+[a-z]+/i.test(token))
    .filter(token => !MULTI_ITEM_GENERIC_WORDS.has(token));
}

function productIdentityForListItem(product = {}) {
  return normalize([
    product.sku || '',
    product.vendor || product.brand || '',
    product.name || product.title || '',
    product.url || product.link || product.product_url || ''
  ].join(' '));
}

function listItemProductIsRelevant(item = '', product = {}) {
  if (!product) return false;
  const strictTokens = strictTokensForListItem(item);
  if (!strictTokens.length) return true;
  const identity = productIdentityForListItem(product);
  return strictTokens.every(token => identity.includes(token));
}

function lookupProductsForListItem(item = '', sourceKey = '') {
  const strict = searchProducts(item, 5, { sourceKey, requireIdentityMatch: true })
    .filter(product => listItemProductIsRelevant(item, product));
  if (strict.length) return strict.slice(0, 2);

  const loose = searchProducts(item, 5, { sourceKey })
    .filter(product => listItemProductIsRelevant(item, product));
  return loose.slice(0, 2);
}

function buildProductListLookupReply(userText, sourceKey = '', lang = 'vi', customerBrand = 'KingCom') {
  const items = extractProductListItems(userText);
  if (!items.length) return null;

  const matchedProducts = [];
  const sections = items.map((item, index) => {
    const products = lookupProductsForListItem(item, sourceKey);
    for (const product of products) addUniqueProduct(matchedProducts, product);
    if (!products.length) {
      if (lang === 'en') {
        return `${index + 1}. ${item}\nI have not found a matching product in ${customerBrand}'s current catalog. Staff should check this item manually.`;
      }
      if (lang === 'zh') {
        return `${index + 1}. ${item}\n我暂时未在 ${customerBrand} 当前目录中找到匹配产品，需要工作人员人工确认。`;
      }
      return `${index + 1}. ${item}\nEm chưa tìm thấy sản phẩm khớp rõ trong catalog hiện tại của ${customerBrand}. Món này nên để nhân viên kiểm tra lại thủ công.`;
    }
    return products.map((product, productIndex) => productLine(product, productIndex + 1)).join('\n');
  });

  const intro = lang === 'en'
    ? `I checked each item in ${customerBrand}'s current catalog:`
    : lang === 'zh'
      ? `我已按每一项在 ${customerBrand} 当前目录中核对：`
      : `Dạ em kiểm tra từng mặt hàng trong catalog hiện tại của ${customerBrand}:`;
  const outro = lang === 'en'
    ? 'For items that are not clearly matched, staff should confirm manually to avoid advising incorrectly.'
    : lang === 'zh'
      ? '未能明确匹配的项目，需要工作人员再确认，避免回复错误。'
      : 'Món nào em chưa khớp rõ thì em sẽ để nhân viên kiểm tra lại, tránh tư vấn sai cho anh/chị.';

  return {
    reply: `${intro}\n\n${sections.join('\n\n')}\n\n${outro}`,
    products: matchedProducts,
    items
  };
}

function isPreviousAdviceComplaint(userText) {
  const normalized = normalize(userText);
  return (
    /\b(tai sao|sao|vi sao)\b/i.test(normalized)
    && /\b(nay|luc nay|hoi|tu van|tra loi|khong co|khong thay)\b/i.test(normalized)
  ) || /\b(hoi|dang hoi).{0,50}(sai|nham|lac de|tra loi|tu van)\b/i.test(normalized);
}

function buildBudgetProductReply(userText, products, scopeBrand = '', customerPhone = '') {
  const maxPrice = extractMaxPrice(userText);
  if (!maxPrice || !products?.length) return null;
  const lang = detectMessageLanguage(userText);
  const budgetProducts = productsWithinBudget(userText, products);
  if (!budgetProducts.length) return null;
  const rows = budgetProducts.slice(0, 3).map((p, i) => productLine(p, i + 1)).join('\n\n');
  const scope = scopeBrand ? ` trong catalog ${scopeBrand}` : '';
  const hasPhone = Boolean(String(customerPhone || '').trim());
  if (lang === 'en') {
    const closing = hasPhone
      ? 'Please tell me which model you prefer so I can help you compare further.'
      : 'Please tell me which model you prefer, or share your phone number so KingCom staff can check current stock.';
    return `I found matching products${scope} within ${formatPrice(maxPrice)}:\n\n${rows}\n\n${closing}`;
  }
  if (lang === 'zh') {
    const closing = hasPhone
      ? '请告诉我您想进一步了解哪一款。'
      : '请告诉我您想了解哪一款，或留下电话号码，方便 KingCom 员工确认库存。';
    return `我找到以下${scope}中符合 ${formatPrice(maxPrice)} 以内的产品：\n\n${rows}\n\n${closing}`;
  }
  const closing = hasPhone
    ? 'Anh/chị muốn xem kỹ mẫu nào để em tư vấn tiếp ạ?'
    : 'Anh/chị muốn xem kỹ mẫu nào, hoặc để lại số điện thoại để nhân viên KingCom kiểm tra tồn kho hỗ trợ thêm ạ?';
  return `Dạ em tìm thấy sản phẩm phù hợp${scope} trong tầm giá dưới ${formatPrice(maxPrice)}:\n\n${rows}\n\n${closing}`;
}

function productsWithinBudget(userText, products = []) {
  const maxPrice = extractMaxPrice(userText);
  if (!maxPrice) return [];
  return (products || [])
    .map(product => ({
      product,
      price: parsePriceNumber(product.price || product.compare_at_price || product.gia || '')
    }))
    .filter(item => item.price > 0 && item.price <= maxPrice)
    .sort((a, b) => {
      const scoreDiff = Number(b.product.score || 0) - Number(a.product.score || 0);
      return scoreDiff || a.price - b.price;
    })
    .map(item => item.product);
}

function buildStartingPriceReply(userText, products, scopeBrand = '') {
  if (!isStartingPriceQuery(userText)) return null;
  const priced = (products || [])
    .map(product => ({
      product,
      price: parsePriceNumber(product.price || product.compare_at_price || product.gia || '')
    }))
    .filter(item => item.price > 0)
    .sort((a, b) => a.price - b.price);
  if (!priced.length) return null;

  const { product, price } = priced[0];
  const name = product.name || product.title || 'sản phẩm phù hợp';
  const url = product.url || product.link || product.product_url || '';
  const scope = scopeBrand ? ` trong catalog ${scopeBrand}` : '';
  return `Dạ, sản phẩm phù hợp${scope} hiện có giá tham khảo từ ${formatPrice(price)}.\n\n${name}\nGiá: ${formatPrice(price)}${url ? `\nLink: ${url}` : ''}\n\nAnh/chị cho em biết dòng máy hoặc ngàm đang sử dụng để em chọn đúng mẫu tương thích ạ.`;
}

function buildPreviousAdviceCorrectionReply(userText, products, scopeBrand = '') {
  const lang = detectMessageLanguage(userText);
  const rows = (products || []).slice(0, 3).map((p, i) => productLine(p, i + 1)).join('\n\n');
  const scope = scopeBrand ? ` trong catalog ${scopeBrand}` : '';
  if (lang === 'en') {
    if (rows) {
      return `Sorry, the previous reply did not match the catalog correctly.\n\nI checked again and found matching products${scope}:\n\n${rows}\n\nThank you for pointing that out. KingCom staff can also check current stock if you share your phone number.`;
    }
    return 'Sorry, the previous reply may not have matched the catalog correctly. I have forwarded this to KingCom staff so they can check again and support you accurately.';
  }
  if (lang === 'zh') {
    if (rows) {
      return `不好意思，刚才的回复没有正确匹配目录。\n\n我重新检查后，找到以下符合的产品${scope}：\n\n${rows}\n\n感谢您指出，如需确认库存，可以留下电话号码。`;
    }
    return '不好意思，刚才的回复可能没有正确匹配目录。我已转交 KingCom 员工重新检查，以便更准确地支持您。';
  }
  if (rows) {
    return `Dạ em xin lỗi anh/chị, lúc nãy em kiểm tra chưa khớp đúng catalog nên trả lời chưa chính xác.\n\nEm xác nhận lại có sản phẩm phù hợp${scope}:\n\n${rows}\n\nCảm ơn anh/chị đã nhắc lại. Nếu anh/chị muốn chốt mẫu nào, em có thể chuyển nhân viên KingCom kiểm tra tồn kho thêm ạ.`;
  }
  return 'Dạ em xin lỗi anh/chị, lúc nãy em có thể đã kiểm tra chưa khớp đúng catalog. Em đã chuyển thông tin cho nhân viên KingCom kiểm tra lại để hỗ trợ chính xác hơn ạ.';
}

// "hết hàng ở cả chi nhánh HCM và Hà Nội" / "HCM còn hàng, Hà Nội hết hàng", from the Sapo stock.
function branchStockSentence(product = {}) {
  const { status, hcm, hn } = stockStatus(product);
  const label = value => (value === 'in_stock' ? 'còn hàng' : value === 'out_of_stock' ? 'hết hàng' : '');
  if (label(hcm) && label(hn)) {
    return hcm === hn
      ? `${label(hcm)} ở cả chi nhánh HCM và Hà Nội`
      : `HCM ${label(hcm)}, Hà Nội ${label(hn)}`;
  }
  if (label(hcm)) return `HCM ${label(hcm)}`;
  if (label(hn)) return `Hà Nội ${label(hn)}`;
  return label(status);
}

// "2c", "20 sp", "3 cái" -> how many the customer wants (0 when not said).
// "miro 60c", "alien 150c": a code in the product's own name is its model, not a quantity.
function requestedQuantity(userText = '', product = {}) {
  const name = normalize(`${product.name || product.title || ''} ${product.all_variants || product.variants || ''}`);
  // "f1.7 còn hàng": the 7 of a decimal is no quantity (normalize() turns the dot into a space).
  const matches = normalize(stripInternalAnalysis(String(userText || '')).replace(/\d+[.,]\d+/g, ' _ '))
    .matchAll(/(?:^|[^a-z0-9])(\d{1,3})\s*(c|cai|chiec|sp|bo|cap|pcs|con|cay)(?![a-z0-9])/g);
  for (const match of matches) {
    if (match[2] === 'c' && new RegExp(`(^|[^a-z0-9])${match[1]}c(?![a-z0-9])`).test(name)) continue;
    return Number(match[1]);
  }
  return 0;
}

function buildDirectPriceReply(userText, options = {}) {
  const exactPrice = extractExactPrice(userText);
  // Words of a link's slug ("...-lam-dep") are not the customer's words.
  const textWithoutLinks = String(userText || '').replace(/https?:\/\/\S+/gi, ' ');
  const looksLikeExactPriceQuestion = exactPrice && /(là|la|sản phẩm|san pham|mức giá|muc gia|giá|gia)/i.test(textWithoutLinks);
  if (looksLikeExactPriceQuestion && !isPriceExtremeQuery(userText)) {
    const matches = findProductsByExactPrice(userText, 5, options);
    if (matches.length) {
      return {
        reply: `Dạ mức giá ${formatPrice(exactPrice)} đang khớp với các sản phẩm sau trong dữ liệu hiện tại:\n\n${matches.map((p, i) => productLine(p, i + 1)).join('\n\n')}`,
        products: matches,
        source: 'direct_price_lookup'
      };
    }
    return {
      reply: `Dạ em chưa tìm thấy sản phẩm nào có giá đúng ${formatPrice(exactPrice)} trong dữ liệu hiện tại. Em đã chuyển thông tin này cho nhân viên kiểm tra để tránh tư vấn sai. Anh/chị cho em xin thêm model hoặc số điện thoại để tư vấn viên hỗ trợ nhanh hơn ạ.`,
      products: [],
      source: 'direct_price_lookup'
    };
  }

  const normalizedPriceQuestion = normalize(userText);
  const hasDirectPriceProductAnchor = extractModelTokens(userText).length > 0
    || extractProductPageUrls(userText).length > 0
    || Boolean(options.conversationContext?.current_product_name || options.conversationContext?.current_product_sku);
  const looksLikeProductPriceQuestion = /\b(gia|price|cost)\b/i.test(normalizedPriceQuestion)
    && !extractMaxPrice(userText)
    && !isPriceExtremeQuery(userText)
    && hasDirectPriceProductAnchor;
  if (looksLikeProductPriceQuestion) {
    const matchedProducts = resolveOpinionProducts({
      userText,
      products: [],
      conversationContext: options.conversationContext || {},
      sourceKey: options.sourceKey || ''
    }).slice(0, 1).map(product => applyAskedVariant(product, userText));
    if (matchedProducts.length) {
      const product = matchedProducts[0];
      const stock = branchStockSentence(product);
      const alternative = alternativeVariantSentence(product);
      const quantity = requestedQuantity(userText, product);
      const outOfStock = stockStatus(product).status === 'out_of_stock';
      const quantityText = quantity > 1 ? `Anh/chị cần ${quantity} chiếc, ` : '';
      let closing;
      if (outOfStock) {
        closing = `${quantityText ? `${quantityText}em` : 'Em'} đã chuyển nhân viên KingCom kiểm tra thời gian về hàng và báo lại cho mình ạ.`;
      } else if (quantity > 1) {
        closing = `${quantityText}em đã chuyển nhân viên KingCom kiểm tra đủ số lượng và báo giá khi lấy số lượng cho mình ạ.`;
      } else {
        closing = 'Giá có thể thay đổi theo tồn kho và chương trình bán hàng. Nếu anh/chị muốn chốt mua, em có thể chuyển nhân viên kiểm tra lại giá và tồn kho chính xác.';
      }
      const result = {
        reply: `Dạ em kiểm tra trong catalog hiện tại:\n\n${productLine(product, 1)}${askedVariantLine(product) ? `\n${askedVariantLine(product)}` : ''}${stock ? `\nTình trạng: ${stock}` : ''}${alternative ? `\n\n${alternative}` : ''}\n\n${closing}`,
        products: matchedProducts,
        source: 'direct_price_lookup'
      };
      if (outOfStock || quantity > 1) {
        result.handoff = {
          needed: true,
          reason: outOfStock
            ? `Khách hỏi giá ${productDisplayName(product, 'sản phẩm')}${quantity > 1 ? ` (${quantity} chiếc)` : ''} đang hết hàng`
            : `Khách cần ${quantity} chiếc ${productDisplayName(product, 'sản phẩm')}`
        };
      }
      return result;
    }
  }

  if (!isPriceExtremeQuery(userText)) return null;

  const requestedCategory = options.requestedCategory
    || options.conversationContext?.requested_category
    || inferRequestedCategory(userText)
    || '';
  let mostExpensive = null;
  let cheapest = null;
  if (requestedCategory) {
    const scopedProducts = loadProducts(options)
      .filter(product => matchesRequiredCategory(product, requestedCategory))
      .map(product => ({
        ...product,
        _price: parsePriceNumber(product.price || product.compare_at_price || product.gia || '')
      }))
      .filter(product => product._price > 0)
      .sort((a, b) => b._price - a._price);
    mostExpensive = scopedProducts[0] || null;
    cheapest = [...scopedProducts].sort((a, b) => a._price - b._price)[0] || null;
  } else {
    ({ mostExpensive, cheapest } = getPriceExtremes(options));
  }
  const requested = requestedPriceExtremes(userText);
  const includeExpensive = requested.expensive || (!requested.expensive && !requested.cheap);
  const includeCheap = requested.cheap;
  const sections = [];
  const products = [];

  if (includeExpensive && mostExpensive) {
    sections.push(`Sản phẩm mắc nhất trong dữ liệu hiện tại:\n${productLine(mostExpensive, 1)}`);
    products.push(mostExpensive);
  }
  if (includeCheap && cheapest) {
    sections.push(`Sản phẩm rẻ nhất trong dữ liệu hiện tại:\n${productLine(cheapest, 1)}`);
    products.push(cheapest);
  }

  if (!sections.length) return null;
  return {
    reply: `Dạ em kiểm tra trực tiếp từ dữ liệu sản phẩm hiện tại:\n\n${sections.join('\n\n')}\n\nGiá có thể thay đổi theo tồn kho và chương trình bán hàng. Nếu anh/chị muốn chốt mua, em có thể chuyển nhân viên kiểm tra lại giá và tồn kho chính xác.`,
    products,
    source: 'direct_price_lookup'
  };
}

function productLinkBlock(products, max = 5) {
  const rows = (products || []).filter(p => p.url || p.link || p.product_url).slice(0, max);
  if (!rows.length) return '';
  return rows.map((p, i) => {
    const url = p.url || p.link || p.product_url;
    const name = p.name || p.title || p.sku || `Sản phẩm ${i + 1}`;
    const price = formatPrice(p.price || p.compare_at_price || p.gia || '');
    return `${i + 1}. ${name} - ${price}\n${url}`;
  }).join('\n');
}

function ensureProductLinks(reply, products) {
  const block = productLinkBlock(products);
  if (!block) return reply;
  if (/(chưa có|không có|không kinh doanh|không phải|nhầm|not have|do not have|don't have|not listed|not available|does not carry|do not carry)/i.test(String(reply || ''))) {
    return reply;
  }
  const urls = (products || []).map(p => p.url || p.link || p.product_url).filter(Boolean);
  const hasAnyUrl = urls.some(u => reply && reply.includes(u));
  return hasAnyUrl ? reply : `${reply}\n\n${block}`;
}

function normalizeProductUrl(url) {
  return String(url || '').trim().replace(/[.,;:!?]+$/g, '').replace(/\/+$/g, '');
}

function hasUnapprovedProductUrl(reply, products) {
  const allowedUrls = new Set(
    (products || [])
      .map(p => normalizeProductUrl(p.url || p.link || p.product_url))
      .filter(Boolean)
  );
  const replyUrls = String(reply || '').match(/https?:\/\/[^\s<>"')\]]+/gi) || [];
  return replyUrls.some(url => !allowedUrls.has(normalizeProductUrl(url)));
}

function hasProductCatalogUrl(reply) {
  const replyUrls = String(reply || '').match(/https?:\/\/[^\s<>"')\]]+/gi) || [];
  return replyUrls.some(url => /\/products?\//i.test(url));
}

function sanitizeProviderReply(reply, fallback = '') {
  const text = String(reply || '').trim()
    .replace(/\*\*/g, '')
    .replace(/^\s*```(?:\w+)?\s*/i, '')
    .replace(/\s*```\s*$/i, '')
    .trim();
  if (!text) return fallback;

  const normalized = normalize(text);
  const leakedPrompt = /\b(thought|analysis|consultant for|system prompt|developer message|final language rule|bat buoc tuan thu|quy tac|du lieu tham khao|lich su gan day|khach hoi|truy van dung de tim san pham)\b/i.test(normalized);
  const tooMeta = /^(?:thought|analysis|assistant|system|developer)\b/i.test(text);
  if (leakedPrompt || tooMeta) return fallback || '';

  return text;
}

function providerFallbackReply({
  intent,
  userText,
  products = [],
  conversationContext = {},
  messageLanguage = 'vi',
  customerBrand = 'KingCom',
  guidanceQuestion = false,
  specsQuestion = false
} = {}) {
  if (guidanceQuestion) return buildProductGuidanceFallbackReply(products, messageLanguage);
  if (specsQuestion) return buildProductSpecsFallbackReply(products, messageLanguage);
  if (conversationContext?.requested_category && products.length) {
    return buildCategoryProductsReply(products, conversationContext.requested_category, messageLanguage, customerBrand);
  }
  return fallbackReply(intent, userText, products);
}

function buildScopedProductsReply(products, userText, scopeBrand) {
  const lang = detectMessageLanguage(userText);
  const rows = (products || []).slice(0, 3).map((p, i) => {
    const name = p.name || p.title || p.sku || (lang === 'en' ? `Product ${i + 1}` : `Sản phẩm ${i + 1}`);
    const rawPrice = p._price || p.price || p.compare_at_price || p.gia || '';
    const price = formatPrice(rawPrice);
    const url = p.url || p.link || p.product_url || '';

    if (lang === 'zh') return `${i + 1}. ${name}\n价格: ${price}${url ? `\n链接: ${url}` : ''}`;
    if (lang === 'en') return `${i + 1}. ${name}\nPrice: ${price}${url ? `\nLink: ${url}` : ''}`;
    return `${i + 1}. ${name}\nGiá: ${price}${url ? `\nLink: ${url}` : ''}`;
  }).join('\n\n');

  if (lang === 'zh') {
    return `我在 ${scopeBrand} 产品目录中找到以下相关产品：\n\n${rows}\n\n请告诉我您想了解哪一个型号，或留下电话号码，方便 KingCom 员工进一步协助。`;
  }
  if (lang === 'en') {
    return `I found these matching products in the ${scopeBrand} catalog:\n\n${rows}\n\nPlease tell me which model you prefer, or share your phone number so KingCom staff can assist you further.`;
  }
  return `Dạ em tìm thấy các sản phẩm phù hợp trong catalog ${scopeBrand}:\n\n${rows}\n\nAnh/chị đang quan tâm mẫu nào, hoặc để lại số điện thoại để nhân viên KingCom hỗ trợ thêm ạ?`;
}

function isCatalogRecommendationQuery(userText) {
  const normalized = normalize(userText);
  return /\b(hot|ban chay|noi bat|pho bien|best seller|bestseller|popular|trending)\b/i.test(normalized);
}

function isProductGuidanceQuery(userText) {
  const raw = String(userText || '');
  const normalized = normalize(raw);
  return /\b(cach su dung|cach dung|huong dan|su dung nhu the nao|dung nhu the nao|ket noi|cai dat|setup|pair|pairing|configure|configuration|how to use|how do i use|instructions?|user guide|connect|install)\b/i.test(normalized)
    || /(使用|怎么用|如何使用|说明书|连接|设置|安装|配对)/.test(raw);
}

function isCompatibilityFollowUp(userText) {
  const normalized = normalize(userText);
  const asksCompatibility = /\b(tuong thich|dung cho|danh cho|dung voi|dung duoc voi|dung duoc cho|cho laptop|cho may tinh|ket noi|cam may tinh|cam vao may tinh|cam laptop|cam vao laptop|co dung cap|co dung cable|ho tro|compatible|compatibility)\b/i.test(normalized);
  const targetDevice = /\b(laptop|may tinh|pc|windows|mac|macbook|iphone|android|dien thoai|smartphone|camera|may anh)\b/i.test(normalized);
  return asksCompatibility && targetDevice;
}

function isDirectProductSpecsQuery(userText) {
  // Text read off a product photo ("Tải trọng 1.5kg") is not the customer asking for specs.
  const raw = stripInternalAnalysis(String(userText || ''));
  const normalized = normalize(raw);
  return /\b(thong so|thong so ky thuat|cau hinh|chi tiet ky thuat|chi tiet san pham|kich thuoc|trong luong|cong suat|do phan giai|cam bien|khau do|tieu cu|dung luong pin|thoi luong pin|pin bao lau|cao bao nhieu|cao toi da|chieu cao|dai bao nhieu|rong bao nhieu|nang bao nhieu|luc hut|tai trong|tuong thich|dung cho|danh cho|dung voi|dung duoc voi|dung duoc cho|cho laptop|cho may tinh|ket noi laptop|ket noi may tinh|cam may tinh|cam vao may tinh|cam laptop|cam vao laptop|co dung cap|co dung cable|usb c|usb-c|usb a|usb-a|ho tro laptop|ho tro may tinh|ho tro iphone|ho tro android|co remote|kem remote|remote khong|phu kien kem theo|kem theo gi|ram|bo nho|technical specifications?|product specifications?|specs?|specifications?|height|weight|dimensions|compatible with|compatibility|include remote|come with remote|included accessories)\b/i.test(normalized)
    || /(\u53c2\u6570|\u89c4\u683c|\u6280\u672f\u53c2\u6570|\u914d\u7f6e|\u5c3a\u5bf8|\u91cd\u91cf|\u529f\u7387|\u5206\u8fa8\u7387|\u4f20\u611f\u5668|\u5149\u5708)/.test(raw);
}

// "mình còn mẫu này không" asks about stock, even when the classifier tagged the
// product photo as a specs question; answering with the catalog description misses it.
const STOCK_ONLY_QUESTION = /\b(con (hang|mau nay|san|khong|ko|k|hok|hong|hem)|het hang|co san|san hang|co hang)\b/;

function isStockOnlyQuestion(userText) {
  const own = stripInternalAnalysis(String(userText || ''));
  return STOCK_ONLY_QUESTION.test(normalize(own)) && !isDirectProductSpecsQuery(own);
}

function catalogHasClearSpecs(product = {}) {
  const text = [
    product.description,
    product.content,
    product.details,
    product.specs,
    product.specification,
    product.attributes,
    product.short_description
  ].filter(Boolean).join(' ');
  const normalized = normalize(text);
  if (!normalized) return false;

  const specSignals = [
    /\b\d+(?:[.,]\d+)?\s?(?:cm|mm|m|kg|g|mah|w|kw|hz|khz|fps|mp|inch|in|ohm|db|lux)\b/i,
    /\b(?:kich thuoc|trong luong|dung luong pin|thoi luong pin|do phan giai|sensor|aperture|focal|compatibility|wireless|bluetooth|usb-c|pin|cong suat|tan so|so kenh|so luong|battery life|dimensions|weight)\b/i,
    /\b\d+\s*x\s*\d+\b/i
  ];

  const score = specSignals.reduce((count, regex) => count + (regex.test(normalized) ? 1 : 0), 0);
  return (normalized.length >= 120 && score >= 1) || score >= 2;
}

function productSpecText(product = {}) {
  return [
    product.description,
    product.content,
    product.details,
    product.specs,
    product.specification,
    product.attributes,
    product.short_description
  ].filter(Boolean).join(' ');
}

function normalizeSpecText(text = '') {
  return normalize(text)
    .replace(/\b(\d+)\s+(\d+)(?=(?:m|cm|mm|kg|g|n|w|mah|mp|fps|hz|khz|db|lux)\b)/gi, '$1.$2')
    .replace(/\s+/g, ' ')
    .trim();
}

function captureSpecValue(text, startPattern, stopPatterns = []) {
  const stop = stopPatterns.length ? `(?=\\b(?:${stopPatterns.join('|')})\\b|$)` : '$';
  const match = text.match(new RegExp(`\\b${startPattern}\\b\\s+(.{1,140}?)\\s*${stop}`, 'i'));
  return match ? match[1].replace(/\s+/g, ' ').trim() : '';
}

// The specification table of a product description: "– Công suất: 68W" lines, or a table
// written one cell per line after a "Thông số kỹ thuật" heading ("Tải trọng tối đa\n1,5kg").
const SPEC_TABLE_END = /^(mua h\u00e0ng|mua ngay|s\u1ea3n ph\u1ea9m \u0111\u01b0\u1ee3c b\u1ea3o h\u00e0nh|theo d\u00f5i|li\u00ean h\u1ec7|hotline|xem th\u00eam|c\u00e2u h\u1ecfi|faq|b\u1ed9 s\u1ea3n ph\u1ea9m g\u1ed3m|trong h\u1ed9p)/i;
const SPEC_TABLE_HEADER = /^(th\u00f4ng s\u1ed1|chi ti\u1ebft|th\u00f4ng tin|gi\u00e1 tr\u1ecb|specification|value|l\u01b0u \u00fd|note|bi\u1ebfn th\u1ec3)$/i;

function extractCatalogSpecTable(product = {}, max = 8) {
  const text = String(product.description || product.specs || product.specification || '').replace(/\r/g, '');
  const cleanCell = value => String(value || '').replace(/\s+/g, ' ').trim();
  const collect = pairs => {
    const rows = [];
    for (const [rawLabel, rawValue] of pairs) {
      const label = cleanCell(rawLabel).replace(/^[\u2013\u2022*-]\s*/, '').replace(/^\d{1,2}[.)]\s*/, '');
      const value = cleanCell(rawValue);
      if (label.length < 2 || label.length > 40 || !value || value.length > 80 || /^[\u2013\u2022-]/.test(value)) continue;
      if (SPEC_TABLE_HEADER.test(label) || rows.some(row => row.label.toLowerCase() === label.toLowerCase())) continue;
      rows.push({ label, value });
      if (rows.length >= max) break;
    }
    return rows;
  };

  // The value must end where its line or list item ends: a longer sentence is description,
  // and cutting it at 80 characters left it mid-word.
  const colonPairs = part => [...part.matchAll(/(?:^|\n|[\u2013\u2022]\s*|\s-\s)([^\n:\u2013\u2022]{2,40}):[ \t]*([^\n\u2013\u2022]{1,80}?)[ \t]*(?=\n|$|[\u2013\u2022]|\s-\s)/g)]
    .map(match => [match[1], match[2]]);

  // The part under a "Thông số kỹ thuật" heading comes first: other "Label: text" lists in
  // the description ("Streamer: Livestream gaming…") describe uses, not specifications.
  const headings = [...text.matchAll(/th\u00f4ng s\u1ed1 k(?:\u1ef9|\u0129) thu\u1eadt|specifications?/gi)];
  for (const heading of headings) {
    const section = text.slice(heading.index + heading[0].length, heading.index + 2500);
    const lines = section.split('\n').slice(1).map(cleanCell).filter(Boolean);
    // A table flattened to one row per line under a "Thông số Chi tiết" header
    // ("Kết nối Không dây 2.4GHz"): label and value cannot be split, so keep each row whole.
    if (/^thông số\s+chi tiết$/i.test(lines[0] || '')) {
      const rows = [];
      for (const line of lines.slice(1)) {
        if (SPEC_TABLE_END.test(line) || /^[–•-]/.test(line) || line.length > 80) break;
        rows.push({ label: line, value: '' });
        if (rows.length >= max) break;
      }
      if (rows.length >= 3) return rows;
    }
    let i = 0;
    while (i < lines.length && SPEC_TABLE_HEADER.test(lines[i])) i++;
    const pairs = [];
    for (; i + 1 < lines.length; i += 2) {
      if (SPEC_TABLE_END.test(lines[i]) || lines[i].length > 40 || lines[i + 1].length > 80 || /:/.test(lines[i])) break;
      pairs.push([lines[i], lines[i + 1]]);
    }
    const tableRows = collect(pairs);
    if (tableRows.length >= 3) return tableRows;
    const sectionRows = collect(colonPairs(section));
    if (sectionRows.length >= 3) return sectionRows;
  }

  const colonRows = collect(colonPairs(text));
  return colonRows.length >= 3 ? colonRows : [];
}

function addSpecFact(facts, label, value) {
  const clean = String(value || '')
    .replace(/\s+/g, ' ')
    .replace(/\b(\d+)\s+(\d+)(?=(?:m|cm|mm|kg|g|n|w|mah|mp|fps|hz|khz|db|lux)\b)/gi, '$1.$2')
    .trim()
    .replace(/[.;,]+$/g, '');
  if (!clean) return;
  const key = `${label}:${clean}`.toLowerCase();
  if (facts.some(fact => fact.key === key)) return;
  facts.push({ key, label, value: clean });
}

function extractCatalogSpecFacts(product = {}, userText = '') {
  const specText = normalizeSpecText(productSpecText(product));
  if (!specText) return [];

  const query = normalize(userText);
  const wants = {
    height: /\b(cao bao nhieu|cao toi da|chieu cao|height)\b/i.test(query),
    dimensions: /\b(kich thuoc|dai bao nhieu|rong bao nhieu|dimensions)\b/i.test(query),
    weight: /\b(trong luong|nang bao nhieu|weight)\b/i.test(query),
    battery: /\b(pin|dung luong pin|thoi luong pin|battery)\b/i.test(query),
    magnetic: /\b(luc hut|magsafe|nam cham|magnetic)\b/i.test(query),
    payload: /\b(tai trong|load|payload)\b/i.test(query),
    remote: /\b(remote|bluetooth|ket noi|connect)\b/i.test(query),
    compatibility: /\b(tuong thich|dung duoc voi|dung duoc cho|ho tro iphone|ho tro android|iphone|android|compatibility|compatible)\b/i.test(query),
    power: /\b(cong suat|watt|power)\b/i.test(query),
    resolution: /\b(do phan giai|resolution|mp)\b/i.test(query)
  };
  const generic = /\b(thong so|cau hinh|chi tiet|specs?|specifications?)\b/i.test(query)
    || !Object.values(wants).some(Boolean);
  const facts = [];
  const all = generic;

  // A general "thông số" question gets the description's own specification table, in its
  // own words. The phrase captures below read the accent-stripped text; for a general
  // question only their short measured values are kept ("1.5m"), since longer ones came out
  // as "Trọng lượng: chi 9g thu am chuan studio…". Without either the model summarises.
  if (generic) {
    const table = extractCatalogSpecTable(product);
    if (table.length) return table.map(({ label, value }) => ({ label, value }));
  }

  if (all || wants.height || wants.dimensions) {
    addSpecFact(facts, 'Chi\u1ec1u cao t\u1ed1i \u0111a', captureSpecValue(specText, 'chieu cao toi da', ['chieu cao gap gon', 'trong luong', 'luc hut', 'tai trong', 'ket noi', 'tuong thich', 'mua ngay']));
    addSpecFact(facts, 'Chi\u1ec1u cao g\u1ea5p g\u1ecdn', captureSpecValue(specText, 'chieu cao gap gon', ['trong luong', 'luc hut', 'tai trong', 'ket noi', 'tuong thich', 'mua ngay']));
  }
  if (all || wants.weight) {
    addSpecFact(facts, 'Tr\u1ecdng l\u01b0\u1ee3ng', captureSpecValue(specText, 'trong luong', ['luc hut', 'tai trong', 'ket noi', 'tuong thich', 'mua ngay']));
  }
  if (all || wants.magnetic) {
    addSpecFact(facts, 'L\u1ef1c h\u00fat MagSafe', captureSpecValue(specText, 'luc hut tu tinh', ['tai trong', 'ket noi', 'tuong thich', 'mua ngay']) || captureSpecValue(specText, 'luc hut magsafe', ['tai trong', 'ket noi', 'tuong thich', 'mua ngay']));
  }
  if (all || wants.payload) {
    addSpecFact(facts, 'T\u1ea3i tr\u1ecdng', captureSpecValue(specText, 'tai trong toi da', ['ket noi', 'tuong thich', 'mua ngay']));
  }
  if (all || wants.remote) {
    addSpecFact(facts, 'K\u1ebft n\u1ed1i', captureSpecValue(specText, 'ket noi', ['tuong thich', 'mua ngay']));
  }
  if (all || wants.compatibility) {
    addSpecFact(facts, 'T\u01b0\u01a1ng th\u00edch', captureSpecValue(specText, 'tuong thich', ['mua ngay']));
  }
  if (all || wants.battery) {
    addSpecFact(facts, 'Pin', captureSpecValue(specText, 'dung luong pin', ['thoi luong pin', 'cong suat', 'ket noi', 'tuong thich', 'mua ngay']) || captureSpecValue(specText, 'thoi luong pin', ['cong suat', 'ket noi', 'tuong thich', 'mua ngay']));
  }
  if (all || wants.power) {
    addSpecFact(facts, 'C\u00f4ng su\u1ea5t', captureSpecValue(specText, 'cong suat', ['do phan giai', 'ket noi', 'tuong thich', 'mua ngay']));
  }
  if (all || wants.resolution) {
    addSpecFact(facts, '\u0110\u1ed9 ph\u00e2n gi\u1ea3i', captureSpecValue(specText, 'do phan giai', ['cam bien', 'ket noi', 'tuong thich', 'mua ngay']));
  }

  const kept = generic
    ? facts.filter(({ value }) => /\d/.test(value) && String(value).length <= 25)
    : facts;
  return kept.map(({ label, value }) => ({ label, value })).slice(0, all ? 8 : 4);
}

function compatibilityTargetFromText(text = '') {
  const normalized = normalize(text);
  if (/\b(laptop|may tinh|pc|windows|macbook|mac)\b/i.test(normalized)) return { key: 'laptop', label: 'laptop/máy tính' };
  if (/\b(iphone|ios|lightning|magsafe)\b/i.test(normalized)) return { key: 'iphone', label: 'iPhone' };
  if (/\b(android|type c|type-c|usb c|usb-c)\b/i.test(normalized)) return { key: 'android', label: 'Android/USB-C' };
  if (/\b(dien thoai|smartphone|phone)\b/i.test(normalized)) return { key: 'phone', label: 'điện thoại' };
  if (/\b(camera|may anh|dslr|mirrorless)\b/i.test(normalized)) return { key: 'camera', label: 'máy ảnh/camera' };
  return null;
}

function compatibilityMentionedInProduct(product = {}, target = null) {
  if (!target) return false;
  const text = normalize(`${product.name || product.title || ''} ${product.description || ''} ${product.tags || ''} ${product.category || ''}`);
  const patterns = {
    laptop: /\b(laptop|may tinh|pc|windows|macbook|mac|usb-a|usb a)\b/i,
    iphone: /\b(iphone|ios|lightning|magsafe)\b/i,
    android: /\b(android|type c|type-c|usb c|usb-c)\b/i,
    phone: /\b(dien thoai|smartphone|phone|iphone|android)\b/i,
    camera: /\b(camera|may anh|dslr|mirrorless|gopro|action camera)\b/i
  };
  return patterns[target.key]?.test(text) || false;
}

function productCompatibilityHints(product = {}) {
  const text = normalize(`${product.name || product.title || ''} ${product.description || ''} ${product.tags || ''} ${product.category || ''}`);
  const hints = [];
  if (/\b(laptop|may tinh|pc|windows|macbook|mac|usb-a|usb a)\b/i.test(text)) hints.push('laptop/máy tính');
  if (/\b(iphone|ios|lightning|magsafe)\b/i.test(text)) hints.push('iPhone');
  if (/\b(android|type c|type-c|usb c|usb-c)\b/i.test(text)) hints.push('Android/USB-C');
  if (/\b(dien thoai|smartphone|phone)\b/i.test(text)) hints.push('điện thoại');
  if (/\b(camera|may anh|dslr|mirrorless|gopro|action camera)\b/i.test(text)) hints.push('máy ảnh/camera');
  return [...new Set(hints)].slice(0, 4);
}

function requestedConnectorLabels(text = '') {
  const normalized = normalize(text);
  const connectors = [];
  if (/\b(usb c|usb-c|type c|type-c)\b/i.test(normalized)) connectors.push({ label: 'USB-C', pattern: /\b(usb c|usb-c|type c|type-c)\b/i });
  if (/\b(usb a|usb-a)\b/i.test(normalized)) connectors.push({ label: 'USB-A', pattern: /\b(usb a|usb-a)\b/i });
  if (/\b(lightning)\b/i.test(normalized)) connectors.push({ label: 'Lightning', pattern: /\b(lightning)\b/i });
  if (/\b(xlr)\b/i.test(normalized)) connectors.push({ label: 'XLR', pattern: /\b(xlr)\b/i });
  if (/\b(3 5mm|3\.5mm|jack 3 5)\b/i.test(normalized)) connectors.push({ label: '3.5 mm', pattern: /\b(3 5mm|3\.5mm|jack 3 5)\b/i });
  return connectors;
}

function buildCompatibilityEvidenceReply(products, userText, lang = 'vi') {
  if (!isCompatibilityFollowUp(userText)) return null;
  const product = products?.[0];
  const name = productDisplayName(product, '');
  const target = compatibilityTargetFromText(userText);
  if (!product || !name || !target) return null;
  const url = product.url || product.link || product.product_url || '';
  const connectors = requestedConnectorLabels(userText);
  const evidenceText = normalize(`${product.name || product.title || ''} ${product.description || ''} ${product.tags || ''} ${product.category || ''}`);
  const connectorEvidence = connectors.length > 0 && connectors.every(connector => connector.pattern.test(evidenceText));
  const supported = connectors.length ? connectorEvidence : compatibilityMentionedInProduct(product, target);
  const hints = productCompatibilityHints(product).filter(hint => hint !== target.label);
  const hintText = hints.length ? ` Catalog \u0111ang ghi/nh\u1eafc t\u1edbi: ${hints.join(', ')}.` : '';
  const connectorText = connectors.map(connector => connector.label).join(' \u2192 ');

  if (lang === 'en') {
    return supported
      ? `Yes, the catalog indicates ${name} supports ${connectorText || target.label}.${url ? `\nProduct link: ${url}` : ''}`
      : `I have not found confirmed ${connectorText || target.label} compatibility for ${name} in the catalog.${hintText}${url ? `\nProduct link: ${url}` : ''}`;
  }
  if (lang === 'zh') {
    return supported
      ? `\u53ef\u4ee5\uff0c\u76ee\u5f55\u4fe1\u606f\u663e\u793a ${name} \u652f\u6301 ${connectorText || target.label}\u3002${url ? `\n\u4ea7\u54c1\u94fe\u63a5: ${url}` : ''}`
      : `\u6211\u5728\u76ee\u5f55\u4e2d\u8fd8\u6ca1\u6709\u627e\u5230 ${name} \u652f\u6301 ${connectorText || target.label} \u7684\u786e\u8ba4\u4fe1\u606f\u3002${hintText}${url ? `\n\u4ea7\u54c1\u94fe\u63a5: ${url}` : ''}`;
  }
  return supported
    ? `D\u1ea1 c\u00f3 \u1ea1, catalog \u0111ang ghi ${name} h\u1ed7 tr\u1ee3 k\u1ebft n\u1ed1i ${connectorText || target.label}.${url ? `\nLink s\u1ea3n ph\u1ea9m: ${url}` : ''}`
    : `D\u1ea1, v\u1edbi ${name}, em ch\u01b0a th\u1ea5y catalog x\u00e1c nh\u1eadn k\u1ebft n\u1ed1i ${connectorText || target.label}.${hintText}${url ? `\nLink s\u1ea3n ph\u1ea9m: ${url}` : ''}`;
}

function buildProductSpecsEvidenceReply(products, userText, lang = 'vi') {
  const product = products?.[0];
  const name = productDisplayName(product, '');
  if (!product || !name) return null;
  const facts = extractCatalogSpecFacts(product, userText);
  if (!facts.length) return null;

  const url = product.url || product.link || product.product_url || '';
  if (lang === 'en') {
    const rows = facts.map(fact => (fact.value ? `- ${fact.label}: ${fact.value}` : `- ${fact.label}`)).join('\n');
    return `I found these details in the catalog for ${name}:\n\n${rows}${url ? `\n\nProduct link: ${url}` : ''}`;
  }
  if (lang === 'zh') {
    const rows = facts.map(fact => (fact.value ? `- ${fact.label}: ${fact.value}` : `- ${fact.label}`)).join('\n');
    return `${name} \u7684\u76ee\u5f55\u4fe1\u606f\uff1a\n\n${rows}${url ? `\n\n\u4ea7\u54c1\u94fe\u63a5: ${url}` : ''}`;
  }

  const rows = facts.map(fact => (fact.value ? `- ${fact.label}: ${fact.value}` : `- ${fact.label}`)).join('\n');
  return `D\u1ea1, trong catalog c\u1ee7a ${name} c\u00f3 c\u00e1c th\u00f4ng tin sau:\n\n${rows}${url ? `\n\nLink s\u1ea3n ph\u1ea9m: ${url}` : ''}`;
}

function isComparisonQuestion(userText = '') {
  const raw = String(userText || '');
  const normalized = normalize(raw);
  return /\b(so sanh|compare|comparison|different|khac nhau|khac giua|nen chon|nen lay|nen dung|nen mua|nen chon mau nao|mau nao tot hon|loai nao tot hon|con so voi|vs|better|which one|which is better|a hay b|b hay a|hon mau nao|tot hon)\b/i.test(normalized)
    || /\b(so\s*sanh|compare\s+with)\b/i.test(raw);
}

function isSubjectiveAssessmentQuestion(userText = '') {
  const raw = String(userText || '');
  const normalized = normalize(raw);
  return /\b(on khong|nghe on|co on khong|co tot khong|tot khong|co ben khong|co dang mua khong|dang mua khong|co dang tien khong|dang tien khong|co hop khong|hop khong|phu hop khong|chat luong|review|danh gia|cam tinh|cam nhan|xai on|dung on|co nen mua|nen mua khong|nen chon khong|dung duoc khong|co ok khong|co on khong|co hay khong)\b/i.test(normalized)
    || /\b(nghe ổn|đáng mua|đáng tiền|bền không|tốt không|ổn không|phù hợp không|nên mua|nên chọn|review|đánh giá|cảm tính|chất lượng|có bền|có tốt)\b/i.test(raw);
}

function productIdentityKey(product = {}) {
  return normalize([
    product.sku || '',
    product.url || product.link || product.product_url || '',
    product.name || product.title || ''
  ].join(' '));
}

function productUrlHost(product = {}) {
  const rawUrl = product.url || product.link || product.product_url || '';
  try {
    return new URL(String(rawUrl || '').trim()).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return '';
  }
}

function allowedWebsiteHostsForSource(sourceKey = '') {
  const normalized = String(sourceKey || '').trim().toLowerCase();
  if (normalized === 'website/newlite') return ['newlite.vn'];
  if (normalized === 'website/kingcom') return ['store.kingcom.com.vn', 'kingcom.com.vn'];
  return [];
}

function productMatchesSourceScope(product = {}, sourceKey = '') {
  const allowedHosts = allowedWebsiteHostsForSource(sourceKey);
  if (!allowedHosts.length) return true;
  const host = productUrlHost(product);
  if (!host) return true;
  return allowedHosts.some(allowed => host === allowed || host.endsWith(`.${allowed}`));
}

function addUniqueProduct(target, product, seen = new Set()) {
  if (!product || typeof product !== 'object') return;
  const key = productIdentityKey(product);
  if (!key || seen.has(key)) return;
  seen.add(key);
  target.push(product);
}

function catalogMatchProducts(query = '', sourceKey = '') {
  const catalog = loadProducts({ sourceKey });
  if (!Array.isArray(catalog) || !catalog.length) return [];
  const normalizedQuery = normalize(query);
  if (!normalizedQuery) return [];
  const tokens = queryWords(query)
    .filter(token => token.length >= 3 || /[a-z]+\d|\d+[a-z]+/i.test(token));
  const identityTokens = tokens.filter(token => /[a-z]+\d|\d+[a-z]+/i.test(token) || token.length >= 4);
  const scored = catalog.map(product => {
    const haystack = normalize([
      product.sku || '',
      product.name || '',
      product.title || '',
      product.description || '',
      product.content || '',
      product.details || '',
      product.tags || ''
    ].join(' '));
    let score = 0;
    const sku = normalize(product.sku || '');
    const name = normalize(product.name || product.title || '');
    if (sku && (normalizedQuery === sku || normalizedQuery.split(/\s+/).includes(sku))) score += 120;
    if (name && normalizedQuery.includes(name)) score += 100;
    if (name && name.includes(normalizedQuery) && normalizedQuery.length >= 4) score += 70;
    for (const token of identityTokens) {
      if (haystack.includes(token)) score += token.length >= 5 ? 24 : 12;
    }
    if (identityTokens.length >= 2) {
      const matched = identityTokens.filter(token => haystack.includes(token)).length;
      score += matched * 8;
    }
    return score > 0 ? { product, score } : null;
  }).filter(Boolean);
  return scored.sort((a, b) => b.score - a.score).slice(0, 4).map(item => item.product);
}

// Sizes and ratings such as 80cm, 5w, 2500k or 10000mah are not model codes.
const MEASUREMENT_TOKEN = /^\d+(?:[.,]\d+)?(cm|mm|m|km|inch|in|w|kw|v|mah|ah|k|kg|g|gb|tb|mb|hz|khz|fps|p|l|ml|h|s|x)$/i;

// A model code must match a whole word: "80cm" must not match inside "180cm".
function identityHasToken(identity = '', variant = '') {
  if (!identity || !variant) return false;
  const escaped = variant.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^a-z0-9])${escaped}($|[^a-z0-9])`, 'i').test(identity);
}

function extractModelTokens(text = '') {
  return [...new Set(
    queryWords(text)
      .filter(token => /[a-z]+\d|\d+[a-z]+/i.test(token) && !MEASUREMENT_TOKEN.test(token) && !isQuantityToken(token))
      .map(token => token.toLowerCase())
  )];
}

// Model codes the customer named: in their own words, or the model read off their photo
// ("Model: FS-300B"). Other text on the photo is too noisy to count.
function requestedModelTokens(userText = '') {
  const raw = String(userText || '');
  const imageModel = (raw.match(/\bModel:\s*([^\]\n]+?)(?:\.\s|\.?\]|\n|$)/i) || [])[1] || '';
  return [...new Set([
    ...extractModelTokens(stripInternalAnalysis(raw)),
    ...(/^(unknown|n\/a|none|khong ro)$/i.test(imageModel.trim()) ? [] : extractModelTokens(imageModel))
  ])];
}

// True when no model was named, or the product carries one of the named models.
function productMatchesRequestedModel(product, tokens = []) {
  if (!tokens.length) return true;
  return Boolean(product) && tokens.some(token => productMatchesModelToken(product, token));
}

function modelTokenVariants(token = '') {
  const normalized = String(token || '').toLowerCase().trim();
  if (!normalized) return [];
  const variants = [normalized];
  const hyphenated = normalized.replace(/^([a-z]+)(\d+[a-z0-9]*)$/i, '$1-$2');
  const spaced = normalized.replace(/^([a-z]+)-?(\d+[a-z0-9]*)$/i, '$1 $2');
  if (hyphenated && !variants.includes(hyphenated)) variants.push(hyphenated);
  if (spaced && !variants.includes(spaced)) variants.push(spaced);
  return variants;
}

function findExactProductMatch(token = '', sourceKey = '') {
  const catalog = loadProducts({ sourceKey });
  if (!Array.isArray(catalog) || !catalog.length) return null;
  const variants = modelTokenVariants(token);
  if (!variants.length) return null;
  return catalog.find(product => {
    const identity = normalize([
      product.sku || '',
      product.vendor || product.brand || '',
      product.name || '',
      product.title || '',
      product.url || product.link || product.product_url || ''
    ].join(' '));
    return variants.some(variant => identityHasToken(identity, variant));
  }) || null;
}

function productMatchesModelToken(product = {}, token = '') {
  const identity = productIdentityKey(product);
  if (!identity) return false;
  return modelTokenVariants(token).some(variant => identityHasToken(identity, variant));
}

function resolveOpinionProducts({
  userText = '',
  products = [],
  conversationContext = {},
  sourceKey = ''
} = {}) {
  const resolved = [];
  const seen = new Set();
  const sourceScoped = Boolean(String(sourceKey || '').trim());
  const add = product => {
    if (!productMatchesSourceScope(product, sourceKey)) return;
    addUniqueProduct(resolved, product, seen);
  };
  const refs = [
    userText,
    conversationContext?.current_product_name,
    conversationContext?.current_product_sku,
    conversationContext?.current_product_url,
    conversationContext?.last_explicit_product?.current_product_name,
    conversationContext?.previous_product_name,
    conversationContext?.previous_product_sku,
    conversationContext?.previous_product_url,
    conversationContext?.customer_intent?.product,
    conversationContext?.customer_intent?.product_sku,
    conversationContext?.customer_intent?.product_url
  ].filter(Boolean);

  const modelTokens = [];
  for (const ref of refs) {
    for (const token of extractModelTokens(ref)) {
      if (!modelTokens.includes(token)) modelTokens.push(token);
    }
  }
  // Two pages can share a SKU (Meet Flip is also a variant of the Meet 2 page), so a SKU from
  // the conversation is looked up with the page it came from.
  const contextPage = token => {
    const url = [
      [conversationContext?.current_product_sku, conversationContext?.current_product_url],
      [conversationContext?.previous_product_sku, conversationContext?.previous_product_url],
      [conversationContext?.customer_intent?.product_sku, conversationContext?.customer_intent?.product_url]
    ].find(([sku, link]) => link && normalize(sku || '') === token)?.[1];
    if (!url || extractModelTokens(userText).includes(token)) return null;
    const page = String(url).split('?')[0].replace(/\/+$/, '');
    return loadProducts({ sourceKey }).find(product => String(product.url || product.link || product.product_url || '').replace(/\/+$/, '') === page) || null;
  };
  // Codes the message names come first; "150c" is in several names, so the page that also
  // matches the other words ("alien 150c") is taken.
  const userTokens = extractModelTokens(userText);
  const userMatches = userTokens.length ? searchProducts(userText, 5, { sourceKey }) : [];
  const userPage = token => (userTokens.includes(token)
    ? userMatches.find(product => productMatchesModelToken(product, token))
    : null);
  if (!userTokens.length && conversationContext?.current_product_sku) {
    // The message names a product without a code ("xpro 5"): it is the conversation's product,
    // not whatever shares a code with its name ("2.4GHz").
    const current = contextPage(normalize(conversationContext.current_product_sku));
    if (current) add(current);
  }
  for (const token of modelTokens) {
    if (!userTokens.length && resolved.length && !isComparisonQuestion(userText)) break;
    const candidates = [];
    const exactSourceMatch = userPage(token) || contextPage(token) || findExactProductMatch(token, sourceKey);
    if (exactSourceMatch) {
      add(exactSourceMatch);
      if (resolved.length >= 2) break;
      continue;
    }
    for (const variant of modelTokenVariants(token)) {
      for (const product of catalogMatchProducts(variant, sourceKey)) {
        if (!candidates.some(existing => productIdentityKey(existing) === productIdentityKey(product))) {
          candidates.push(product);
        }
      }
      if (!sourceScoped) {
        for (const product of catalogMatchProducts(variant, '')) {
          if (!candidates.some(existing => productIdentityKey(existing) === productIdentityKey(product))) {
            candidates.push(product);
          }
        }
      }
    }
    const exact = candidates.find(product => {
      const identity = productIdentityKey(product);
      return modelTokenVariants(token).some(variant => identityHasToken(identity, variant));
    });
    if (exact) {
      add(exact);
    }
    if (resolved.length >= 2) break;
  }

  const userModelTokens = extractModelTokens(userText);
  if (userModelTokens.length) {
    const matchedUserTokens = userModelTokens.filter(token =>
      resolved.some(product => productMatchesModelToken(product, token))
    );
    const expectedMatches = isComparisonQuestion(userText)
      ? Math.min(userModelTokens.length, 2)
      : 1;
    if (matchedUserTokens.length < expectedMatches) {
      return resolved;
    }
  }

  for (const ref of refs) {
    const explicit = findExplicitProduct(ref, sourceKey);
    if (explicit?.product && explicit.confidence >= 0.35) add(explicit.product);
    for (const product of explicit?.products || []) add(product);
    if (resolved.length < 2) {
      for (const product of catalogMatchProducts(ref, sourceKey)) add(product);
    }
    if (resolved.length >= 2) break;
  }

  for (const product of products || []) {
    add(product);
    if (resolved.length >= 3) break;
  }

  return resolved;
}

function productComparisonHighlights(product = {}, userText = '') {
  const facts = extractCatalogSpecFacts(product, userText);
  if (facts.length) {
    // Rows of a flattened spec table carry label and value together ("Kết nối Không dây 2.4GHz").
    return facts.slice(0, 3).map(fact => (fact.value ? `${fact.label}: ${fact.value}` : fact.label)).join('; ');
  }
  // No specification table: the first 220 characters of the description were pasted here,
  // cut mid-word ("khả năng cắm là c"). Leave it out instead.
  return '';
}

function subjectiveNeedHint(userText = '') {
  const normalized = normalize(userText);
  if (/\b(livestream|stream|podcast|ghi am|thu am|gaming|game|video call)\b/i.test(normalized)) return 'livestream / thu âm / gaming';
  if (/\b(quay|chup|vlog|content|camera|may anh|dien thoai)\b/i.test(normalized)) return 'quay chụp / sáng tạo nội dung';
  if (/\b(iphone|android|magsafe|smartphone|phone|dien thoai)\b/i.test(normalized)) return 'điện thoại';
  if (/\b(laptop|may tinh|pc)\b/i.test(normalized)) return 'laptop / máy tính';
  return '';
}

function buildComparisonReply(products, userText, lang = 'vi', customerBrand = 'KingCom') {
  const items = (products || []).slice(0, 2).filter(Boolean);
  if (items.length < 2) return null;
  const rows = items.map((product, index) => {
    const name = productDisplayName(product, `Sản phẩm ${index + 1}`);
    const price = formatPrice(product._price || product.price || product.compare_at_price || product.gia || '');
    const url = product.url || product.link || product.product_url || '';
    const highlights = productComparisonHighlights(product, userText);
    return {
      name,
      price,
      url,
      highlights
    };
  });
  // A comparison without catalog specs for both products is only two prices; the model
  // compares them from the descriptions instead.
  if (rows.some(row => !row.highlights)) return null;

  const formatRow = (row, index) => {
    const lines = [
      `${index + 1}. ${row.name}`,
      `Giá: ${row.price}`
    ];
    if (row.highlights) lines.push(`Thông số nổi bật: ${row.highlights}`);
    if (row.url) lines.push(`Link: ${row.url}`);
    return lines.join('\n');
  };

  if (lang === 'en') {
    const enRows = rows.map((row, index) => {
      const lines = [
        `${index + 1}. ${row.name}`,
        `Price: ${row.price}`
      ];
      if (row.highlights) lines.push(`Key details: ${row.highlights}`);
      if (row.url) lines.push(`Link: ${row.url}`);
      return lines.join('\n');
    }).join('\n\n');
    return `Here is a quick comparison based on the catalog information:\n\n${enRows}\n\nIf you want, I can compare them again by the criteria you care about most, such as price, compatibility, size, or battery life.`;
  }

  if (lang === 'zh') {
    const zhRows = rows.map((row, index) => {
      const lines = [
        `${index + 1}. ${row.name}`,
        `价格: ${row.price}`
      ];
      if (row.highlights) lines.push(`重点信息: ${row.highlights}`);
      if (row.url) lines.push(`链接: ${row.url}`);
      return lines.join('\n');
    }).join('\n\n');
    return `我先根据目录信息帮您简单对比：\n\n${zhRows}\n\n如果您愿意，我也可以按您最在意的标准继续对比，比如价格、兼容性、尺寸或续航。`;
  }

  return `Dạ, em so sánh nhanh theo thông số catalog của 2 mẫu này:\n\n${rows.map(formatRow).join('\n\n')}\n\nNếu anh/chị muốn, em có thể so thêm theo tiêu chí ưu tiên như giá, tương thích, kích thước hoặc pin để chốt nhanh hơn ạ.`;
}

function buildSubjectiveAssessmentReply(product, userText, lang = 'vi', customerBrand = 'KingCom') {
  const name = productDisplayName(product, '');
  if (!name) return null;
  const price = formatPrice(product._price || product.price || product.compare_at_price || product.gia || '');
  const highlights = productComparisonHighlights(product, userText);
  const hint = subjectiveNeedHint(userText);

  if (lang === 'en') {
    const intro = hint
      ? `Based on the catalog, ${name} looks suitable for ${hint}.`
      : `Based on the catalog, ${name} looks like a reasonable choice.`;
    const detail = highlights ? ` Key details: ${highlights}.` : '';
    return `${intro}${detail} Price: ${price}.${hint ? '' : ' If you want, send me your use case and I will judge it more closely.'}`;
  }

  if (lang === 'zh') {
    const intro = hint
      ? `根据目录信息，${name} 适合 ${hint}。`
      : `根据目录信息，${name} 是一个比较稳妥的选择。`;
    const detail = highlights ? ` 重点信息：${highlights}。` : '';
    return `${intro}${detail} 价格：${price}。${hint ? '' : ' 如果您愿意，也可以告诉我使用场景，我再帮您判断得更准一些。'}`;
  }

  const intro = hint
    ? `Dạ, theo thông số catalog thì ${name} khá phù hợp cho nhu cầu ${hint} ạ.`
    : `Dạ, theo thông số catalog thì ${name} là một lựa chọn khá ổn ạ.`;
  const detail = highlights ? ` Điểm em dựa vào là: ${highlights}.` : '';
  const caution = ' Phần cảm nhận thực tế như độ bền lâu dài hoặc trải nghiệm dùng thực tế thì em chỉ dám kết luận trong phạm vi dữ liệu catalog.';
  const followUp = hint
    ? ''
    : ' Nếu anh/chị muốn, em có thể so thêm với một mẫu khác theo tiêu chí mình quan tâm nhất ạ.';
  return `${intro}${detail} Giá hiện tại: ${price}.${caution}${followUp}`;
}

function unmatchedUserModelTokens(userText = '', products = []) {
  const tokens = extractModelTokens(userText);
  if (!tokens.length) return [];
  return tokens.filter(token => !(products || []).some(product => productMatchesModelToken(product, token)));
}

function modelTokenLabel(token = '') {
  return String(token || '').trim().toUpperCase();
}

function buildOpinionReply({
  userText = '',
  products = [],
  conversationContext = {},
  sourceKey = '',
  lang = 'vi',
  customerBrand = 'KingCom'
} = {}) {
  const explicit = findExplicitProduct(userText, sourceKey);
  const hasProductAnchor = Boolean(
    conversationContext?.current_product_name
    || conversationContext?.current_product_sku
    || conversationContext?.requested_category
    || conversationContext?.customer_intent?.product
    || conversationContext?.customer_intent?.product_sku
    || conversationContext?.customer_intent?.brand
    || explicit?.product
  );
  if (!hasProductAnchor) {
    return {
      reply: lang === 'en'
        ? 'Could you please share the exact product name, model, or product group? Then I can compare or assess it based on the catalog.'
        : lang === 'zh'
          ? '请您提供具体的产品名称、型号或产品类别，我就可以根据目录帮您对比或判断。'
          : 'Dạ anh/chị cho em xin đúng tên sản phẩm, model hoặc nhóm sản phẩm, rồi em sẽ so sánh / đánh giá dựa trên catalog cho sát hơn ạ.',
      aiSource: 'rule_subjective_clarification',
      ragProducts: []
    };
  }

  const opinionProducts = resolveOpinionProducts({
    userText,
    products,
    conversationContext,
    sourceKey
  }).map(product => applyAskedVariant(product, userText));
  const comparisonQuestion = isComparisonQuestion(userText);
  const subjectiveQuestion = isSubjectiveAssessmentQuestion(userText);

  if (comparisonQuestion) {
    const comparisonProducts = opinionProducts.slice(0, 2);
    if (comparisonProducts.length >= 2) {
      return {
        reply: buildComparisonReply(comparisonProducts, userText, lang, customerBrand),
        aiSource: 'direct_catalog_comparison',
        ragProducts: comparisonProducts
      };
    }
    const fallbackProduct = comparisonProducts[0] || products?.[0] || null;
    const productName = productDisplayName(fallbackProduct || {}, '');
    const missingModels = unmatchedUserModelTokens(userText, comparisonProducts);
    const missingLabel = missingModels.map(modelTokenLabel).join(', ');
    if (missingLabel && lang !== 'zh') {
      return {
        reply: lang === 'en'
          ? `I can compare based on the current catalog, but I do not have enough data for ${missingLabel} in this source yet. Please send another model available on ${customerBrand}, or update the catalog for that product.`
          : `Dạ em có thể so sánh theo catalog ${customerBrand}, nhưng hiện em chưa có đủ dữ liệu cho ${missingLabel} trong nguồn đang chat. ${productName ? `Em mới tìm thấy ${productName}. ` : ''}Anh/chị gửi giúp em model khác đang có trên ${customerBrand}, hoặc cập nhật catalog sản phẩm đó để em so sánh chuẩn hơn ạ.`,
        aiSource: 'rule_comparison_clarification',
        ragProducts: comparisonProducts.length ? comparisonProducts : []
      };
    }
    const clarification = lang === 'en'
      ? `I can compare them, but I still need the exact second model. Please send the other product name or model so I can compare based on the catalog.`
      : lang === 'zh'
        ? `我可以帮您对比，但还需要第二个具体型号。请您再发一个产品名称或型号，我就能按目录信息对比给您。`
        : productName
          ? `Dạ em có thể so sánh, nhưng em vẫn cần thêm model còn lại để đối chiếu cho đúng catalog. Anh/chị gửi giúp em sản phẩm thứ hai hoặc tiêu chí mình muốn so sánh ạ.`
          : 'Dạ em có thể so sánh, nhưng anh/chị gửi giúp em đúng 2 model cần đối chiếu để em trả lời theo catalog cho chuẩn ạ.';
    return {
      reply: clarification,
      aiSource: 'rule_comparison_clarification',
      ragProducts: comparisonProducts.length ? comparisonProducts : []
    };
  }

  if (subjectiveQuestion) {
    const product = opinionProducts[0] || products?.[0] || null;
    if (product) {
      return {
        reply: buildSubjectiveAssessmentReply(product, userText, lang, customerBrand),
        aiSource: 'direct_catalog_subjective_assessment',
        ragProducts: [product]
      };
    }
    const missingModels = unmatchedUserModelTokens(userText, []);
    const missingLabel = missingModels.map(modelTokenLabel).join(', ');
    if (missingLabel && lang !== 'zh') {
      return {
        reply: lang === 'en'
          ? `I can assess products based on the current catalog, but I cannot find ${missingLabel} in ${customerBrand}'s active catalog yet. Please send another available model or update the product data first.`
          : `Dạ em có thể đánh giá theo catalog, nhưng hiện em chưa tìm thấy ${missingLabel} trong catalog ${customerBrand} của nguồn đang chat. Anh/chị gửi giúp em model khác đang có trên ${customerBrand}, hoặc cập nhật dữ liệu sản phẩm đó để em tư vấn chính xác hơn ạ.`,
        aiSource: 'rule_subjective_clarification',
        ragProducts: []
      };
    }
    return {
      reply: lang === 'en'
        ? 'I can help assess it based on the catalog, but I still need the exact product name or model.'
        : lang === 'zh'
          ? '我可以根据目录帮您判断，不过我还需要您提供具体的产品名称或型号。'
          : 'Dạ em có thể đánh giá theo catalog, nhưng anh/chị cho em xin đúng tên sản phẩm hoặc model cụ thể để em trả lời sát hơn ạ.',
      aiSource: 'rule_subjective_clarification',
      ragProducts: []
    };
  }

  return null;
}

function historyBeforeCurrentMessage(history = [], userText = '') {
  const rows = [...(history || [])];
  const last = rows[rows.length - 1];
  if (
    last?.sender_type === 'customer'
    && normalize(last.text) === normalize(userText)
  ) {
    rows.pop();
  }
  return rows;
}

const PRODUCT_CONTEXT_WORDS = new Set([
  'thong', 'so', 'ky', 'thuat', 'cau', 'hinh', 'chi', 'tiet',
  'cao', 'toi', 'da', 'bao', 'nhieu', 'chieu', 'dai', 'rong', 'nang',
  'kich', 'thuoc', 'trong', 'luong', 'pin', 'luc', 'hut', 'tai',
  'cach', 'su', 'dung', 'huong', 'dan', 'ket', 'noi', 'cai', 'dat',
  'gui', 'truc', 'tiep', 'qua', 'day', 'cho', 'xem', 'nhe', 'nha', 'giup',
  'san', 'pham', 'mau', 'may', 'nay', 'do', 'vua', 'noi', 'cua', 'gi',
  'anh', 'chi', 'em', 'minh', 'toi', 'ban', 'ben', 'shop', 'co', 'con', 'hang', 'khong',
  'can', 'muon', 'mua', 'tim', 'hieu', 'hoi', 've', 'do', 'you', 'sell',
  'technical', 'specification', 'specifications', 'spec', 'specs',
  'how', 'use', 'using', 'guide', 'instructions', 'setup', 'install',
  'this', 'that', 'it', 'product', 'model', 'remote', 'kem', 'theo', 'phu', 'kien'
]);

function productIdentityWords(text) {
  return queryWords(text).filter(word => !PRODUCT_CONTEXT_WORDS.has(word));
}

function hasExplicitProductReference(text) {
  const raw = String(text || '');
  if (/https?:\/\/\S+\/products?\//i.test(raw)) return true;
  return productIdentityWords(raw).length > 0;
}

function latestExplicitProductMessage(history = [], userText = '') {
  return [...historyBeforeCurrentMessage(history, userText)]
    .reverse()
    .find(message => (
      message.sender_type === 'customer'
      && hasExplicitProductReference(message.text)
    ));
}

function isProductSpecsFollowUp(userText, history = []) {
  const normalized = normalize(userText);
  const asksToShowHere = /\b(gui qua day|gui truc tiep|truc tiep qua day|cho xem|cho minh xem|noi chi tiet|gui chi tiet)\b/i.test(normalized);
  if (!asksToShowHere) return false;
  return historyBeforeCurrentMessage(history, userText)
    .slice(-6)
    .some(message => isDirectProductSpecsQuery(message.text));
}

function isProductSpecsRequest(userText, history = []) {
  return isDirectProductSpecsQuery(userText) || isProductSpecsFollowUp(userText, history);
}

const STORE_HOURS_QUESTION = /\b(mo cua|dong cua|gio lam viec|nghi trua|(opening|business|working|store|shop|your) hours)\b|\b(what time|when (do|does|is|are|will)|how late)\b.*\b(open|opens|opening|close|closes|closing)\b/;
// "thời gian làm việc" / "lịch làm việc" / "làm việc đến mấy giờ" ask about the shop's hours,
// but "thời gian làm việc của pin/đèn" asks how long a device runs, which is a product question.
const STORE_WORK_SCHEDULE_QUESTION = /\b(thoi gian lam viec|lich lam viec|lam viec (tu |den )?may gio|(thu \d|thu bay|chu nhat|ngay le|le tet|cuoi tuan)\b.*\blam viec)\b/;
// "Nay CN shop có bán hàng hông" / "thứ 7 có mở không" ask whether the shop is open that day,
// not whether it sells a product.
const STORE_DAY_OPEN_QUESTION = /\b(cn|chu nhat|thu bay|t7|cuoi tuan|ngay le|le tet)\b.*\b(ban hang|mo|lam|nghi|off)\b|\b(shop|cua hang)\b.*\b(con|co) mo (khong|ko|hong|hok|ban)\b/;
const DEVICE_RUNTIME_WORDS = /\b(pin|battery|sac|den (led|flash|video|quay|chieu|nay|do)|mic|micro|camera|tripod|gimbal|man hinh|san pham|lien tuc)\b/;

function isStoreHoursQuestion(normalizedText) {
  return STORE_HOURS_QUESTION.test(normalizedText)
    || ((STORE_WORK_SCHEDULE_QUESTION.test(normalizedText) || STORE_DAY_OPEN_QUESTION.test(normalizedText))
      && !DEVICE_RUNTIME_WORDS.test(normalizedText));
}

// Also covers store hours: not a product question, so the model answers from the FAQ
// without product retrieval, clarifying questions or product links.
// A question that matches an approved service entry (service_faq.md) gets that answer instead
// of the general policy section or the canned after-sale line. The policy section is sent
// along so conditions and numbers stay those of policies.md.
// A standard answer still needs staff when it promises them, or when the customer is chasing an invoice.
function faqFollowUp(userText, reply) {
  const plain = normalize(userText);
  const chasing = /\b(?:hoa don|vat)\b/.test(plain) && /\bchua (?:nhan|gui|xuat|thay|co|duoc)\b/.test(plain);
  if (chasing) return { needed: true, replyComplete: true, reason: 'Khách chưa nhận được hóa đơn' };
  return promisesStaff(reply) ? { needed: true, replyComplete: true, reason: 'Đã hẹn khách là nhân viên kiểm tra và phản hồi' } : null;
}

async function composeServiceFaqReply({ userText, history, sourceKey, customerBrand, entry }) {
  const topic = detectPolicyTopic(userText);
  const section = topic ? policySectionText(sourceKey, topic.id) : '';
  const orderHandoff = orderSupportHandoff(userText);
  const handoff = orderHandoff || (entry.staff
    ? { needed: true, reason: `Khách cần hỗ trợ: ${entry.question}` }
    : { needed: false });
  const result = await composePolicyReply({
    userText,
    history,
    lang: 'vi',
    sourceKey,
    customerBrand,
    policy: {
      topic: 'service_faq',
      reply: `Câu trả lời mẫu:\n${faqText([entry])}${section ? `\n\nChính sách liên quan (chỉ để giữ đúng điều kiện và con số; nếu khác câu mẫu thì theo chính sách, còn lại trả lời theo câu mẫu):\n${section}` : ''}`,
      handoff: { needed: false }
    }
  });
  return {
    ...result,
    reply: result.aiUsed ? result.reply : `Dạ, ${entry.answer.replace(/^Dạ,?\s*/, '')}`,
    aiSource: result.aiUsed ? 'provider_service_faq' : 'rule_service_faq',
    handoff: handoff.needed || ragEngine() !== 'v2' ? handoff : faqFollowUp(userText, result.reply) || handoff
  };
}

function isCommercialPolicyQuestion(userText, intent) {
  const raw = String(userText || '');
  return Boolean(detectPolicyTopic(raw, intent))
    || /\b(chinh sach|loi san pham)\b/i.test(normalize(raw))
    || isStoreHoursQuestion(normalize(raw))
    || /(保修|退换|发票|發票|增值税|政策)/.test(raw);
}

function pickRandomProducts(products, limit = 3) {
  const pool = [...(products || [])];
  for (let index = pool.length - 1; index > 0; index--) {
    const swapIndex = Math.floor(Math.random() * (index + 1));
    [pool[index], pool[swapIndex]] = [pool[swapIndex], pool[index]];
  }
  return pool.slice(0, limit);
}

function buildCatalogRecommendationReply(products, lang, scopeBrand = '') {
  const scope = String(scopeBrand || 'KingCom').trim();
  const rows = (products || []).map((product, index) => {
    const name = productDisplayName(product, `Sản phẩm ${index + 1}`);
    const rawPrice = product._price || product.price || product.compare_at_price || product.gia || '';
    const price = formatPrice(rawPrice);
    const url = product.url || product.link || product.product_url || '';
    if (lang === 'en') return `${index + 1}. ${name}\nPrice: ${price}${url ? `\nLink: ${url}` : ''}`;
    if (lang === 'zh') return `${index + 1}. ${name}\n价格: ${price}${url ? `\n链接: ${url}` : ''}`;
    return `${index + 1}. ${name}\nGiá: ${price}${url ? `\nLink: ${url}` : ''}`;
  }).join('\n\n');

  if (lang === 'en') {
    return `You can take a look at these ${scope} products that customers may be interested in:\n\n${rows}\n\nPlease tell me your intended use so I can suggest a more suitable model.`;
  }
  if (lang === 'zh') {
    return `您可以参考以下几款 ${scope} 产品：\n\n${rows}\n\n请告诉我您的使用需求，我可以为您推荐更合适的型号。`;
  }
  return `Dạ anh/chị có thể tham khảo một số mẫu ${scope} đang được khách quan tâm:\n\n${rows}\n\nAnh/chị đang cần sản phẩm cho nhu cầu nào để em gợi ý sát hơn ạ?`;
}

function categoryLabelFromProduct(product) {
  const name = normalize(product?.name || product?.title || '');
  if (/\b(intercom|xtalk|headset|talkback)\b/i.test(name)) return 'intercom/headset không dây';
  if (/\b(mic|micro|microphone|thu am|lavalier|wireless)\b/i.test(name)) return 'micro không dây/thu âm';
  if (/\b(xview|monitor|man hinh)\b/i.test(name)) return 'màn hình/monitor hỗ trợ quay';
  if (/\b(light|den|tally)\b/i.test(name)) return 'đèn/tally light';
  if (/\b(charging|battery|hub|box|case|carrying)\b/i.test(name)) return 'phụ kiện theo hệ sản phẩm';
  if (/\b(lens|ong kinh)\b/i.test(name)) return 'ống kính';
  if (/\b(adapter|mount|ngam|filter)\b/i.test(name)) return 'ngàm/filter/phụ kiện ống kính';
  return 'phụ kiện quay chụp';
}

function buildCatalogOverviewReply({ lang = 'vi', scopeBrand = '', products = [], sourceKey = '', customerBrand = 'KingCom' }) {
  const scope = String(scopeBrand || '').trim();
  const count = Array.isArray(products) ? products.length : 0;
  const categories = [...new Set((products || []).map(categoryLabelFromProduct).filter(Boolean))].slice(0, 6);
  const categoryText = categories.join(', ');
  const brand = scope || customerBrand;

  if (lang === 'en') {
    return `The current ${brand} catalog has ${count || 'several'} items${categoryText ? `, including ${categoryText}` : ''}. Please tell me your use case or the product type you need so I can suggest suitable models.`;
  }
  if (lang === 'zh') {
    return `目前 ${brand} 目录中有 ${count || '多款'} 款产品${categoryText ? `，包括 ${categoryText}` : ''}。请告诉我您的使用需求或想了解的产品类型，我会为您推荐合适的型号。`;
  }
  if (scope) {
    return `Dạ không phải chỉ có một mẫu đâu ạ. Fanpage này hiện tư vấn sản phẩm ${scope}; trong catalog hiện có ${count || 'nhiều'} sản phẩm ${scope}${categoryText ? `, gồm các nhóm như ${categoryText}` : ''}. Anh/chị đang cần dùng cho nhu cầu nào để em gợi ý đúng mẫu hơn ạ?`;
  }
  const intro = storeIntroText(sourceKey);
  const catalogLine = `catalog của ${customerBrand} hiện có ${count || 'nhiều'} sản phẩm${categoryText ? `, gồm các nhóm như ${categoryText}` : ''}.`;
  return `Dạ ${intro ? `${intro} Hiện ` : ''}${catalogLine} Anh/chị đang quan tâm nhóm sản phẩm nào để em tư vấn mẫu phù hợp ạ?`;
}

function isCatalogScopeQuestion(userText) {
  const normalized = normalize(userText);
  return /\b(chi ban moi|chi co moi|moi mat hang|moi san pham|ban nhung mat hang gi|ban nhung mat hang nao|ban mat hang gi|ban mat hang nao|dang ban nhung mat hang|dang ban mat hang|bay ban)\b/i.test(normalized);
}

function buildPolicyRuleReply(userText, lang, sourceKey = '', customerBrand = 'KingCom', intent = '') {
  return buildPolicyAnswer({ userText, intent, sourceKey, lang, customerBrand });
}

function storeIntroText(sourceKey = '') {
  return storeIntroLines(sourceKey).join(' ');
}

function storeIntroPromptLine(sourceKey = '') {
  const intro = storeIntroText(sourceKey);
  return intro
    ? `Giới thiệu cửa hàng (theo dữ liệu FAQ): ${intro}`
    : 'Giới thiệu cửa hàng: chưa có trong dữ liệu FAQ, chỉ nói theo catalog sản phẩm.';
}

function buildUnsupportedReply({ label = '', lang = 'vi', sourceKey = '', customerBrand = 'KingCom' } = {}) {
  if (lang === 'en') return `${customerBrand} currently does not sell ${label || 'that product'}. Please tell me which product you are looking for and I will check our catalog.`;
  if (lang === 'zh') return `目前 ${customerBrand} 暂未销售${label || '该产品'}。请告诉我您想找的产品，我会为您查询目录。`;
  const intro = storeIntroText(sourceKey);
  return `Dạ hiện ${customerBrand} chưa kinh doanh ${label || 'sản phẩm đó'} ạ.${intro ? ` ${intro}` : ''} Anh/chị cần em tư vấn sản phẩm nào ạ?`;
}

function buildStoreInfoReply({ sourceKey = '', lang = 'vi', userText = '' } = {}) {
  return buildStoreContactReply({ sourceKey, lang, userText });
}

function storeInfoResult(sourceKey = '', lang = 'vi', userText = '') {
  const hasContact = Boolean(getVerifiedContact(sourceKey));
  return {
    reply: buildStoreInfoReply({ sourceKey, lang, userText }),
    aiUsed: 0,
    aiError: false,
    aiSource: 'rule_source_store_info',
    ragProducts: [],
    handoff: hasContact
      ? { needed: false }
      : { needed: true, reason: 'FAQ chưa có thông tin liên hệ cửa hàng' }
  };
}

function buildProductGuidanceFallbackReply(products, lang = 'vi') {
  const name = productDisplayName(products?.[0], '');
  if (lang === 'en') {
    return name
      ? `I found the product ${name}, but I need KingCom staff to confirm the detailed usage instructions to avoid advising you incorrectly.`
      : 'Please share the exact product name or model so I can guide you more accurately.';
  }
  if (lang === 'zh') {
    return name
      ? `我已找到产品 ${name}，但为了避免提供错误的操作说明，需要由 KingCom 工作人员进一步确认。`
      : '请提供准确的产品名称或型号，以便我为您提供更合适的使用说明。';
  }
  return name
    ? `Dạ em đã xác định sản phẩm ${name}. Để tránh hướng dẫn sai chi tiết, em cần chuyển nhân viên KingCom kiểm tra thêm và hỗ trợ anh/chị chính xác hơn ạ.`
    : 'Dạ anh/chị cho em xin tên sản phẩm hoặc model cụ thể để em hướng dẫn chính xác hơn ạ.';
}

function buildProductSpecsFallbackReply(products, lang = 'vi') {
  const product = products?.[0];
  const name = productDisplayName(product, '');
  const description = String(product?.description || product?.content || product?.details || '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 1600);
  const url = product?.url || product?.link || product?.product_url || '';

  if (!name || !description) {
    if (lang === 'en') return 'I could not find detailed specifications for this product in the current catalog. Please share the exact model so our staff can check it.';
    if (lang === 'zh') return 'å½“å‰äº§å“ç›®å½•ä¸­æœªæ‰¾åˆ°è¯¥äº§å“çš„è¯¦ç»†è§„æ ¼ã€‚è¯·æä¾›å‡†ç¡®åž‹å·ï¼Œä»¥ä¾¿å·¥ä½œäººå‘˜è¿›ä¸€æ­¥ç¡®è®¤ã€‚';
    return 'D\u1ea1 em ch\u01b0a t\u00ecm th\u1ea5y th\u00f4ng s\u1ed1 chi ti\u1ebft c\u1ee7a s\u1ea3n ph\u1ea9m n\u00e0y trong catalog. Anh/ch\u1ecb cho em xin \u0111\u00fang model \u0111\u1ec3 nh\u00e2n vi\u00ean ki\u1ec3m tra th\u00eam \u1ea1.';
  }

  if (lang === 'en') return `Catalog information for ${name}:\n\n${description}${url ? `\n\nProduct link: ${url}` : ''}`;
  if (lang === 'zh') return `${name} çš„äº§å“ç›®å½•ä¿¡æ¯ï¼š\n\n${description}${url ? `\n\näº§å“é“¾æŽ¥ï¼š${url}` : ''}`;
  return `D\u1ea1, th\u00f4ng tin trong catalog c\u1ee7a ${name}:\n\n${description}${url ? `\n\nLink s\u1ea3n ph\u1ea9m: ${url}` : ''}`;
}

function fallbackReply(intent, userText, products) {
  const lang = detectMessageLanguage(userText);
  const english = lang === 'en';
  if (lang === 'zh') {
    if (intent === 'greeting') {
      return '您好！KingCom 可以协助您查询产品、报价、配送或保修信息。';
    }
    if (intent === 'human') {
      if (hasPhoneNumber(userText)) return '谢谢，我已收到您的电话号码，并会转交给 KingCom 员工跟进。';
      return '我已记录您需要人工协助。请留下电话号码，KingCom 员工会尽快联系您。';
    }
    if (products && products.length) {
      const rows = products.slice(0, 3).map((p, i) => {
        const name = p.name || p.title || `产品 ${i + 1}`;
        const price = formatPrice(p.price || p.compare_at_price || p.gia || '');
        const url = p.url || p.link || p.product_url || '';
        return `${i + 1}. ${name}\n价格: ${price}${url ? `\n链接: ${url}` : ''}`;
      }).join('\n\n');
      return `我在 KingCom 产品目录中找到以下相关产品：\n\n${rows}\n\n请告诉我您想了解哪一个型号，或留下电话号码，方便员工为您确认库存并协助下单。`;
    }
    return '请您提供更具体的产品名称、型号或使用需求，KingCom 会为您更准确地推荐。';
  }

  if (english) {
    if (intent === 'greeting') {
      return 'Hi! How can KingCom help you today?';
    }
    if (intent === 'human') {
      if (hasPhoneNumber(userText)) return 'Thank you, I have received your phone number. I will forward it to KingCom staff for follow-up.';
      return 'I have noted your request to speak with staff. Please share your phone number so KingCom staff can contact you soon.';
    }
    if (products && products.length) {
      const rows = products.slice(0, 3).map((p, i) => {
        const name = p.name || p.title || `Product ${i + 1}`;
        const priceNumber = parsePriceNumber(p.price || p.compare_at_price || p.gia || '');
        const price = priceNumber ? `${priceNumber.toLocaleString('en-US')} VND` : 'contact us';
        const url = p.url || p.link || p.product_url || '';
        return `${i + 1}. ${name}\nPrice: ${price}${url ? `\nLink: ${url}` : ''}`;
      }).join('\n\n');
      return `I found these matching products in KingCom catalog:\n\n${rows}\n\nPlease tell me which model you prefer, or share your phone number so our staff can check current stock and support your order.`;
    }
    return 'Could you please share the exact product name, model, or intended use so KingCom can advise more accurately?';
  }

  if (intent === 'greeting') {
    return 'Dạ em chào anh/chị ạ! Anh/chị cần em tư vấn sản phẩm nào ạ?';
  }
  if (intent === 'human') {
    return 'Dạ mình đã ghi nhận yêu cầu gặp nhân viên. Anh/chị vui lòng để lại số điện thoại để KingCom liên hệ tư vấn nhanh nhất nhé.';
  }
  if (products && products.length) {
    const p = products[0];
    const url = p.url || p.link || p.product_url || '';
    const base = `KingCom tìm thấy sản phẩm phù hợp: ${p.name || p.title}, giá ${formatPrice(p.price || 'liên hệ')}.${url ? `\nLink xem sản phẩm: ${url}` : ''}\nAnh/chị muốn mình tư vấn thêm mẫu nào ạ?`;
    return ensureProductLinks(base, products);
  }
  return 'Anh/chị vui lòng cho mình biết rõ hơn tên sản phẩm hoặc nhu cầu sử dụng để KingCom tư vấn chính xác nhé.';
}

function isFollowUpLinkRequest(text) {
  const t = String(text || '').toLowerCase();
  return /(link|gửi link|gui link|kèm link|kem link|link mua|đặt hàng|dat hang|mua ở đâu|mua o dau)/i.test(t) && queryWords(t).length <= 2;
}

function expandMultilingualSearchTerms(text) {
  const raw = String(text || '');
  const terms = [];
  if (/三脚架|脚架|支架/.test(raw)) terms.push('tripod chan tripod chan may gia do');
  if (/手机|電話|电话/.test(raw)) terms.push('mobile phone smartphone dien thoai');
  if (/相机|攝影|摄影/.test(raw)) terms.push('camera may anh');
  if (/麦克风|麥克風|话筒/.test(raw)) terms.push('micro microphone');
  if (/灯|燈|补光/.test(raw)) terms.push('light led den');
  if (/稳定器|穩定器|云台|雲台/.test(raw)) terms.push('gimbal');
  if (/滤镜|濾鏡/.test(raw)) terms.push('filter');
  return terms.join(' ');
}

const AVAILABILITY_FOLLOWUP_STOPWORDS = new Set([
  'co', 'con', 'hang', 'khong', 'ko', 'k', 'shop', 'ben', 'em', 'anh', 'chi',
  'ban', 'dang', 'san', 'pham', 'nay', 'do', 'a', 'nha', 'nhe', 'available',
  'stock', 'in', 'is', 'the', 'this', 'that'
]);

function shouldUseCurrentProductForAvailability(userText, conversationContext = {}) {
  if (!conversationContext?.current_product_name) return false;

  const inferredCategory = inferRequestedCategory(userText);
  const currentCategory = conversationContext.requested_category || productCategorySearchTerms(conversationContext.current_product_name || '');
  if (inferredCategory && currentCategory && inferredCategory !== currentCategory) return false;
  if (inferredCategory && !currentCategory) return false;

  const userNorm = normalize(userText);
  const currentName = normalize(conversationContext.current_product_name || '');
  const currentSku = normalize(conversationContext.current_product_sku || '');
  const currentUrl = normalize(conversationContext.current_product_url || '');
  const explicitReference = hasExplicitProductReference(userText);
  if (explicitReference) {
    return Boolean(
      (currentSku && userNorm.includes(currentSku))
      || (currentUrl && userNorm.includes(currentUrl))
      || (currentName && (userNorm.includes(currentName) || queryWords(userText).filter(w => currentName.includes(w)).length >= 2))
    );
  }

  const newWords = queryWords(userText)
    .filter(word => !AVAILABILITY_FOLLOWUP_STOPWORDS.has(word))
    .filter(word => !currentName.includes(word) && !currentSku.includes(word) && !currentUrl.includes(word));
  return newWords.length === 0;
}

// "NANLITE FS-300B" from the photo analysis, or '' when the photo named no model.
function imageProductName(userText = '') {
  const raw = String(userText || '');
  if (!/\[Internal image analysis:/i.test(raw)) return '';
  const imageBrand = ((raw.match(/\bBrand:\s*([^.\]\n]+)/i) || [])[1] || '').trim();
  const imageModel = ((raw.match(/\bModel:\s*([^\]\n]+?)(?:\.\s|\.?\]|\n|$)/i) || [])[1] || '').trim();
  const unknown = /^(unknown|n\/a|none|khong ro|không rõ)$/i;
  if (!imageModel || unknown.test(imageModel)) return '';
  return imageBrand && !unknown.test(imageBrand) && !normalize(imageModel).includes(normalize(imageBrand))
    ? `${imageBrand} ${imageModel}`
    : imageModel;
}

// For a product photo, search by the brand and model it shows plus the customer's own words.
// The rest of the analysis (visible text such as "Ngàm Bowens Mount", "300W") reads as other
// product types to the search and hid the photographed product.
function buildSearchQuery(userText, history, customer, conversationContext = {}) {
  const imageProduct = imageProductName(userText);
  if (imageProduct) {
    return `${imageProduct} ${stripInternalAnalysis(userText)}`.trim();
  }
  return buildTextSearchQuery(userText, history, customer, conversationContext);
}

function buildTextSearchQuery(userText, history, customer, conversationContext = {}) {
  const currentWords = queryWords(userText);
  const expandedTerms = expandMultilingualSearchTerms(userText);
  const priorHistory = historyBeforeCurrentMessage(history, userText);
  const recentCustomer = priorHistory
    .filter(m => m.sender_type === 'customer')
    .slice(-4)
    .map(m => m.text)
    .join(' ');
  const interests = customer?.interested_products || '';
  const asksSpecs = isProductSpecsRequest(userText, history);
  const asksGuidance = isProductGuidanceQuery(userText);
  const contextText = contextSearchText(conversationContext);
  const structuredText = structuredMessageSearchText(conversationContext?.customer_intent || {});
  const parsedBudgetMax = conversationContext?.customer_intent?.budget?.max || 0;
  const asksContextFollowUp = isContextualProductFollowUp(userText);
  if (isAvailabilityQuestion(userText) && shouldUseCurrentProductForAvailability(userText, conversationContext)) {
    return `${conversationContext.current_product_name || ''} ${conversationContext.current_product_sku || ''} ${conversationContext.current_product_url || ''} ${userText} ${expandedTerms}`.trim();
  }
  const asksBudgetFollowUp = Boolean(parsedBudgetMax || extractMaxPrice(userText))
    && /\b(duoi|toi da|max|nho hon|be hon|ngan sach|tai chinh|re hon|gia re|loai nao|mau nao|cai nao|san pham nao)\b/i.test(normalize(userText));
  if (isAlternativeProductRequest(userText)) {
    return buildAlternativeSearchQuery(userText, conversationContext);
  }
  if (asksBudgetFollowUp && (contextText || conversationContext?.requested_category || recentCustomer || interests)) {
    const categoryTerms = conversationContext?.requested_category
      ? categorySearchTerms(conversationContext.requested_category)
      : '';
    return `${categoryTerms} ${contextText} ${structuredText} ${userText} ${recentCustomer} ${interests} ${expandedTerms}`.trim();
  }
  if (conversationContext?.new_category_request && conversationContext?.requested_category) {
    return `${categorySearchTerms(conversationContext.requested_category)} ${structuredText} ${userText} ${expandedTerms}`.trim();
  }
  if (asksSpecs || asksGuidance || isFollowUpLinkRequest(userText) || (asksContextFollowUp && contextText)) {
    const explicitReferenceIsCompatibilityTarget = conversationContext?.requested_category
      && isCompatibilityFollowUp(userText);
    if (hasExplicitProductReference(userText) && !explicitReferenceIsCompatibilityTarget) {
      return `${userText} ${structuredText} ${expandedTerms}`.trim();
    }
    if (!contextText && conversationContext?.requested_category) {
      return `${categorySearchTerms(conversationContext.requested_category)} ${structuredText} ${userText} ${recentCustomer} ${expandedTerms}`.trim();
    }
    if (contextText) {
      const needsRecentCategoryContext = conversationContext?.requested_category
        && !conversationContext?.current_product_name;
      return `${contextText} ${structuredText} ${userText} ${needsRecentCategoryContext ? recentCustomer : ''} ${expandedTerms}`.trim();
    }
    const referencedProduct = latestExplicitProductMessage(history, userText);
    return `${referencedProduct?.text || ''} ${structuredText} ${userText} ${expandedTerms}`.trim();
  }
  if (currentWords.length === 0) {
    return `${userText} ${structuredText} ${expandedTerms} ${recentCustomer} ${interests}`.trim();
  }
  return `${userText} ${structuredText} ${expandedTerms}`.trim();
}

const ALTERNATIVE_SEARCH_STOPWORDS = new Set([
  'anh', 'chi', 'em', 'minh', 'toi', 'shop', 'ben', 'co', 'khong', 'a',
  'khoong', 'ko', 'hong',
  'can', 'muon', 'tim', 'hieu', 'tu', 'van', 'giup', 'cho', 'hoi', 've',
  'san', 'pham', 'sp', 'mau', 'model', 'loai', 'lua', 'chon', 'phuong', 'an',
  'con', 'nao', 'khac', 'nua', 'cai', 'tuong', 'another', 'other', 'option',
  'something', 'anything', 'else', 'similar'
]);

function productCategorySearchTerms(productName = '') {
  const normalized = normalize(productName);
  const categories = [
    ['livestream', /\b(live stream|livestream|quay phat truc tiep|phat song truc tiep|switcher|capture card|console pad|livepro)\b/i],
    ['tai nghe', /\b(tai nghe|headphone|headset)\b/i],
    ['webcam', /\bwebcam\b/i],
    ['micro', /\b(micro|mic|microphone|thu am)\b/i],
    ['tripod', /\b(tripod|chan may|chan den)\b/i],
    ['gimbal', /\b(gimbal|stabilizer)\b/i],
    ['den', /\b(den|light|led)\b/i],
    ['lens', /\b(lens|ong kinh)\b/i],
    ['filter', /\b(filter|kinh loc)\b/i],
    ['man hinh', /\b(man hinh|monitor)\b/i],
    ['balo tui', /\b(balo|backpack|tui)\b/i],
    ['may tao khoi', /\b(may tao khoi|tao khoi|smoke machine|fog machine|filmog|smoke b)\b/i]
  ];
  return categories.find(([, pattern]) => pattern.test(normalized))?.[0] || '';
}

function categorySearchTerms(category = '') {
  const terms = {
    livestream: 'livestream live stream quay phat truc tiep switcher capture card',
    gimbal: 'gimbal chong rung stabilizer',
    tripod: 'tripod chan may',
    headphones: 'tai nghe headphone headset',
    webcam: 'webcam',
    microphone: 'micro microphone thu am',
    light: 'den led light',
    lens: 'lens ong kinh',
    filter: 'filter kinh loc',
    monitor: 'man hinh monitor',
    bag: 'balo tui may anh',
    fog_machine: 'may tao khoi smoke fog machine filmog'
  };
  return terms[normalize(category)] || '';
}

function buildAlternativeSearchQuery(userText, conversationContext = {}) {
  const usefulWords = queryWords(userText)
    .filter(word => !ALTERNATIVE_SEARCH_STOPWORDS.has(word))
    .slice(0, 6);
  const previousName = conversationContext?.previous_product_name || conversationContext?.current_product_name || '';
  const category = categorySearchTerms(conversationContext?.requested_category)
    || productCategorySearchTerms(previousName);
  return [usefulWords.join(' '), category].filter(Boolean).join(' ').trim() || category;
}

function isSameProduct(product = {}, context = {}) {
  const previousSku = normalize(context.previous_product_sku || context.current_product_sku || '');
  const previousUrl = String(context.previous_product_url || context.current_product_url || '').trim().replace(/\/+$/, '');
  const previousName = normalize(context.previous_product_name || context.current_product_name || '');
  const productSku = normalize(product.sku || '');
  const productUrl = String(product.url || product.link || product.product_url || '').trim().replace(/\/+$/, '');
  const productName = normalize(product.name || product.title || '');
  const previouslyRecommended = Array.isArray(context.last_recommended_products)
    ? context.last_recommended_products
    : [];
  const wasRecommended = previouslyRecommended.some(previous => {
    const sku = normalize(previous.current_product_sku || previous.sku || '');
    const url = String(previous.current_product_url || previous.url || '').trim().replace(/\/+$/, '');
    const name = normalize(previous.current_product_name || previous.name || '');
    return (sku && sku === productSku)
      || (url && url === productUrl)
      || (name && name === productName);
  });
  return Boolean(
    wasRecommended
    ||
    (previousSku && productSku === previousSku)
    || (previousUrl && productUrl === previousUrl)
    || (previousName && productName === previousName)
  );
}

function buildAlternativeProductsReply(products, lang, customerBrand = 'KingCom') {
  const rows = (products || []).slice(0, 3).map((product, index) => {
    const name = productDisplayName(product, `Sản phẩm ${index + 1}`);
    const price = formatPrice(product._price || product.price || product.compare_at_price || product.gia || '');
    const url = product.url || product.link || product.product_url || '';
    if (lang === 'en') return `${index + 1}. ${name}\nPrice: ${price}${url ? `\nLink: ${url}` : ''}`;
    if (lang === 'zh') return `${index + 1}. ${name}\n价格: ${price}${url ? `\n链接: ${url}` : ''}`;
    return `${index + 1}. ${name}\nGiá: ${price}${url ? `\nLink: ${url}` : ''}`;
  }).join('\n\n');
  if (lang === 'en') return `Here are some other matching options from ${customerBrand}:\n\n${rows}\n\nWhich model would you like to compare in more detail?`;
  if (lang === 'zh') return `${customerBrand} 还有以下相符的选择：\n\n${rows}\n\n您想进一步比较哪一款？`;
  return `Dạ, ${customerBrand} còn các lựa chọn phù hợp khác như sau:\n\n${rows}\n\nAnh/chị muốn em so sánh kỹ mẫu nào ạ?`;
}

function categoryLabel(category) {
  if (category === 'fog_machine') return 'mÃ¡y táº¡o khÃ³i';
  return ({
    livestream: 'thiết bị livestream',
    gimbal: 'thiết bị chống rung',
    tripod: 'chân máy',
    headphones: 'tai nghe',
    webcam: 'webcam',
    microphone: 'micro',
    light: 'đèn quay chụp',
    lens: 'ống kính',
    filter: 'kính lọc',
    monitor: 'màn hình',
    bag: 'balo hoặc túi máy ảnh'
  })[category] || 'sản phẩm';
}

function buildCategoryProductsReply(products, category, lang, customerBrand = 'KingCom') {
  const label = categoryLabel(category);
  const rows = (products || []).slice(0, 3).map((product, index) => {
    const name = productDisplayName(product, `Sản phẩm ${index + 1}`);
    const price = formatPrice(product._price || product.price || product.compare_at_price || product.gia || '');
    const url = product.url || product.link || product.product_url || '';
    if (lang === 'en') return `${index + 1}. ${name}\nPrice: ${price}${url ? `\nLink: ${url}` : ''}`;
    if (lang === 'zh') return `${index + 1}. ${name}\n价格: ${price}${url ? `\n链接: ${url}` : ''}`;
    return `${index + 1}. ${name}\nGiá: ${price}${url ? `\nLink: ${url}` : ''}`;
  }).join('\n\n');
  if (lang === 'en') return `${customerBrand} found these suitable options:\n\n${rows}\n\nWhich model would you like to explore further?`;
  if (lang === 'zh') return `${customerBrand} 找到以下合适的产品：\n\n${rows}\n\n您想进一步了解哪一款？`;
  return `Dạ, với nhu cầu về ${label}, ${customerBrand} có các mẫu phù hợp sau:\n\n${rows}\n\nAnh/chị muốn em tư vấn kỹ mẫu nào ạ?`;
}

function buildCategoryNoMatchReply(category, userText, lang, customerBrand = 'KingCom') {
  const label = categoryLabel(category);
  const maxPrice = extractMaxPrice(userText);
  const budget = maxPrice ? formatPrice(maxPrice) : '';
  if (lang === 'en') {
    return budget
      ? `${customerBrand} currently has no ${label} in the catalog within a budget of ${budget}. Would you like to increase the budget or consider another product group?`
      : `${customerBrand} currently has no matching ${label} in the catalog. Would you like to adjust the requirements?`;
  }
  if (lang === 'zh') {
    return budget
      ? `${customerBrand} 当前产品目录中没有价格在 ${budget} 以内的${label}。您想提高预算还是考虑其他产品类别？`
      : `${customerBrand} 当前产品目录中没有符合条件的${label}。您想调整需求吗？`;
  }
  return budget
    ? `Dạ, hiện trong catalog ${customerBrand} chưa có ${label} nào trong ngân sách ${budget}. Anh/chị muốn tăng ngân sách hoặc xem nhóm sản phẩm khác không ạ?`
    : `Dạ, hiện trong catalog ${customerBrand} chưa có ${label} phù hợp với yêu cầu này. Anh/chị muốn điều chỉnh nhu cầu không ạ?`;
}

function assessRetrievalUncertainty({
  userText = '',
  intent = '',
  conversationContext = {},
  products = []
} = {}) {
  // 'general' messages are not known to be about products: the model answers those from the FAQ.
  if (!['product_search', 'buy', 'price', 'product_specs', 'order'].includes(intent)) return null;
  if (conversationContext.requested_category || conversationContext.current_product_name) return null;
  const hasStrongExplicitReference = /https?:\/\/\S+\/products?\//i.test(String(userText || ''))
    || queryWords(userText).some(word => /[a-z]+\d|\d+[a-z]+/i.test(word));
  if (conversationContext.alternative_product_request || hasStrongExplicitReference) return null;
  if (!Array.isArray(products) || products.length < 2) return null;

  const categorized = products.slice(0, 6).map(product => ({
    product,
    category: inferRequestedCategory(
      `${product.name || product.title || ''} ${product.tags || product.category || ''}`
    )
  }));
  const categories = [...new Set(categorized.map(item => item.category).filter(Boolean))];
  const parsed = conversationContext.customer_intent && typeof conversationContext.customer_intent === 'object'
    ? conversationContext.customer_intent
    : {};
  const brandOnlyRequest = parsed.brand
    && !parsed.product
    && !parsed.category
    && !parsed.budget
    && !parsed.policy_question
    && !parsed.use_case
    && !parsed.compatibility_target;
  if (brandOnlyRequest) {
    return {
      reason: 'ambiguous_category',
      categories: categories.slice(0, 4),
      products: products.slice(0, 3)
    };
  }
  if (categories.length >= 2) {
    return {
      reason: 'ambiguous_category',
      categories: categories.slice(0, 4),
      products: products.slice(0, 3)
    };
  }

  const topScore = Number(products[0]?.score || 0);
  const secondScore = Number(products[1]?.score || 0);
  const closeScores = topScore > 0 && secondScore > 0 && Math.abs(topScore - secondScore) <= 2;
  const queryHasIdentityHint = queryWords(userText).some(word => /[a-z]+\d|\d+[a-z]+/i.test(word));
  if (queryHasIdentityHint && closeScores) {
    return {
      reason: 'ambiguous_product',
      categories,
      products: products.slice(0, 3)
    };
  }
  return null;
}

function buildRetrievalClarificationReply(uncertainty, lang, customerBrand = 'KingCom') {
  const categoryNames = (uncertainty?.categories || []).map(categoryLabel);
  const productNames = (uncertainty?.products || [])
    .map(product => productDisplayName(product, ''))
    .filter(Boolean);
  if (uncertainty?.reason === 'ambiguous_category') {
    const options = categoryNames.join(', ');
    if (!options) {
      if (lang === 'en') return `I am not yet certain which product category you mean. Could you share the product group, use case, or exact model you need?`;
      if (lang === 'zh') return `我还不能确定您想咨询的产品类别。请告诉我产品类别、使用需求或具体型号。`;
      return `Dạ, em chưa xác định chắc anh/chị đang cần nhóm sản phẩm nào. Anh/chị cho em biết nhóm sản phẩm, nhu cầu sử dụng hoặc model cụ thể để em tư vấn đúng hơn ạ.`;
    }
    if (lang === 'en') return `I am not yet certain which product category you mean. Are you looking for ${options}, or another category?`;
    if (lang === 'zh') return `我还不能确定您想咨询的产品类别。您需要的是${options}，还是其他类别？`;
    return `Dạ, em chưa xác định chắc anh/chị đang cần nhóm sản phẩm nào. Anh/chị đang tìm ${options}, hay nhóm khác ạ?`;
  }
  const options = productNames.join(', ');
  if (lang === 'en') return `I found several similar products and do not want to advise the wrong one. Could you confirm the exact model${options ? `: ${options}` : ''}?`;
  if (lang === 'zh') return `我找到几款相似产品，为避免提供错误信息，请确认具体型号${options ? `：${options}` : ''}。`;
  return `Dạ, ${customerBrand} tìm thấy vài sản phẩm gần giống nhau nên em chưa muốn chọn nhầm. Anh/chị xác nhận giúp em đúng model${options ? ` trong các mẫu: ${options}` : ''} ạ?`;
}

const BROAD_SEARCH_STOPWORDS = new Set([
  'anh', 'chi', 'em', 'minh', 'toi', 'shop', 'ben', 'ban', 'co', 'khong',
  'can', 'muon', 'tim', 'hieu', 've', 'tu', 'van', 'giup', 'cho', 'hoi',
  'san', 'pham', 'mua', 'gia', 'bao', 'nhieu', 'nao', 'nay', 'do', 'a'
]);

function buildBroaderSearchQuery(userText, conversationContext = {}, scopeBrand = '') {
  const contextText = contextSearchText(conversationContext);
  const usefulWords = queryWords(userText)
    .filter(word => !BROAD_SEARCH_STOPWORDS.has(word))
    .slice(0, 8);
  return [contextText, scopeBrand, usefulWords.join(' ')]
    .filter(Boolean)
    .join(' ')
    .trim();
}

function isBroadConsultationRequest(userText, intent) {
  if (!['general', 'product_search'].includes(intent)) return false;
  const normalized = normalize(userText);
  const words = queryWords(userText);
  const asksForHelp = /\b(tu van|goi y|gioi thieu|cho hoi|can mua|muon mua|tim hieu|san pham|do quay phim|do quay chup|phu kien)\b/i.test(normalized);
  const genericConsultationWords = new Set([
    'tu', 'van', 'goi', 'y', 'gioi', 'thieu', 'hoi', 've', 'can', 'mua', 'muon',
    'tim', 'hieu', 'san', 'pham', 'do', 'quay', 'phim', 'chup', 'phu', 'kien',
    'lens', 'micro', 'mic', 'den', 'tripod', 'gimbal', 'filter', 'camera'
  ]);
  const hasSpecificIdentity = words.some(word => (
    /[a-z]+\d|\d+[a-z]+/i.test(word)
    || ['ulanzi', 'synco', 'viltrox', 'maono', 'boya', 'fifine', 'nanlite', 'zhiyun'].includes(word)
    || !genericConsultationWords.has(word)
  ));
  return asksForHelp && !hasSpecificIdentity && words.length <= 10;
}

function buildBroadConsultationReply(lang, customerBrand = 'KingCom') {
  if (lang === 'en') {
    return `Certainly. What will you use the product for, which product type are you considering, and what is your approximate budget? ${customerBrand} will then suggest suitable options.`;
  }
  if (lang === 'zh') {
    return `可以的。请告诉我您的使用需求、想了解的产品类型和大致预算，${customerBrand} 会为您推荐更合适的产品。`;
  }
  return `Dạ được ạ. Anh/chị cho em biết nhu cầu sử dụng, nhóm sản phẩm đang quan tâm và khoảng ngân sách dự kiến; ${customerBrand} sẽ gợi ý mẫu phù hợp hơn ạ.`;
}

function hasSpecificProductQuery(userText, intent) {
  if (!['buy', 'price', 'product_search', 'product_specs', 'order'].includes(intent)) return false;
  if (isFollowUpLinkRequest(userText)) return false;
  const words = queryWords(userText);
  if (!words.length) return false;
  return words.some(w => w.length >= 3 || /[a-z]+\d|\d+[a-z]+/i.test(w));
}

function productQueryLabel(userText) {
  // A product photo names the product better than the words of the message ("NANLITE FS-300B").
  const imageProduct = imageProductName(userText);
  if (imageProduct) return imageProduct;
  const normalized = normalize(userText);
  const phraseLabels = [
    [/bop da bo/i, 'bóp da bò'],
    [/ca phe/i, 'cà phê'],
    [/nuoc uong/i, 'nước uống'],
    [/laptop|thinkpad/i, 'laptop/ThinkPad'],
    [/my pham|lam dep/i, 'mỹ phẩm']
  ];
  const phrase = phraseLabels.find(([pattern]) => pattern.test(normalized));
  if (phrase) return phrase[1];

  const words = queryWords(userText)
    .filter(w => !PRODUCT_CONTEXT_WORDS.has(w))
    .filter(w => w.length >= 2)
    .slice(0, 4);
  return words.join(' ')
    .replace(/\bden\b/g, 'đèn')
    .replace(/\bca phe\b/g, 'cà phê')
    .replace(/\bnuoc uong\b/g, 'nước uống')
    .replace(/\bmic\b/g, 'micro')
    .trim();
}

function isClearlyOutOfScopeProductRequest(userText, intent = '', sourceKey = '') {
  if (!['buy', 'price', 'product_search', 'product_specs', 'order', 'unsupported'].includes(intent)) return false;
  // A laptop/phone can be a compatibility target, not the item being purchased.
  // Do not let an out-of-scope keyword override an exact catalog model in the same message.
  if (searchProducts(userText, 1, { sourceKey, requireIdentityMatch: true }).length) return false;
  const normalized = normalize(userText);
  if (isCompatibilityFollowUp(userText)) return false;
  return /\b(bop da bo|ca phe|nuoc uong|laptop|thinkpad|my pham|son moi|kem duong|thuc pham|do an|quan ao|giay dep)\b/i.test(normalized);
}

function buildNoCatalogMatchReply(userText, lang, scopeBrand = '') {
  const label = productQueryLabel(userText);
  const scope = String(scopeBrand || '').trim();
  if (lang === 'en') {
    if (scope) return `This page currently supports ${scope} products only. I could not find ${label || 'that product'} in the ${scope} catalog. I have forwarded your request to KingCom staff for further checking.`;
    return label
      ? `KingCom currently does not have ${label} in the catalog. I have forwarded this to KingCom staff to check further if needed.`
      : 'KingCom currently does not have this product in the catalog. I have forwarded this to KingCom staff to check further if needed.';
  }
  if (lang === 'zh') {
    if (scope) return `此页面目前仅咨询 ${scope} 产品。${scope} 目录中没有找到 ${label || '该产品'}。我已转交给 KingCom 员工进一步确认。`;
    return label
      ? `KingCom 目前目录中没有 ${label} 这款产品。我已转交给 KingCom 员工进一步确认。`
      : 'KingCom 目前目录中没有这款产品。我已转交给 KingCom 员工进一步确认。';
  }
  if (scope) return `Dạ fanpage này hiện tư vấn sản phẩm ${scope}. Em chưa tìm thấy ${label || 'sản phẩm anh/chị hỏi'} trong catalog ${scope}. Em đã chuyển thông tin cho nhân viên KingCom kiểm tra thêm ạ.`;
  return label
    ? `Dạ hiện KingCom chưa có sản phẩm ${label} trong catalog ạ. Em đã chuyển thông tin cho nhân viên KingCom kiểm tra thêm nếu anh/chị cần.`
    : 'Dạ hiện KingCom chưa có sản phẩm này trong catalog ạ. Em đã chuyển thông tin cho nhân viên KingCom kiểm tra thêm nếu anh/chị cần.';
}

function buildLocalizedRuleReply(intent, userText, lang, scopeBrand = '', customerBrand = 'KingCom') {
  const scope = String(scopeBrand || '').trim();
  const brand = String(customerBrand || 'KingCom').trim() || 'KingCom';
  const unsupportedLabel = productQueryLabel(userText);
  if (lang === 'en') {
    if (intent === 'catalog_info' && scope) {
      return `This page supports ${scope} products. Please tell me the product type or model you are looking for so I can suggest matching ${scope} products.`;
    }
    if (intent === 'unsupported') {
      return buildUnsupportedReply({ label: unsupportedLabel, lang: 'en', customerBrand: brand });
    }
    if (intent === 'human') {
      if (hasPhoneNumber(userText)) return 'Thank you, I have received your phone number. I will forward it to KingCom staff for follow-up.';
      return 'I have noted your request to speak with staff. Please share your phone number so KingCom staff can contact you soon.';
    }
    if (intent === 'greeting') {
      return 'Hi! KingCom can help you find products, check prices, delivery, or warranty information. What can I help you with today?';
    }
  }

  if (lang === 'zh') {
    if (intent === 'catalog_info' && scope) {
      return `此页面提供 ${scope} 产品咨询。请告诉我您需要的产品类型或具体型号，我会为您推荐合适的 ${scope} 产品。`;
    }
    if (intent === 'unsupported') {
      return buildUnsupportedReply({ label: unsupportedLabel, lang: 'zh', customerBrand: brand });
    }
    if (intent === 'human') {
      if (hasPhoneNumber(userText)) return '谢谢，我已收到您的电话号码，并会转交给 KingCom 员工跟进。';
      return '我已记录您需要人工协助。请留下电话号码，KingCom 员工会尽快联系您。';
    }
    if (intent === 'greeting') {
      return '您好！KingCom 可以协助您查询产品、报价、配送或保修信息。请问您需要了解什么产品？';
    }
  }

  if (intent === 'catalog_info' && scope) {
    return `Dạ fanpage này tư vấn sản phẩm ${scope}. Anh/chị đang cần loại sản phẩm hoặc model nào để em gợi ý đúng sản phẩm ${scope} phù hợp ạ?`;
  }

  return null;
}

function buildHumanRequestReply(userText, lang, channel, customerBrand = 'KingCom', customerPhone = '') {
  const contact = extractContactInfo(userText);
  const isWebsiteChat = ['haravan_website', 'website'].includes(channel);
  if (isStaffContactFollowUp(userText)) {
    return buildStaffContactFollowUpReply(lang, customerBrand, Boolean(customerPhone || contact.phone), isWebsiteChat);
  }
  if (lang === 'en') {
    if (contact.phone) {
      return `Thank you, I have received your phone number ${contact.phone}. I have forwarded your request to KingCom staff for follow-up.`;
    }
    return isWebsiteChat
      ? 'I have forwarded your request to KingCom staff. You can continue messaging in this chat box, and our staff will reply here when available. If convenient, please also leave your phone number so we can support you faster.'
      : 'I have forwarded your request to KingCom staff. Please share your phone number so our staff can contact and support you faster.';
  }
  if (lang === 'zh') {
    if (contact.phone) {
      return `谢谢，我已收到您的电话号码 ${contact.phone}，并已转交给 KingCom 员工跟进。`;
    }
    return isWebsiteChat
      ? '我已将您的请求转交给 KingCom 员工。您可以继续在此聊天窗口留言，工作人员在线时会在这里回复您。如方便，也请留下电话号码，方便更快支持。'
      : '我已将您的请求转交给 KingCom 员工。请留下电话号码，方便工作人员尽快联系并协助您。';
  }
  if (contact.phone) {
    return `Dạ em đã nhận được số điện thoại ${contact.phone}. Em đã chuyển yêu cầu của anh/chị cho nhân viên KingCom theo dõi và hỗ trợ ạ.`;
  }
  return isWebsiteChat
    ? 'Dạ em đã ghi nhận yêu cầu gặp nhân viên của anh/chị. Em đã chuyển thông tin cho nhân viên KingCom; anh/chị có thể tiếp tục nhắn tại khung chat này, nhân viên sẽ phản hồi tại đây khi có mặt. Nếu tiện, anh/chị để lại thêm số điện thoại để KingCom hỗ trợ nhanh hơn ạ.'
    : 'Dạ em đã ghi nhận yêu cầu gặp nhân viên của anh/chị. Em sẽ chuyển thông tin cho nhân viên KingCom hỗ trợ. Nếu tiện, anh/chị để lại số điện thoại để KingCom liên hệ nhanh hơn ạ.';
}

// One search for the message; when the words find nothing, a small model rewrites them once.
async function findKnowledge({ userText, history, conversationContext, sourceKey }) {
  const search = text => lookUp({ text, history, context: conversationContext, sourceKey });
  const found = search(userText);
  if (found.kind !== 'products' || found.items.length || searchRewriteMode() === 'off') return found;
  const rewritten = await rewriteSearchQuery({ userText: stripInternalAnalysis(userText), history });
  if (!rewritten) return found;
  const again = search(rewritten);
  logSearchRewrite({ userText, rewritten, engine: 'v2', products: again.products.slice(0, 5).map(product => product.name) });
  return searchRewriteMode() === 'on' && again.kind === 'products' && again.items.length ? again : found;
}

// What staff must hear about, whatever the reply says.
function knowledgeHandoff(found, userText, reply) {
  const { kind, reason, reading, products } = found;
  const alert = text => ({ needed: true, replyComplete: true, reason: text });
  if (reading.fault) return alert('Khách báo lỗi hoặc cần hỗ trợ kỹ thuật');
  if (kind === 'products' && ['model_not_found', 'brand_not_sold', 'not_found'].includes(reason)) return alert('Khách hỏi mẫu không có trong danh mục');
  const asked = products.filter(product => ['exact', 'discussed'].includes(product.match_type));
  const quantity = asked.length ? requestedQuantity(userText, asked[0]) : 0;
  if (quantity > 1) return alert(`Khách hỏi mua số lượng ${quantity}`);
  if (kind === 'products' && asked.length > 1 && /\b(?:bao gia|quote|quotation|tong|tron bo)\b/.test(normalize(userText))) return alert('Khách cần báo giá nhiều sản phẩm');
  if (kind === 'products' && asked.length && stockStatus(asked[0]).status === 'out_of_stock') return alert('Sản phẩm khách hỏi đang hết hàng');
  return promisesStaff(reply) ? alert('Đã hẹn khách là nhân viên kiểm tra và phản hồi') : null;
}

async function composeKnowledgeReply({ knowledge, channel, userText, history, customer, intent, sourceKey, scopeBrand, customerBrand, messageLanguage, policy, contactInstruction, conversationContext }) {
  const { products, evidence } = knowledge;
  const policies = buildContext('', { sourceKey, topK: 0 }).context;
  const brandKnowledge = brandFaqText({ userText, sourceKey, conversationContext });
  const prompt = knowledgePrompt({
    brand: customerBrand,
    intro: storeIntroPromptLine(sourceKey),
    contact: buildContactPromptBlock(sourceKey),
    scopeBrand, channel, contactInstruction, evidence, userText,
    customerSummary: customer?.profile_summary || '',
    historyText: (history || []).slice(-10).map(m => `[${m.sender_type === 'customer' ? 'Khách' : m.sender_type === 'staff' ? 'Nhân viên' : customerBrand}]: ${m.text}`).join('\n'),
    brandKnowledge,
    policies,
    nearestPolicy: policy && !policy.handoff?.needed ? policy.reply.replace(/^[^\n]*\n/, '') : '',
    aiRules: aiRulesText(sourceKey),
    staffStyle: buildStaffStylePromptBlock({ userText, intent, channel, lang: messageLanguage }),
    language: messageLanguage
  });
  const base = {
    aiError: false,
    aiSource: 'provider_knowledge',
    searchQuery: `${knowledge.kind}/${knowledge.reason}`,
    ragProducts: products,
    conversationContext,
    // For the reply validator: amounts that may be quoted besides the products' own prices.
    knowledge: { trustedAmounts: extractClaimedPrices([policies, brandKnowledge, userText, ...(history || []).slice(-10).map(m => m.text)].join('\n')) }
  };
  const waitForStaff = `Dạ em đã nhận được tin nhắn của anh/chị và nhờ nhân viên ${customerBrand} kiểm tra, nhân viên sẽ phản hồi anh/chị sớm ạ.`;
  try {
    const rawReply = await callOpenAI(applyCustomerBranding(prompt, customerBrand, products), Number(process.env.AI_TIMEOUT_MS || 45000));
    const reply = sanitizeProviderReply(rawReply, '');
    // A link that is not in the data was invented.
    if (!reply || hasUnapprovedProductUrl(reply, products)) {
      if (reply) console.warn('Knowledge reply rejected: unapproved product URL');
      return { ...base, reply: waitForStaff, aiUsed: 1, aiSource: 'guardrail_fallback', handoff: { needed: true, replyComplete: true, reason: 'AI trả lời có link lạ hoặc trống, cần nhân viên trả lời' } };
    }
    const handoff = knowledgeHandoff(knowledge, userText, reply);
    return { ...base, reply, aiUsed: 1, ...(handoff ? { handoff } : {}) };
  } catch (e) {
    console.error('Knowledge reply error:', e.message);
    return { ...base, reply: waitForStaff, aiUsed: 0, aiError: true, aiErrorMessage: e.message, aiSource: 'fallback' };
  }
}

async function generateReplyRaw({
  channel,
  userText,
  history,
  customer,
  intent,
  sourceKey = '',
  sourceName = '',
  sourceGroup = '',
  conversationContext = {}
}) {
  const messageLanguage = detectMessageLanguage(userText, history);
  const guidanceQuestion = isProductGuidanceQuery(userText);
  const specsQuestion = (intent === 'product_specs' || isProductSpecsRequest(userText, history))
    && !isStockOnlyQuestion(userText);
  const opinionQuestion = isComparisonQuestion(userText) || isSubjectiveAssessmentQuestion(userText);
  const multiItemQuoteRequest = isMultiItemQuoteRequest(userText);
  const policyQuestion = isCommercialPolicyQuestion(userText, intent) && !multiItemQuoteRequest;
  const productUrlQuestion = extractProductPageUrls(userText).length > 0;
  const sourceConfig = readSourceConfig(sourceKey);
  const scopeBrand = String(sourceConfig.brand || '').trim();
  const customerBrand = resolveCustomerBrand({ sourceKey, sourceName, sourceGroup });
  const incomingConversationContext = normalizeContext(conversationContext);
  const resolvedConversationContext = resolveConversationContext({
    userText,
    history,
    existingContext: incomingConversationContext,
    intent,
    sourceKey,
    sourceName,
    sourceGroup,
    parsedMessage: incomingConversationContext.customer_intent
  });
  const scopedProducts = loadProducts({ sourceKey });
  const customerPhone = String(customer?.phone || '').trim();
  const baseContactInstruction = customerPhone
    ? `H\u1ed3 s\u01a1 kh\u00e1ch \u0111\u00e3 c\u00f3 s\u1ed1 \u0111i\u1ec7n tho\u1ea1i ${customerPhone}. Tuy\u1ec7t \u0111\u1ed1i kh\u00f4ng h\u1ecfi ho\u1eb7c xin l\u1ea1i s\u1ed1 \u0111i\u1ec7n tho\u1ea1i. Khi c\u1ea7n nh\u00e2n vi\u00ean theo d\u00f5i, h\u00e3y n\u00f3i s\u1ebd d\u00f9ng th\u00f4ng tin li\u00ean h\u1ec7 kh\u00e1ch \u0111\u00e3 cung c\u1ea5p.`
    : 'H\u1ed3 s\u01a1 kh\u00e1ch ch\u01b0a c\u00f3 s\u1ed1 \u0111i\u1ec7n tho\u1ea1i. Ch\u1ec9 xin th\u00f4ng tin li\u00ean h\u1ec7 khi th\u1ef1c s\u1ef1 c\u1ea7n nh\u00e2n vi\u00ean theo d\u00f5i.';
  const invoiceProfile = [
    customer?.company_name ? `tên công ty: ${customer.company_name}` : '',
    customer?.tax_code ? `mã số thuế: ${customer.tax_code}` : '',
    customer?.company_address ? `địa chỉ công ty: ${customer.company_address}` : '',
    customer?.invoice_email ? `email nhận hóa đơn: ${customer.invoice_email}` : ''
  ].filter(Boolean).join('; ');
  const existingContactInstruction = [
    baseContactInstruction,
    'Mã số thuế (MST) là mã của doanh nghiệp, không phải số điện thoại. Tên công ty không phải tên khách, không dùng tên công ty hay tên người đại diện để xưng hô với khách.',
    invoiceProfile ? `Thông tin xuất hóa đơn khách đã gửi: ${invoiceProfile}.` : ''
  ].filter(Boolean).join(' ');
  const structuredIntentForPrompt = JSON.stringify(resolvedConversationContext.customer_intent || {});
  const customerInfo = extractContactInfo(userText);
  const customerInfoSituation = customerInfo.isInvoiceInfo
    ? 'invoice'
    : (isPhoneCorrection(userText) && !customerInfo.phone ? 'phone_correction' : '');
  if (customerInfoSituation) {
    return composeCustomerInfoReply({
      situation: customerInfoSituation,
      info: customerInfo,
      userText,
      history,
      lang: messageLanguage,
      sourceKey,
      customerBrand,
      contactInstruction: existingContactInstruction,
      conversationContext: resolvedConversationContext
    });
  }
  // RAG_ENGINE=v2: one search for the whole message (src/knowledge). Fixed replies stay only for
  // requests they answer for certain; the model answers everything else from what was found.
  const knowledge = ragEngine() === 'v2'
    ? await findKnowledge({ userText, history, conversationContext: resolvedConversationContext, sourceKey })
    : null;
  const namesProduct = knowledge?.kind === 'products' && knowledge.items.length > 0;
  const onlyContactInfo = !knowledge || (customerInfo.phone && knowledge.kind !== 'products' && !detectOrderSupportTopic(userText));

  const contactInfoReply = onlyContactInfo ? buildContactInfoReply(userText, messageLanguage) : null;
  if (contactInfoReply) {
    return {
      reply: contactInfoReply,
      aiUsed: 0,
      aiError: false,
      aiSource: 'rule_contact_info',
      ragProducts: []
    };
  }

  if (isConversationStopRequest(userText)) {
    return {
      reply: buildConversationStopReply(messageLanguage, customerBrand),
      aiUsed: 0,
      aiError: false,
      aiSource: 'rule_conversation_stop',
      searchQuery: '',
      ragProducts: [],
      conversationContext: resolvedConversationContext
    };
  }

  if (knowledge ? asksShopContact(userText) && !namesProduct : isStoreContactRequest(userText)) return storeInfoResult(sourceKey, messageLanguage, userText);

  // "Em cảm ơn ạ": a short thanks, no search and no model (see shortFollowUp.js).
  if (messageLanguage === 'vi' && isThanksOnly(userText)) {
    return {
      reply: thanksReply({ history, customerBrand }),
      aiUsed: 0,
      aiError: false,
      aiSource: 'rule_thanks',
      searchQuery: '',
      ragProducts: [],
      conversationContext: resolvedConversationContext
    };
  }

  if (messageLanguage === 'vi' && intent !== 'human' && !multiItemQuoteRequest) {
    const entry = await pickServiceFaq({ userText, sourceKey, history });
    if (entry) {
      return {
        ...await composeServiceFaqReply({ userText, history, sourceKey, customerBrand, entry }),
        conversationContext: resolvedConversationContext
      };
    }
  }

  const orderSupport = knowledge ? null : buildOrderSupportAnswer({ userText, sourceKey, lang: messageLanguage });
  if (orderSupport) {
    return {
      reply: orderSupport.reply,
      aiUsed: 0,
      aiError: false,
      aiSource: 'rule_order_support',
      ragProducts: [],
      handoff: orderSupport.handoff,
      conversationContext: resolvedConversationContext
    };
  }

  if (intent === 'human' && (!knowledge || asksForPerson(userText))) {
    return {
      reply: buildHumanRequestReply(userText, messageLanguage, channel, customerBrand, customerPhone),
      aiUsed: 0,
      aiError: false,
      aiSource: 'rule_human_handoff',
      ragProducts: []
    };
  }

  if (knowledge ? asksWhatShopSells(userText) && !namesProduct : intent === 'catalog_info' || isCatalogScopeQuestion(userText)) {
    return {
      reply: buildCatalogOverviewReply({ lang: messageLanguage, scopeBrand, products: scopedProducts, sourceKey, customerBrand }),
      aiUsed: 0,
      aiError: false,
      aiSource: 'rule_catalog_overview',
      ragProducts: []
    };
  }

  const resolvedMultiItemQuote = multiItemQuoteRequest || Boolean(resolvedConversationContext.customer_intent?.multi_item_quote);
  if (resolvedMultiItemQuote && !knowledge) {
    const quote = buildMultiItemQuoteReply({
      userText,
      sourceKey,
      customerBrand,
      conversationContext: resolvedConversationContext
    });
    return {
      reply: quote.reply,
      aiUsed: 0,
      aiError: false,
      aiSource: 'rule_multi_item_quote_handoff',
      searchQuery: userText,
      ragProducts: quote.products,
      handoff: quote.handoff,
      conversationContext: resolvedConversationContext
    };
  }

  // v2: most messages with "hóa đơn", "ship", "thanh toán" are about the customer's own order, so the
  // model gets the matching policy next to the chat instead of only that policy.
  const policyRuleReply = buildPolicyRuleReply(userText, messageLanguage, sourceKey, customerBrand, intent);
  if (policyRuleReply && (!knowledge || (!namesProduct && (policyRuleReply.handoff?.needed || policyRuleReply.topic === 'installment')))) {
    return composePolicyReply({ userText, history, lang: messageLanguage, sourceKey, customerBrand, policy: policyRuleReply });
  }

  const technicalSupportReply = knowledge ? null : await buildTechnicalSupportReply({
    userText,
    history,
    sourceKey,
    sourceConfig,
    lang: messageLanguage,
    customerBrand,
    conversationContext: resolvedConversationContext
  });
  if (technicalSupportReply) {
    return {
      reply: technicalSupportReply.reply,
      aiUsed: technicalSupportReply.aiUsed,
      aiError: false,
      aiSource: technicalSupportReply.aiSource,
      searchQuery: userText,
      ragProducts: technicalSupportReply.products,
      webSources: technicalSupportReply.webSources,
      webSearchRequests: technicalSupportReply.webSearchRequests,
      handoff: technicalSupportReply.handoff,
      conversationContext: resolvedConversationContext
    };
  }

  const replacementPartReply = knowledge ? null : buildReplacementPartReply(
    userText,
    sourceKey,
    messageLanguage,
    customerBrand
  );
  if (replacementPartReply) {
    return {
      reply: replacementPartReply.reply,
      aiUsed: 0,
      aiError: false,
      aiSource: 'rule_replacement_part',
      searchQuery: userText,
      ragProducts: replacementPartReply.products,
      handoff: replacementPartReply.handoff,
      conversationContext: resolvedConversationContext
    };
  }

  if (!knowledge && !policyQuestion && !guidanceQuestion && !specsQuestion) {
    const listLookup = buildProductListLookupReply(userText, sourceKey, messageLanguage, customerBrand);
    if (listLookup) {
      return {
        reply: listLookup.reply,
        aiUsed: 0,
        aiError: false,
        aiSource: 'direct_product_list_lookup',
        searchQuery: listLookup.items.join(' | '),
        ragProducts: listLookup.products,
        conversationContext: resolvedConversationContext
      };
    }
  }

  if (intent === 'store_info' && !knowledge) return storeInfoResult(sourceKey, messageLanguage);

  // v2: goods the shop does not sell are only refused when a search for goods found nothing.
  const foundNothing = !knowledge || (knowledge.kind === 'products' && !knowledge.items.length);
  const localizedRuleReply = knowledge && intent !== 'greeting' ? null : buildLocalizedRuleReply(intent, userText, messageLanguage, scopeBrand, customerBrand);
  if (localizedRuleReply) {
    return {
      reply: localizedRuleReply,
      aiUsed: 0,
      aiError: false,
      aiSource: 'rule',
      ragProducts: []
    };
  }

  if (intent === 'unsupported' && foundNothing) {
    const unsupportedLabel = productQueryLabel(userText) || 'sản phẩm đó';
    return {
      reply: buildUnsupportedReply({ label: unsupportedLabel, lang: messageLanguage, sourceKey, customerBrand }),
      aiUsed: 0,
      aiError: false,
      aiSource: 'rule',
      ragProducts: []
    };
  }

  if (foundNothing && isClearlyOutOfScopeProductRequest(userText, intent, sourceKey)) {
    const unsupportedLabel = productQueryLabel(userText) || 'sản phẩm đó';
    return {
      reply: buildUnsupportedReply({ label: unsupportedLabel, lang: messageLanguage, sourceKey, customerBrand }),
      aiUsed: 0,
      aiError: false,
      aiSource: 'rule_out_of_scope_product',
      searchQuery: userText,
      ragProducts: [],
      conversationContext: resolvedConversationContext
    };
  }

  // A photo that names its model ("BOYA Link 3") already says which product is meant.
  if (
    !knowledge
    && resolvedConversationContext.needs_clarification
    && !policyQuestion
    && !imageProductName(userText)
    && (guidanceQuestion || specsQuestion || isFollowUpLinkRequest(userText) || ['product_specs', 'price'].includes(intent))
  ) {
    return composeClarificationReply({
      userText,
      history,
      lang: messageLanguage,
      sourceKey,
      customerBrand,
      contactInstruction: existingContactInstruction,
      options: resolvedConversationContext.clarification_options || [],
      fallback: buildClarificationReply(resolvedConversationContext, messageLanguage),
      fallbackSource: 'rule_context_clarification',
      searchQuery: userText,
      conversationContext: resolvedConversationContext
    });
  }
  const directPriceReply = knowledge ? null : buildDirectPriceReply(userText, {
    sourceKey,
    conversationContext: resolvedConversationContext,
    requestedCategory: resolvedConversationContext.requested_category || inferRequestedCategory(userText)
  });
  if (directPriceReply) {
    return {
      reply: directPriceReply.reply,
      aiUsed: 0,
      aiError: false,
      aiSource: directPriceReply.source,
      searchQuery: userText,
      ragProducts: directPriceReply.products,
      ...(directPriceReply.handoff ? { handoff: directPriceReply.handoff } : {})
    };
  }

  if (isCatalogRecommendationQuery(userText) && (!knowledge || (!namesProduct && !knowledge.group))) {
    const products = pickRandomProducts(loadProducts({ sourceKey }), 3);
    if (products.length) {
      return {
        reply: buildCatalogRecommendationReply(products, messageLanguage, scopeBrand),
        aiUsed: 0,
        aiError: false,
        aiSource: 'rule_random_catalog_recommendations',
        searchQuery: userText,
        ragProducts: products
      };
    }
  }

  if (intent === 'human' && hasPhoneNumber(userText) && !knowledge) {
    return {
      reply: 'Dạ em đã nhận được số điện thoại của anh/chị. Em sẽ chuyển thông tin cho nhân viên KingCom liên hệ tư vấn sớm ạ.',
      aiUsed: 0,
      aiError: false,
      aiSource: 'rule_phone_handoff',
      ragProducts: []
    };
  }

  if (intent === 'greeting' || (intent === 'human' && !knowledge)) {
    const sourceContext = [
      sourceGroup ? `Nguồn: ${sourceGroup}` : '',
      sourceName ? `Tên nguồn: ${sourceName}` : '',
      `Tên thương hiệu giao tiếp bắt buộc: ${customerBrand}`,
      sourceKey ? `Source key: ${sourceKey}` : ''
    ].filter(Boolean).join('\n');

    const greetingPrompt = `Bạn là nhân viên tư vấn của ${customerBrand}. ${storeIntroPromptLine(sourceKey)} Trả lời tiếng Việt, ngắn gọn, thân thiện, tự nhiên như người thật đang chat với khách.

${buildContactPromptBlock(sourceKey)}

${sourceContext ? `Nguồn dữ liệu hiện tại:\n${sourceContext}\n` : ''}
${existingContactInstruction}

Ý định: ${intent}
${intent === 'human' ? 'Khách yêu cầu gặp nhân viên.' : 'Khách đang chào hỏi.'}

Quy tắc giọng nói:
- Không tự xưng là AI, bot, trợ lý ảo, hệ thống tự động.
- Xưng "em" hoặc "${customerBrand}", gọi khách là "anh/chị" khi phù hợp.
- Chỉ dùng tên thương hiệu "${customerBrand}" khi nói với khách. Không tự nhận là thương hiệu khác.
- Khi giới thiệu cửa hàng, chỉ dùng đúng phần "Giới thiệu cửa hàng" ở trên; không tự liệt kê ngành hàng khác.
- Nếu không chắc thông tin, nói "em kiểm tra thêm" hoặc "em chuyển nhân viên phụ trách kiểm tra", không nói "AI không biết".
- Không cười, trêu, chê hoặc nói khách "nhầm lẫn gì đây"; nếu câu hỏi ngoài phạm vi, hãy giải thích lịch sự và gợi ý nhóm sản phẩm phù hợp.
- Không nói mình là "giao diện tự động" hoặc "không thể trao đổi trực tiếp".
- Không tự thêm mẫu trống như "Số điện thoại: ____".
- Chỉ nhắc lại số điện thoại khi khách vừa cung cấp hoặc hỏi lại số đã cung cấp; không chèn xác nhận số điện thoại vào câu trả lời không liên quan.

${intent === 'greeting'
          ? 'Chào lại khách ngắn gọn, hỏi khách cần hỗ trợ gì. KHÔNG liệt kê sản phẩm, KHÔNG gợi ý sản phẩm cụ thể.'
          : 'Ghi nhận yêu cầu. Hỏi khách để lại số điện thoại để nhân viên liên hệ. KHÔNG liệt kê sản phẩm.'}
${buildStaffStylePromptBlock({ userText, intent, channel, lang: messageLanguage })}`;

    try {
      const rawReply = await callOpenAI(
        applyCustomerBranding(greetingPrompt, customerBrand),
        Number(process.env.AI_TIMEOUT_MS || 45000)
      );
      const reply = sanitizeProviderReply(rawReply, buildLocalizedRuleReply(intent, userText, messageLanguage, scopeBrand, customerBrand));
      return { reply, aiUsed: 1, aiError: false, aiSource: 'provider', ragProducts: [] };
    } catch (e) {
      console.error('OpenAI greeting error:', e.message);
      return {
        reply: intent === 'greeting'
          ? 'Xin chào! KingCom có thể hỗ trợ bạn tìm sản phẩm, báo giá, giao hàng hoặc bảo hành ạ.'
          : 'Dạ mình đã ghi nhận yêu cầu gặp nhân viên. Anh/chị vui lòng để lại số điện thoại để KingCom liên hệ tư vấn nhanh nhất nhé.',
        aiUsed: 0,
        aiError: true,
        aiErrorMessage: e.message,
        aiSource: 'fallback',
        ragProducts: []
      };
    }
  }

  if (isBroadConsultationRequest(userText, intent) && !guidanceQuestion && !policyQuestion
    && (!knowledge || (!knowledge.items.length && !knowledge.group && !/\b(?:nay|do|kia)\b/.test(normalize(userText))))) {
    return {
      reply: buildBroadConsultationReply(messageLanguage, customerBrand),
      aiUsed: 0,
      aiError: false,
      aiSource: 'rule_context_clarification',
      searchQuery: userText,
      ragProducts: [],
      conversationContext: resolvedConversationContext
    };
  }

  if (knowledge) {
    return composeKnowledgeReply({
      knowledge, channel, userText, history, customer, intent, sourceKey, scopeBrand, customerBrand, messageLanguage,
      policy: policyRuleReply, contactInstruction: existingContactInstruction, conversationContext: resolvedConversationContext
    });
  }

  // A short message that names no product ("ok ạ", "nhầm đơn rồi ạ", an address, "cả 2") or only
  // the customer's camera/phone ("Nikon Z6") is answered from the conversation: no new catalog
  // search, only the product being discussed (see shortFollowUp.js).
  const followUpDevice = deviceOnlyName(userText);
  const contextOnlyFollowUp = messageLanguage === 'vi' && !policyQuestion && !productUrlQuestion && (Boolean(followUpDevice) || isContextOnlyFollowUp({
    userText,
    intent,
    signals: resolvedConversationContext.customer_intent?.signals || {},
    modelTokens: requestedModelTokens(userText),
    asksForProducts: Boolean(guidanceQuestion || opinionQuestion || resolvedConversationContext.alternative_product_request
      || resolvedConversationContext.new_category_request || isAlternativeProductRequest(userText)
      || extractMaxPrice(userText) || isStartingPriceQuery(userText) || inferRequestedCategory(stripInternalAnalysis(userText)))
  }));
  if (contextOnlyFollowUp) {
    const current = resolvedConversationContext.current_product_name
      ? resolveOpinionProducts({
          userText: '',
          products: [],
          conversationContext: {
            current_product_name: resolvedConversationContext.current_product_name,
            current_product_sku: resolvedConversationContext.current_product_sku,
            current_product_url: resolvedConversationContext.current_product_url
          },
          sourceKey
        }).slice(0, 1).map(product => applyAskedVariant(product, userText))
      : [];
    return composeContextFollowUpReply({
      channel, userText, history, customer, intent, sourceKey, sourceName, sourceGroup, customerBrand, messageLanguage,
      contactInstruction: existingContactInstruction,
      products: current,
      note: followUpDevice ? deviceNote(followUpDevice, resolvedConversationContext.current_product_name) : CONTEXT_ONLY_NOTE,
      conversationContext: resolvedConversationContext
    });
  }

  let searchQuery = buildSearchQuery(userText, history, customer, resolvedConversationContext);
  // "ngoài hãng Ulanzi": search the product type, then drop that brand (fetch more first,
  // because the excluded brand can fill the top results).
  const excludedBrand = String(resolvedConversationContext.excluded_brand || '').trim();
  const notExcludedBrand = product => !excludedBrand
    || !normalize(`${product.vendor || ''} ${product.brand || ''} ${product.name || product.title || ''}`).includes(normalize(excludedBrand));
  if (excludedBrand) {
    searchQuery = categorySearchTerms(resolvedConversationContext.requested_category)
      || normalize(searchQuery).replace(new RegExp(`\\b${normalize(excludedBrand)}\\b`, 'g'), ' ').trim()
      || searchQuery;
  }
  // The model the customer named beats the guessed product category (see rag.js).
  const namedModelsForCategory = requestedModelTokens(userText);
  const namedModelProduct = product => namedModelsForCategory.length > 0
    && productMatchesRequestedModel(product, namedModelsForCategory);
  const fitsRequiredCategory = product => matchesRequiredCategory(product, resolvedConversationContext.requested_category)
    || namedModelProduct(product);
  const retrievalOptions = {
    sourceKey,
    topK: policyQuestion ? 0 : ((guidanceQuestion || specsQuestion) ? 1 : (excludedBrand ? 60 : 12)),
    variantText: userText,
    includeDescriptions: true,
    descriptionMaxChars: specsQuestion ? 3500 : 800,
    requiredCategory: resolvedConversationContext.requested_category || '',
    categoryExempt: namedModelProduct,
    requireIdentityMatch: !isStartingPriceQuery(userText)
      && (isAvailabilityQuestion(userText) || isShortSpecificFollowUp(userText) || specsQuestion)
  };
  let retrieval = buildContext(searchQuery, retrievalOptions);
  let { context, products } = retrieval;
  if (retrievalOptions.requiredCategory) {
    products = products.filter(fitsRequiredCategory);
  }
  if (resolvedConversationContext.alternative_product_request) {
    products = products.filter(product => !isSameProduct(product, resolvedConversationContext));
  }
  products = products.filter(notExcludedBrand);
  if (
    !policyQuestion
    && !products.length
    && ['buy', 'price', 'product_search', 'product_specs', 'order'].includes(intent)
  ) {
    const broaderQuery = resolvedConversationContext.alternative_product_request
      ? buildAlternativeSearchQuery(userText, resolvedConversationContext)
      : buildBroaderSearchQuery(userText, resolvedConversationContext, scopeBrand);
    if (broaderQuery && normalize(broaderQuery) !== normalize(searchQuery)) {
      retrieval = buildContext(broaderQuery, {
        ...retrievalOptions,
        requireIdentityMatch: false
      });
      // The broader search drops the name match, so it can return any product of the brand.
      // When the customer named a model (FS-300B), only keep results that carry it.
      const namedModels = requestedModelTokens(userText);
      if (namedModels.length && !retrieval.products.some(product => productMatchesRequestedModel(product, namedModels))) {
        retrieval = { ...retrieval, products: [] };
      }
      if (retrieval.products.length) {
        searchQuery = broaderQuery;
        ({ context, products } = retrieval);
        if (retrievalOptions.requiredCategory) {
          products = products.filter(fitsRequiredCategory);
        }
        if (resolvedConversationContext.alternative_product_request) {
          products = products.filter(product => !isSameProduct(product, resolvedConversationContext));
        }
        products = products.filter(notExcludedBrand);
      }
    }
  }
  if (
    !policyQuestion
    && !products.length
    && (
      resolvedConversationContext.current_product_url
      || resolvedConversationContext.current_product_sku
      || resolvedConversationContext.customer_intent?.product_url
      || resolvedConversationContext.customer_intent?.product_sku
    )
  ) {
    const explicitProducts = resolveOpinionProducts({
      userText,
      products: [],
      conversationContext: resolvedConversationContext,
      sourceKey
    }).slice(0, 1);
    if (explicitProducts.length) {
      products = explicitProducts.map(product => applyAskedVariant(product, userText));
      context = products.map((product, index) => productLine(product, index + 1)).join('\n\n');
    }
  }
  // Nothing found for a product question: let a small model rewrite the words ("telesin
  // 18prm len 2x" -> "Telesin lens 2x cho iPhone 18 Pro Max") and search once more.
  if (
    !products.length
    && !policyQuestion
    && !guidanceQuestion
    && hasSpecificProductQuery(userText, intent)
    && searchRewriteMode() !== 'off'
  ) {
    const rewritten = await rewriteSearchQuery({ userText: stripInternalAnalysis(userText) || userText, history });
    let found = [];
    if (rewritten && normalize(rewritten) !== normalize(searchQuery)) {
      const retry = buildContext(rewritten, { ...retrievalOptions, requireIdentityMatch: false });
      // A model in the rewrite (or one the customer named) must be carried by what is kept.
      const rewriteModels = [...new Set([...requestedModelTokens(rewritten), ...namedModelsForCategory])];
      found = (retry.products || [])
        .filter(fitsRequiredCategory)
        .filter(notExcludedBrand)
        .filter(product => !resolvedConversationContext.alternative_product_request || !isSameProduct(product, resolvedConversationContext))
        .filter(product => !rewriteModels.length || productMatchesRequestedModel(product, rewriteModels));
      if (found.length && searchRewriteMode() === 'on') {
        searchQuery = rewritten;
        products = found;
        context = retry.context;
      }
    }
    logSearchRewrite({
      userText: String(userText || '').slice(0, 300),
      searchQuery: String(searchQuery || '').slice(0, 200),
      rewritten,
      found: found.slice(0, 3).map(product => product.sku || product.name),
      used: searchRewriteMode() === 'on' && found.length > 0
    });
  }
  const retrievalUncertainty = assessRetrievalUncertainty({
    userText,
    intent,
    conversationContext: resolvedConversationContext,
    products
  });
  if (retrievalUncertainty && !guidanceQuestion && !policyQuestion && !opinionQuestion) {
    const clarificationContext = {
      ...resolvedConversationContext,
      needs_clarification: true,
      clarification_reason: retrievalUncertainty.reason,
      clarification_options: retrievalUncertainty.products.map(product => ({
        current_product_id: product.sku || product.url || product.name || '',
        current_product_name: product.name || product.title || '',
        current_product_sku: product.sku || '',
        current_product_url: product.url || product.link || product.product_url || '',
        current_brand: product.vendor || product.brand || ''
      }))
    };
    return composeClarificationReply({
      userText,
      history,
      lang: messageLanguage,
      sourceKey,
      customerBrand,
      contactInstruction: existingContactInstruction,
      options: retrievalUncertainty.products || [],
      categories: retrievalUncertainty.reason === 'ambiguous_category' ? retrievalUncertainty.categories : [],
      fallback: buildRetrievalClarificationReply(retrievalUncertainty, messageLanguage, customerBrand),
      fallbackSource: 'rule_retrieval_clarification',
      searchQuery,
      conversationContext: clarificationContext
    });
  }
  // A link naming a variant (?variant=<id>) is answered with that variant's price and stock.
  products = applyLinkedVariants(products, userText);
  const variantNote = linkedVariantNote(products);
  if (variantNote) context = [variantNote, context].filter(Boolean).join('\n\n');
  const productPageContext = productUrlQuestion
    ? await readProductPageContext(userText, { products })
    : { ok: false, skipped: 'no_product_url' };
  if (productPageContext.error) {
    console.warn('Product page fetch skipped after error:', productPageContext.error);
  }
  if (guidanceQuestion && products.length) {
    const webGuidance = await answerProductGuidanceFromWeb({
      userText,
      history,
      products,
      sourceConfig,
      customerBrand,
      language: messageLanguage
    });
    if (webGuidance.ok) {
      return {
        reply: webGuidance.reply,
        aiUsed: 1,
        aiError: false,
        aiSource: 'provider_web_guidance',
        searchQuery,
        ragProducts: products.slice(0, 1),
        webSources: webGuidance.webSources,
        webSearchRequests: webGuidance.webSearchRequests,
        conversationContext: resolvedConversationContext
      };
    }
    if (webGuidance.error) {
      console.warn('Product guidance web search skipped after error:', webGuidance.error);
    }
  }
  // Specs are answered straight from the catalog only for the model the customer named.
  const specsProductMatches = productMatchesRequestedModel(products[0], requestedModelTokens(userText));
  const compatibilityReply = specsQuestion && products.length && specsProductMatches
    ? buildCompatibilityEvidenceReply(products, userText, messageLanguage)
    : null;
  if (compatibilityReply) {
    return {
      reply: compatibilityReply,
      aiUsed: 0,
      aiError: false,
      aiSource: 'direct_catalog_compatibility',
      searchQuery,
      ragProducts: products.slice(0, 1),
      conversationContext: resolvedConversationContext
    };
  }
  const catalogSpecsReply = specsQuestion && products.length && specsProductMatches
    ? buildProductSpecsEvidenceReply(products, userText, messageLanguage)
    : null;
  if (catalogSpecsReply) {
    return {
      reply: catalogSpecsReply,
      aiUsed: 0,
      aiError: false,
      aiSource: 'direct_catalog_product_specs',
      searchQuery,
      ragProducts: products.slice(0, 1),
      conversationContext: resolvedConversationContext
    };
  }
  if (specsQuestion && products.length && specsProductMatches && !catalogHasClearSpecs(products[0])) {
    const webSpecs = await answerProductSpecsFromWeb({
      userText,
      history,
      products,
      sourceConfig,
      customerBrand,
      language: messageLanguage
    });
    if (webSpecs.ok) {
      return {
        reply: webSpecs.reply,
        aiUsed: 1,
        aiError: false,
        aiSource: 'provider_web_product_specs',
        searchQuery,
        ragProducts: products.slice(0, 1),
        webSources: webSpecs.webSources,
        webSearchRequests: webSpecs.webSearchRequests,
        conversationContext: resolvedConversationContext
      };
    }
    if (webSpecs.error) {
      console.warn('Product specs web search skipped after error:', webSpecs.error);
    }
  }
  // "Is X good?" is answered by the model from the products found; the fixed assessment text
  // could only paste catalog fields and praised whatever product came first.
  if (opinionQuestion && isComparisonQuestion(userText)) {
    const opinionReply = buildOpinionReply({
      userText,
      products,
      conversationContext: resolvedConversationContext,
      sourceKey,
      lang: messageLanguage,
      customerBrand
    });
    if (opinionReply?.reply) {
      return {
        reply: opinionReply.reply,
        aiUsed: 0,
        aiError: false,
        aiSource: opinionReply.aiSource || 'rule_opinion',
        searchQuery,
        ragProducts: opinionReply.ragProducts || products.slice(0, 2),
        conversationContext: resolvedConversationContext
      };
    }
  }
  if (isPreviousAdviceComplaint(userText) && !guidanceQuestion && !policyQuestion) {
    return {
      reply: buildPreviousAdviceCorrectionReply(userText, products, scopeBrand),
      aiUsed: 0,
      aiError: false,
      aiSource: 'rule_previous_advice_correction',
      searchQuery,
      ragProducts: products,
      conversationContext: resolvedConversationContext
    };
  }
  if (
    resolvedConversationContext.alternative_product_request
    && products.length
    && products.every(product => matchesRequiredCategory(product, resolvedConversationContext.requested_category))
    && !guidanceQuestion
    && !policyQuestion
  ) {
    return composeProductListReply({
      kind: 'alternative',
      userText, history, products, lang: messageLanguage, sourceKey, customerBrand, intent, channel,
      contactInstruction: existingContactInstruction,
      category: resolvedConversationContext.requested_category,
      excludedBrand,
      base: { searchQuery, ragProducts: products.slice(0, 6), conversationContext: resolvedConversationContext },
      fallback: buildAlternativeProductsReply(products, messageLanguage, customerBrand),
      fallbackSource: 'rule_alternative_products'
    });
  }
  const budgetProductReply = (!guidanceQuestion && !policyQuestion && ['buy', 'price', 'product_search', 'order'].includes(intent))
    ? buildBudgetProductReply(userText, products, scopeBrand, customerPhone)
    : null;
  if (budgetProductReply) {
    const budgetProducts = productsWithinBudget(userText, products);
    return {
      reply: budgetProductReply,
      aiUsed: 0,
      aiError: false,
      aiSource: 'direct_budget_lookup',
      searchQuery,
      ragProducts: budgetProducts.slice(0, 3),
      conversationContext: resolvedConversationContext
    };
  }
  if (
    !guidanceQuestion
    && !policyQuestion
    && ['buy', 'price', 'product_search', 'order'].includes(intent)
    && extractMaxPrice(userText)
    && resolvedConversationContext.requested_category
    && products.length
    && !productsWithinBudget(userText, products).length
  ) {
    return {
      reply: buildCategoryNoMatchReply(
        resolvedConversationContext.requested_category,
        userText,
        messageLanguage,
        customerBrand
      ),
      aiUsed: 0,
      aiError: false,
      aiSource: 'rule_category_no_match',
      searchQuery,
      ragProducts: [],
      conversationContext: resolvedConversationContext
    };
  }
  const startingPriceReply = (!guidanceQuestion && !policyQuestion && ['buy', 'price', 'product_search', 'order'].includes(intent))
    ? buildStartingPriceReply(userText, products, scopeBrand)
    : null;
  if (startingPriceReply) {
    return {
      reply: startingPriceReply,
      aiUsed: 0,
      aiError: false,
      aiSource: 'direct_starting_price_lookup',
      searchQuery,
      ragProducts: products.slice(0, 3),
      conversationContext: resolvedConversationContext
    };
  }
  if (
    resolvedConversationContext.new_category_request
    && resolvedConversationContext.requested_category
    && products.length
    && !guidanceQuestion
    && !policyQuestion
    && !opinionQuestion
  ) {
    return composeProductListReply({
      kind: 'list',
      userText, history, products, lang: messageLanguage, sourceKey, customerBrand, intent, channel,
      contactInstruction: existingContactInstruction,
      category: resolvedConversationContext.requested_category,
      excludedBrand,
      base: { searchQuery, ragProducts: products.slice(0, 6), conversationContext: resolvedConversationContext },
      fallback: buildCategoryProductsReply(products, resolvedConversationContext.requested_category, messageLanguage, customerBrand),
      fallbackSource: 'rule_need_category_products'
    });
  }
  if (
    resolvedConversationContext.requested_category
    && !products.length
    && extractMaxPrice(userText)
    && !guidanceQuestion
    && !policyQuestion
  ) {
    return {
      reply: buildCategoryNoMatchReply(
        resolvedConversationContext.requested_category,
        userText,
        messageLanguage,
        customerBrand
      ),
      aiUsed: 0,
      aiError: false,
      aiSource: 'rule_category_no_match',
      searchQuery,
      ragProducts: [],
      conversationContext: resolvedConversationContext
    };
  }
  if (!products.length && hasSpecificProductQuery(userText, intent) && !guidanceQuestion && !policyQuestion) {
    return composeProductListReply({
      kind: 'no_match',
      userText, history, products: [], lang: messageLanguage, sourceKey, customerBrand, intent, channel,
      contactInstruction: existingContactInstruction,
      base: { searchQuery, ragProducts: [], conversationContext: resolvedConversationContext },
      fallback: buildNoCatalogMatchReply(userText, messageLanguage, scopeBrand),
      fallbackSource: 'rule_no_catalog_match'
    });
  }
  const availabilityReply = policyQuestion ? null : buildAvailabilityReply(userText, products);
  if (availabilityReply) {
    return {
      reply: availabilityReply,
      aiUsed: 0,
      aiError: false,
      aiSource: 'direct_availability_lookup',
      searchQuery,
      ragProducts: products.slice(0, 1),
      conversationContext: resolvedConversationContext
    };
  }
  if (scopeBrand && products.length && ['buy', 'price', 'product_search', 'order'].includes(intent) && !guidanceQuestion && !policyQuestion) {
    return composeProductListReply({
      kind: 'list',
      userText, history, products, lang: messageLanguage, sourceKey, customerBrand, intent, channel,
      contactInstruction: existingContactInstruction,
      category: resolvedConversationContext.requested_category,
      excludedBrand,
      base: { searchQuery, ragProducts: products.slice(0, 6), conversationContext: resolvedConversationContext },
      fallback: buildScopedProductsReply(products, userText, scopeBrand),
      fallbackSource: 'rule_scoped_products'
    });
  }
  const historyText = (history || []).slice(-8).map(m => `[${m.sender_type === 'customer' ? 'Khách hàng' : 'KingCom'}]: ${m.text}`).join('\n');
  const languageInstruction = messageLanguage === 'en'
    ? 'Khach dang dung tieng Anh. Tra loi bang tieng Anh tu nhien, ngan gon. Khong chuyen sang tieng Viet tru khi khach doi ngon ngu.'
    : messageLanguage === 'zh'
      ? 'Khach dang dung tieng Trung Quoc. Tra loi bang tieng Trung Quoc gian the, ngan gon, tu nhien. Khong chuyen sang tieng Viet tru khi khach doi ngon ngu.'
      : 'Khach dang dung tieng Viet. Tra loi tieng Viet ngan gon, than thien, tu nhien.';
  const productPageReference = productPageContext.ok
    ? `Noi dung doc tu link san pham khach gui (${productPageContext.url}):\n${productPageContext.text}`
    : '';
  const brandKnowledge = policyQuestion ? '' : brandFaqText({ userText, sourceKey, conversationContext: resolvedConversationContext });
  const guardrailContext = [
    context,
    brandKnowledge
      ? `Kien thuc chung theo hang (da duyet). Chi dung phan dung cau khach hoi, dien dat lai ngan gon; thong so, gia, ton kho cua san pham trong catalog luon duoc uu tien; khong hoi lai model neu khach da noi:\n${brandKnowledge}\n`
      : '',
    productPageReference,
    '',
    'Bat buoc tuan thu:',
    languageInstruction,
    structuredIntentForPrompt ? `Phan tich tin nhan dang JSON: ${structuredIntentForPrompt}` : '',
    '- Tra loi cung ngon ngu voi tin nhan moi nhat cua khach.',
    '- Chi nhac den san pham co trong muc "San pham lien quan"; khong tu them san pham khac.',
    '- Neu khach chi hoi mot model/san pham cu the, tra loi tap trung dung model do.',
    '- Khong khang dinh con hang/co san/in stock neu du lieu khong co ton kho; chi noi san pham co trong catalog va de nghi nhan vien kiem tra ton kho.',
    '- Tuyet doi khong noi so luong ton kho cu the; chi noi "con hang" hoac "het hang" theo muc Tinh trang hang.',
    policyQuestion
      ? '- Khach dang hoi VAT/hoa don/bao hanh/doi tra/chinh sach. Chi tra loi theo FAQ va Chinh sach trong du lieu tham khao. Khong liet ke san pham moi, khong dinh link san pham, khong doi sang mau san pham khac. Neu can xac nhan theo model/don hang, noi da chuyen nhan vien KingCom kiem tra.'
      : '',
    opinionQuestion && !isComparisonQuestion(userText)
      ? '- Khach hoi san pham/thuong hieu co tot khong. Cau dau tien phai tra loi thang cau hoi (vi du "Dạ, <ten> la lua chon tot cho ..."), roi neu 2-3 diem manh cu the lay tu thong so/mo ta cua san pham trong catalog (chat luong anh sang, cong suat, tinh nang, bao hanh chinh hang neu du lieu co). Khong neu giai thuong, so lieu, so sanh voi hang khac hay nhan xet ma du lieu khong co. Cuoi cung goi y mau phu hop va hoi ngan nhu cau de tu van sat hon.'
      : '',
    guidanceQuestion
      ? '- Khach dang hoi cach su dung san pham. Hay huong dan tung buoc ngan gon, chi tap trung vao model khop nhat. Co the dung kien thuc san pham pho thong de huong dan, nhung khong bia chi tiet ky thuat, nut bam, cong ket noi, phu kien kem theo hoac tinh nang neu khong chac chan. Neu can, hoi them thiet bi khach dang dung hoac de nghi nhan vien KingCom xac nhan.'
      : specsQuestion
        ? '- Khach dang hoi thong so ky thuat cua san pham. Hay uu tien tra loi theo catalog, nhung neu catalog khong ghi ro thi co the dua tren thong tin web/nguon chinh hang duoc cho phep de bo sung thong so. Khong bia, khong doi sang mau khac, va neu khong xac minh duoc thi noi chua xac nhan duoc.'
        : productUrlQuestion
          ? '- Khach gui link san pham. Phai doc va tu van theo san pham trong link/catalog vua khop; khong noi khong co du lieu neu da co san pham khop. Khong chuyen sang san pham khac.'
          : ''
  ].filter(Boolean).join('\n');
  const sourceContext = [
    sourceGroup ? `Nguồn: ${sourceGroup}` : '',
    sourceName ? `Tên nguồn: ${sourceName}` : '',
    `Tên thương hiệu giao tiếp bắt buộc: ${customerBrand}`,
    sourceKey ? `Source key: ${sourceKey}` : ''
  ].filter(Boolean).join('\n');

  const prompt = `Bạn là nhân viên tư vấn của ${customerBrand}. ${storeIntroPromptLine(sourceKey)} Trả lời tiếng Việt, ngắn gọn, thân thiện, tự nhiên như người thật đang chat với khách, đúng dữ liệu.

${buildContactPromptBlock(sourceKey)}

${sourceContext ? `Nguồn dữ liệu hiện tại:\n${sourceContext}\n` : ''}
${scopeBrand ? `Phạm vi fanpage: chỉ tư vấn sản phẩm ${scopeBrand}.\n` : ''}

Kênh: ${channel}
Ý định dự đoán: ${intent}
Thông tin khách đã học: ${customer?.profile_summary || ''}
Sản phẩm khách từng quan tâm: ${customer?.interested_products || '[]'}
Thông tin liên hệ: ${existingContactInstruction}

Lịch sử gần đây:
${historyText}

Truy vấn dùng để tìm sản phẩm: ${searchQuery}

Dữ liệu tham khảo:
${guardrailContext}

Khách hỏi: ${userText}

Quy tắc:
- Bạn là nhân viên thật, hãy xưng "em" hoặc tên thương hiệu "${customerBrand}", gọi khách là "anh/chị". Tuyệt đối không xưng là AI, bot hay trợ lý ảo.
- Nếu khách yêu cầu gặp nhân viên thật trên website, hãy trả lời là bạn đã chuyển thông tin cho bộ phận chuyên trách và họ sẽ hỗ trợ trực tiếp tại đây.
- Chỉ tư vấn sản phẩm có trong catalog và giới thiệu cửa hàng đúng theo phần "Giới thiệu cửa hàng". Từ chối lịch sự nếu khách hỏi ngành hàng không có trong catalog.
- Luôn giữ thái độ chuyên nghiệp, tôn trọng và lịch sự với khách hàng trong mọi tình huống.
- Không cười, trêu, chê hoặc nói khách "nhầm lẫn gì đây"; nếu câu hỏi ngoài phạm vi, hãy giải thích lịch sự và gợi ý hướng phù hợp.
- Không nói mình là "giao diện tự động", "hệ thống tự động" hoặc "không thể trao đổi trực tiếp".
- Không tự thêm mẫu trống như "Số điện thoại: ____".
- Chỉ nhắc lại số điện thoại khi khách vừa cung cấp hoặc hỏi lại số đã cung cấp; không chèn câu xác nhận đã có số điện thoại vào câu trả lời không liên quan.
- BẮT BUỘC chỉ tư vấn dựa trên "Dữ liệu tham khảo". Nếu dữ liệu không có thông tin (giá, tồn kho, bảo hành, model), hãy chủ động xin lỗi, báo "chưa có thông tin" và đề nghị chuyển nhân viên KingCom kiểm tra.
- TUYỆT ĐỐI KHÔNG tự tạo ra (bịa) tên sản phẩm, giá bán, link mua hàng hay chương trình khuyến mãi. Mọi link sản phẩm phải lấy chính xác từ trường Link/url trong "Dữ liệu tham khảo".
- Khi được hỏi ngắn gọn "gửi link", hãy ngầm hiểu là khách muốn link của sản phẩm vừa nhắc đến gần nhất trong lịch sử hội thoại.
- Với các câu hỏi về VAT, hóa đơn, bảo hành, chính sách: Chỉ dựa vào phần FAQ/Policies trong dữ liệu tham khảo để trả lời, không đính kèm sản phẩm mới.
- Nếu danh sách sản phẩm có nhiều lựa chọn phù hợp, hãy liệt kê tối đa 3-5 mẫu, bao gồm: tên sản phẩm, giá và link trực tiếp.
- Nếu có phạm vi fanpage, chỉ giới thiệu các sản phẩm thuộc phạm vi đó.
- Nếu khách muốn mua, chốt đơn hoặc gặp người thật, hãy ghi nhận thông tin và chuyển ngay cho nhân viên hỗ trợ.
- Địa chỉ, hotline, số điện thoại cửa hàng: chỉ dùng đúng phần "Thông tin liên hệ cửa hàng" ở trên, không tự tạo số hay địa chỉ khác.
- Quy tắc liên hệ: ${existingContactInstruction}
${aiRulesText(sourceKey)}
${buildStaffStylePromptBlock({ userText, intent, channel, lang: messageLanguage })}`;

  try {
    const finalLanguageRule = messageLanguage === 'en'
      ? '\n\nFINAL LANGUAGE RULE: Reply in English only. Do not use Vietnamese except product names copied from catalog.'
      : messageLanguage === 'zh'
        ? '\n\nFINAL LANGUAGE RULE: Reply in Simplified Chinese only. Do not use Vietnamese except product names copied from catalog.'
        : '\n\nFINAL LANGUAGE RULE: Reply in Vietnamese only unless the customer switches language.';
    const brandedPrompt = applyCustomerBranding(`${prompt}${finalLanguageRule}`, customerBrand, products);
    const rawReply = await callOpenAI(brandedPrompt, Number(process.env.AI_TIMEOUT_MS || 45000));
    const safeFallback = providerFallbackReply({
      intent,
      userText,
      products,
      conversationContext: resolvedConversationContext,
      messageLanguage,
      customerBrand,
      guidanceQuestion,
      specsQuestion
    });
    const reply = sanitizeProviderReply(rawReply, safeFallback);
    const hasDisallowedUrl = policyQuestion ? hasProductCatalogUrl(reply) : hasUnapprovedProductUrl(reply, products);
    if (hasDisallowedUrl) {
      console.warn('OpenAI response rejected: unapproved product URL');
      return {
        reply: guidanceQuestion
          ? buildProductGuidanceFallbackReply(products, messageLanguage)
          : specsQuestion
            ? buildProductSpecsFallbackReply(products, messageLanguage)
            : providerFallbackReply({
                intent,
                userText,
                products,
                conversationContext: resolvedConversationContext,
                messageLanguage,
                customerBrand,
                guidanceQuestion,
                specsQuestion
              }),
        aiUsed: 1,
        aiError: false,
        aiSource: specsQuestion ? 'guardrail_fallback_product_specs' : 'guardrail_fallback',
        searchQuery,
        ragProducts: products,
        conversationContext: resolvedConversationContext
      };
    }
    return {
      reply: policyQuestion || intent === 'general' ? reply : ensureProductLinks(reply, products),
      aiUsed: 1,
      aiError: false,
      aiSource: specsQuestion ? 'provider_product_specs' : 'provider',
      searchQuery,
      ragProducts: policyQuestion ? [] : products,
      conversationContext: resolvedConversationContext
    };
  } catch (e) {
    console.error('OpenAI async error:', e.message);
    return {
      reply: guidanceQuestion
        ? buildProductGuidanceFallbackReply(products, messageLanguage)
        : specsQuestion
          ? buildProductSpecsFallbackReply(products, messageLanguage)
          : providerFallbackReply({
              intent,
              userText,
              products,
              conversationContext: resolvedConversationContext,
              messageLanguage,
              customerBrand,
              guidanceQuestion,
              specsQuestion
            }),
      aiUsed: 0,
      aiError: true,
      aiErrorMessage: e.message,
      aiSource: specsQuestion ? 'fallback_product_specs' : 'fallback',
      searchQuery,
      ragProducts: policyQuestion ? [] : products,
      conversationContext: resolvedConversationContext
    };
  }
}

function fallbackSummary(messages, customer) {
  const lastCustomer = [...(messages || [])].reverse().find(m => m.sender_type === 'customer');
  const interests = customer?.interested_products || '[]';
  return `Tóm tắt tự động: khách quan tâm ${interests}. Tin nhắn gần nhất: ${lastCustomer?.text || 'chưa rõ'}.`;
}

function normalizeSummaryLanguage(language = 'vi') {
  const lang = String(language || 'vi').toLowerCase();
  if (['en', 'english'].includes(lang)) return 'en';
  if (['zh', 'zh-cn', 'cn', 'chinese'].includes(lang)) return 'zh';
  return 'vi';
}

function summaryLanguageInstruction(language = 'vi') {
  const lang = normalizeSummaryLanguage(language);
  if (lang === 'en') {
    return 'Summarize the customer support conversation below in English, maximum 5 bullet points. Mention: customer need, interested products, buying intent, and follow-up items. Do not invent facts.';
  }
  if (lang === 'zh') {
    return '请用简体中文总结以下客服对话，最多 5 个要点。请说明：客户需求、感兴趣的产品、购买意向、需要跟进的信息。不要编造信息。';
  }
  return 'Tóm tắt hội thoại CSKH dưới đây bằng tiếng Việt, tối đa 5 gạch đầu dòng. Nêu: nhu cầu khách, sản phẩm quan tâm, ý định mua, thông tin cần follow-up. Không bịa dữ liệu.';
}

async function generateReply(payload) {
  const mode = agentMode();
  const eligible = mode !== 'off' && agentEligible(payload);
  let result = null;
  if (mode === 'on' && eligible) {
    try {
      result = await runAgent(payload);
    } catch (e) {
      console.error('Agent reply error, using the old flow:', e.message);
    }
  }
  if (!result) result = await generateReplyRaw(payload);
  if (mode === 'shadow' && eligible) {
    // Runs beside the old flow and only logs; the customer gets the old reply.
    runAgent(payload)
      .then(agent => logShadow({ userText: payload.userText, sourceKey: payload.sourceKey, oldSource: result.aiSource, oldReply: result.reply, agentReply: agent.reply, handoff: agent.handoff || null, trace: agent.agentTrace }))
      .catch(e => logShadow({ userText: payload.userText, sourceKey: payload.sourceKey, oldSource: result.aiSource, oldReply: result.reply, agentError: e.message }));
  }
  logBrandFaqShadow({ userText: payload.userText, sourceKey: payload.sourceKey, result });
  logRagShadow({ userText: payload.userText, history: payload.history, context: payload.conversationContext, sourceKey: payload.sourceKey, result });
  const customerBrand = resolveCustomerBrand(payload);
  const orderHandoff = result.handoff?.needed ? null : orderSupportHandoff(payload.userText);
  return {
    ...result,
    ...(orderHandoff ? { handoff: orderHandoff } : {}),
    customerBrand,
    reply: applyCustomerBranding(result.reply, customerBrand, result.ragProducts)
  };
}

async function summarizeConversation({ messages, customer, language = 'vi', fallbackOnError = true }) {
  const compact = (messages || []).slice(-20).map(m => `${m.sender_type}: ${m.text}`).join('\n');
  if (!compact.trim()) return '';

  const prompt = `Tóm tắt hội thoại CSKH dưới đây bằng tiếng Việt, tối đa 5 gạch đầu dòng. Nêu: nhu cầu khách, sản phẩm quan tâm, ý định mua, thông tin cần follow-up. Không bịa dữ liệu.

Thông tin khách đã học: ${customer?.profile_summary || ''}
Sản phẩm quan tâm: ${customer?.interested_products || '[]'}

Hội thoại:
${compact}`;

  try {
    const localizedPrompt = prompt.replace(/^.*?\r?\n\r?\n/s, `${summaryLanguageInstruction(language)}\n\n`);
    const summary = await callOpenAI(
      localizedPrompt,
      Number(process.env.SUMMARY_TIMEOUT_MS || 30000),
      process.env.SUMMARY_MODEL || undefined
    );
    return summary.slice(0, 2000);
  } catch (e) {
    console.error('OpenAI summary error:', e.message);
    if (!fallbackOnError) throw e;
    return fallbackSummary(messages, customer);
  }
}

function summarizeConversationFast({ messages, customer }) {
  return fallbackSummary(messages, customer);
}

module.exports = {
  generateReply,
  requestedQuantity,
  summarizeConversation,
  summarizeConversationFast,
  detectMessageLanguage,
  extractContactInfo,
  isProductSpecsRequest,
  catalogHasClearSpecs,
  extractCatalogSpecFacts,
  extractCatalogSpecTable,
  buildProductSpecsEvidenceReply,
  buildSearchQuery,
  buildAlternativeSearchQuery,
  buildBroaderSearchQuery,
  sanitizeProviderReply,
  isBroadConsultationRequest,
  buildAlternativeProductsReply,
  assessRetrievalUncertainty,
  buildRetrievalClarificationReply,
  buildProductSpecsFallbackReply,
  buildCompatibilityEvidenceReply,
  buildReplacementPartReply,
  buildTechnicalSupportReply,
  isCommercialPolicyQuestion
};
