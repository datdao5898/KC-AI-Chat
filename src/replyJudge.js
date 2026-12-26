const { detectMessageLanguage, extractCatalogSpecTable } = require('./ai');
const { resolveCustomerBrand } = require('./sourceRegistry');
const { chatCompletion } = require('./llmClient');
const { loadTextFile, stockStatusText } = require('./rag');
const { buildContactPromptBlock, getVerifiedContact } = require('./storeContacts');
const { detectPolicyTopic, policySectionText } = require('./policyAnswers');
const { brandFaqText, pickedServiceFaqText } = require('./brandFaq');
const { normalizeContext, isContextualProductFollowUp, isAlternativeProductRequest } = require('./conversationContext');

function getApiConfig() {
  const model = process.env.OPENAI_JUDGE_MODEL || process.env.OPENAI_MODEL || 'gpt-5.4-mini';
  const maxOutputTokens = Math.max(220, Math.min(Number(process.env.OPENAI_JUDGE_MAX_OUTPUT_TOKENS || 420), 600));
  const timeoutMs = Number(process.env.OPENAI_JUDGE_TIMEOUT_MS || process.env.AI_TIMEOUT_MS || 45000);
  return { model, maxOutputTokens, timeoutMs };
}

async function callOpenAI(prompt, timeoutMs, attempt = 1) {
  const { model, maxOutputTokens } = getApiConfig();
  // Judge stays deterministic because it is a safety decision, not copywriting.
  return chatCompletion({
    model,
    temperature: 0,
    timeoutMs,
    maxOutputTokens: attempt === 1 ? maxOutputTokens : Math.max(maxOutputTokens * 2, 1000),
    maxAttempts: 1,
    reasoningEffort: process.env.OPENAI_JUDGE_REASONING_EFFORT || 'none',
    messages: [
      {
        role: 'system',
        content: 'You are Conversation Auditor, a strict final quality gate for customer support replies. Return only valid JSON.'
      },
      { role: 'user', content: prompt }
    ],
    responseFormat: { type: 'json_object' }
  });
}

function safeJsonParse(text) {
  const raw = String(text || '').trim();
  if (!raw) return null;

  try {
    return JSON.parse(raw);
  } catch {
    const first = raw.indexOf('{');
    const last = raw.lastIndexOf('}');
    if (first >= 0 && last > first) {
      try {
        return JSON.parse(raw.slice(first, last + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

function asBool(value, fallback = false) {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0;
  if (typeof value === 'string') {
    const lower = value.trim().toLowerCase();
    if (['true', '1', 'yes', 'y', 'ok', 'approve', 'approved'].includes(lower)) return true;
    if (['false', '0', 'no', 'n', 'reject', 'rejected'].includes(lower)) return false;
  }
  return fallback;
}

function asNumber(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function normalizeSeverity(value) {
  const raw = String(value || '').trim().toLowerCase();
  if (['low', 'medium', 'high'].includes(raw)) return raw;
  return 'medium';
}

function normalizeTextForCompare(text) {
  return String(text || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[đĐ]/g, 'd')
    .replace(/https?:\/\/\S+/g, ' url ')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenSimilarity(a, b) {
  const left = normalizeTextForCompare(a).split(/\s+/).filter(Boolean);
  const right = normalizeTextForCompare(b).split(/\s+/).filter(Boolean);
  if (!left.length || !right.length) return 0;
  const rightSet = new Set(right);
  const overlap = left.filter(token => rightSet.has(token)).length;
  return overlap / Math.max(left.length, right.length);
}

function compactText(text, maxChars = 800) {
  const value = String(text || '').replace(/\s+/g, ' ').trim();
  if (value.length <= maxChars) return value;
  return `${value.slice(0, Math.max(0, maxChars - 20)).trim()} ...[truncated]`;
}

// The judge gets the products and descriptions the reply was written from (rag.buildContext:
// up to 12 products, descriptions of 800 characters, 3500 for a spec question). With the first
// 5 products and no descriptions it called true facts invented: the Ulanzi BT03 cart in
// product 6, a Zeapon E500 spec from its description (week of 2026-12-01).
const JUDGE_MAX_PRODUCTS = 12;
const JUDGE_DESCRIPTION_CHARS = 800;
const JUDGE_SPEC_DESCRIPTION_CHARS = 3500;

const MATCH_NOTES = {
  exact: 'the model the customer named',
  discussed: 'the product this chat is about; the latest message names none',
  variant: 'another version of the model asked for, may only be offered as such',
  near: 'NOT the model asked for, may only be offered as another model',
  category: 'fits the kind of goods asked for',
  background: 'mentioned earlier; the latest message is not about products'
};

function summarizeProducts(ragProducts = [], specsQuestion = false) {
  const products = (ragProducts || []).slice(0, JUDGE_MAX_PRODUCTS);
  const descriptionChars = specsQuestion || products.length === 1 ? JUDGE_SPEC_DESCRIPTION_CHARS : JUDGE_DESCRIPTION_CHARS;
  return products.map((product, index) => {
    const name = product.name || product.title || product.sku || `Product ${index + 1}`;
    const price = product.price || product.gia || product.compare_at_price || '';
    const url = product.url || product.link || product.product_url || '';
    const sku = product.sku || '';
    const brand = product.brand || product.vendor || product.category || '';
    // RAG_ENGINE=v2: the same text the reply was written from, instead of the cut description.
    if (typeof product.evidence === 'string') {
      return [
        `${index + 1}. ${name}`,
        sku ? `SKU: ${sku}` : '',
        brand ? `Brand/category: ${brand}` : '',
        price ? `Price: ${price}` : '',
        `Stock status (synced from inventory, no quantities): ${stockStatusText(product)}`,
        url ? `Link: ${url}` : '',
        MATCH_NOTES[product.match_type] ? `Relation to the question: ${MATCH_NOTES[product.match_type]}${product.match_note ? ` (${product.match_note})` : ''}` : '',
        product.evidence ? `Facts from the product page: ${compactText(product.evidence, 2600)}` : ''
      ].filter(Boolean).join(' | ');
    }
    const description = compactText(product.description || product.content || product.details || '', descriptionChars);
    // The spec table usually sits after the first 240 characters of the description, so a
    // reply listing it ("Tải trọng tối đa: 1,5kg") was judged as invented.
    const specTable = extractCatalogSpecTable(product)
      .map(row => (row.value ? `${row.label}: ${row.value}` : row.label))
      .join('; ');
    // Price above is the primary variant's; a reply quoting another variant (Two set, Combo,
    // a lens mount) was judged as an invented price and "corrected" to the wrong one.
    const variants = compactText(product.all_variants || product.variants || '', 700);
    return [
      `${index + 1}. ${name}`,
      sku ? `SKU: ${sku}` : '',
      brand ? `Brand/category: ${brand}` : '',
      price ? `Price: ${price}` : '',
      product.selected_variant
        ? `The customer's link (?variant=) selects this variant: ${product.selected_variant}. SKU, price and stock above are this variant's; the product's primary SKU ${product.base_product_sku || '(none)'} in the conversation context is the same product, not a different one`
        : '',
      product.asked_variants
        ? `This page sells several models. The customer asks about: ${product.asked_variants}. SKU, price and stock here are those variants'; other variants may only be offered as alternatives, with their own price and stock`
        : '',
      variants ? `Variants (each with its own SKU and price; a reply may quote any of them): ${variants}` : '',
      `Stock status (synced from inventory, no quantities): ${stockStatusText(product)}`,
      url ? `Link: ${url}` : '',
      description ? `Catalog description/specifications: ${description}` : '',
      specTable ? `Specification table from the catalog description: ${specTable}` : ''
    ].filter(Boolean).join(' | ');
  }).join('\n');
}

function summarizeWebSources(webSources = []) {
  return (webSources || []).slice(0, 1).map((source, index) => {
    const url = String(source?.url || '').trim();
    const title = String(source?.title || '').trim();
    const content = compactText(source?.content || '', 180);
    return [
      `${index + 1}. ${title || url || 'Official source'}`,
      url ? `URL: ${url}` : '',
      content ? `Excerpt: ${content}` : ''
    ].filter(Boolean).join(' | ');
  }).join('\n');
}

// The same messages the reply was written from (the pipeline passes up to 12 of the active
// session). With only 6 the judge rejected replies built on earlier turns, e.g. an order staff
// had confirmed before, as invented (week of 2026-12-01).
const JUDGE_HISTORY_MESSAGES = 12;

function summarizeHistory(history = []) {
  return (history || []).slice(-JUDGE_HISTORY_MESSAGES).map(message => {
    const sender = message.sender_type || message.senderType || 'unknown';
    const text = compactText(message.text || '', 500);
    const createdAt = message.created_at || message.createdAt || '';
    return `${createdAt ? `[${createdAt}] ` : ''}${sender}: ${text}`;
  }).join('\n');
}

function summarizeConversationContext(context = {}) {
  const ctx = normalizeContext(context);
  if (!Object.keys(ctx).length) return '(none)';
  return JSON.stringify({
    current_product_id: ctx.current_product_id || ctx.id || '',
    current_product_name: ctx.current_product_name || '',
    current_brand: ctx.current_brand || '',
    current_product_sku: ctx.current_product_sku || '',
    current_product_url: ctx.current_product_url || '',
    current_source_key: ctx.current_source_key || '',
    current_customer_goal: ctx.current_customer_goal || '',
    context_confidence: ctx.context_confidence || 0,
    needs_clarification: !!ctx.needs_clarification,
    clarification_reason: ctx.clarification_reason || '',
    requested_category: ctx.requested_category || '',
    new_category_request: !!ctx.new_category_request,
    alternative_product_request: !!ctx.alternative_product_request,
    previous_product_name: ctx.previous_product_name || '',
    previous_product_sku: ctx.previous_product_sku || ''
  });
}

// Keeps line breaks so headings and bullet lists stay readable.
function knowledgeText(text, maxChars) {
  const value = String(text || '').replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim();
  if (value.length <= maxChars) return value;
  return `${value.slice(0, Math.max(0, maxChars - 20)).trim()} ...[truncated]`;
}

// Always the whole policy and FAQ of the source: replies mention shipping, COD, Grab or opening
// hours in answers to other questions ("Mình ở tỉnh á"), and without them the judge called those
// facts invented. The section the customer asks about comes first.
function summarizeTrustedKnowledge(sourceKey = '', userText = '', intent = '', conversationContext = {}) {
  const topic = detectPolicyTopic(userText, intent);
  const section = topic ? policySectionText(sourceKey, topic.id) : '';
  const policies = knowledgeText(loadTextFile('policies.md', { sourceKey }), 9000);
  const faq = knowledgeText(loadTextFile('faq.md', { sourceKey }), 15000);
  const brandKnowledge = topic ? '' : brandFaqText({ userText, sourceKey, conversationContext });
  const serviceKnowledge = pickedServiceFaqText({ userText, sourceKey });
  return [
    section ? `Policy section the customer asks about, "${topic.label}" (verbatim):\n${section}` : '',
    policies ? `Policies (full):\n${policies}` : '',
    faq ? `FAQ (full):\n${faq}` : '',
    brandKnowledge ? `Approved brand knowledge given to the reply writer:\n${brandKnowledge}` : '',
    serviceKnowledge ? `Approved answer for this question (the reply writer was told to follow it):\n${serviceKnowledge}` : ''
  ].filter(Boolean).join('\n\n');
}

function buildSafeUnavailableReply(payload = {}) {
  const lang = detectMessageLanguage(payload.userText || payload.reply || '');
  const brand = String(payload.customerBrand || resolveCustomerBrand(payload) || 'KingCom').trim() || 'KingCom';

  if (lang === 'en') {
    return `I am checking this again to avoid giving incorrect advice. I have forwarded it to ${brand} staff for a more accurate check.`;
  }
  if (lang === 'zh') {
    return `我会重新核对，避免提供错误建议。目前我已将这条信息转交给 ${brand} 员工进一步确认。`;
  }
  return `Dạ em kiểm tra lại để tránh tư vấn sai. Hiện em chưa thể xác nhận chắc chắn trong dữ liệu hiện tại, nên em đã chuyển thông tin cho nhân viên ${brand} kiểm tra chính xác hơn ạ.`;
}

function normalizeJudgeText(text) {
  return String(text || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[đĐ]/g, 'd')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function productLabel(product = {}) {
  return String(product?.name || product?.title || product?.sku || '')
    .trim();
}

function productBrand(product = {}) {
  return String(product?.brand || product?.vendor || '')
    .trim();
}

function buildLocalJudgeFallback(payload = {}) {
  const userText = String(payload.userText || '');
  const reply = String(payload.reply || '');
  const intent = String(payload.intent || '');
  const ctx = normalizeContext(payload.conversationContext);
  const currentProduct = normalizeJudgeText(ctx.current_product_name || '');
  const currentBrand = normalizeJudgeText(ctx.current_brand || '');
  const replyNorm = normalizeJudgeText(reply);
  const normalizedUser = normalizeJudgeText(userText);
  const shortQuestion = normalizedUser.split(' ').filter(Boolean).length <= 7;
  const userFollowUp = isContextualProductFollowUp(userText)
    || ['product_search', 'price', 'product_specs', 'order'].includes(intent);
  const contextSensitiveQuestion = userFollowUp || (currentProduct && shortQuestion);
  const alternativeRequest = !!ctx.alternative_product_request || isAlternativeProductRequest(userText);
  const customerPhone = String(payload?.customer?.phone || '').trim();
  const asksForPhoneAgain = customerPhone
    && /(phone number|s[ốo]\s*điện thoại|so dien thoai|để lại số điện thoại|leave your phone|leave your number|sdt)/i.test(reply);

  if (asksForPhoneAgain) {
    return {
      approve: false,
      inferredCustomerNeed: '',
      riskType: 'format_issue',
      reason: 'AI chấm không chạy được; kiểm tra tại chỗ thấy câu trả lời xin lại số điện thoại khách đã cung cấp.',
      severity: 'medium',
      confidence: 0.35,
      needsHandoff: true,
      correctedReply: buildSafeUnavailableReply(payload),
      correctedSimilarity: 0
    };
  }

  if (contextSensitiveQuestion && currentProduct && !alternativeRequest) {
    const ragProducts = Array.isArray(payload.ragProducts) ? payload.ragProducts : [];
    const hasProductList = /\n\s*(?:\d+\.|-)\s|\blink\s*:/i.test(reply);
    const mentionsCurrentProduct = currentProduct && replyNorm.includes(currentProduct);
    const mentionsCurrentBrand = currentBrand && replyNorm.includes(currentBrand);

    const mentionsOtherRagProduct = ragProducts.some(product => {
      const label = normalizeJudgeText(productLabel(product));
      const brand = normalizeJudgeText(productBrand(product));
      const isDifferentProduct = label && label !== currentProduct && replyNorm.includes(label);
      const isDifferentBrand = brand && currentBrand && brand !== currentBrand && replyNorm.includes(brand);
      return isDifferentProduct || isDifferentBrand;
    });

    if ((hasProductList && !mentionsCurrentProduct && !mentionsCurrentBrand) || mentionsOtherRagProduct) {
      return {
        approve: false,
        inferredCustomerNeed: '',
        riskType: 'wrong_product',
        reason: 'AI chấm không chạy được; kiểm tra tại chỗ thấy câu trả lời lệch khỏi sản phẩm khách đang hỏi.',
        severity: 'high',
        confidence: 0.75,
        needsHandoff: true,
        correctedReply: buildSafeUnavailableReply(payload),
        correctedSimilarity: 0
      };
    }
  }

  // REPLY_JUDGE_FAIL_CLOSED=true: when the judge model errors, hand off instead of sending an unchecked draft.
  if (process.env.REPLY_JUDGE_FAIL_CLOSED === 'true') {
    return {
      approve: false,
      inferredCustomerNeed: '',
      riskType: 'judge_unavailable',
      reason: `AI chấm không chạy được, chuyển nhân viên thay vì gửi câu chưa kiểm tra: ${payload?.reason || ''}`.trim(),
      severity: 'medium',
      confidence: 0.2,
      needsHandoff: true,
      correctedReply: buildSafeUnavailableReply(payload),
      correctedSimilarity: 0,
      error: payload?.reason || ''
    };
  }

  return {
    approve: true,
    inferredCustomerNeed: '',
    riskType: 'format_issue',
    reason: `AI chấm không chạy được, gửi bản nháp sau khi kiểm tra tại chỗ: ${payload?.reason || ''}`.trim(),
    severity: 'low',
    confidence: 0.2,
    needsHandoff: false,
    correctedReply: '',
    correctedSimilarity: 0,
    error: payload?.reason || ''
  };
}

function buildJudgePrompt({
  userText,
  history = [],
  reply,
  ragProducts = [],
  validation = {},
  intent = '',
  channel = '',
  sourceKey = '',
  sourceName = '',
  sourceGroup = '',
  customerBrand = '',
  customer = {},
  aiSource = '',
  searchQuery = '',
  webSources = [],
  conversationContext = {},
  agentEvidence = '',
  handoff = null
}) {
  const language = detectMessageLanguage(userText, history);
  const expectedBrand = customerBrand || resolveCustomerBrand({ sourceKey, sourceName, sourceGroup });
  const languageLabel = language === 'en' ? 'English' : language === 'zh' ? 'Simplified Chinese' : 'Vietnamese';
  const historyText = summarizeHistory(history);
  const productsText = summarizeProducts(ragProducts, /product_specs/i.test(aiSource));
  const webSourcesText = summarizeWebSources(webSources);
  const contextText = summarizeConversationContext(conversationContext);
  const trustedSourceKnowledge = summarizeTrustedKnowledge(sourceKey, userText, intent, conversationContext);
  const validationText = validation?.ok === false
    ? `Previous rule validator rejected the draft reply: ${validation.reason || 'unknown reason'}`
    : 'Previous rule validator approved the draft reply.';

  return [
    `You are a strict quality judge for ${expectedBrand} customer support replies.`,
    'Your job is to decide whether the draft reply is contextually reasonable before it is sent to a real customer.',
    'Use the compact evidence pack below. Do not assume facts outside it.',
    '',
    'Return JSON only. No markdown. No code fences. No extra text.',
    'Required JSON shape:',
    '{',
    '  "approve": true or false,',
    '  "inferredCustomerNeed": "what the customer is asking now",',
    '  "riskType": "ok" | "wrong_product" | "wrong_brand" | "lost_context" | "unsupported_claim" | "policy_risk" | "tone_issue" | "language_issue" | "format_issue" | "unsafe_to_answer",',
    '  "reason": "short reason, written in Vietnamese (staff read it)",',
    '  "severity": "low" | "medium" | "high",',
    '  "confidence": 0 to 1,',
    '  "needsHandoff": true or false,',
    '  "correctedReply": "short corrected reply or empty string"',
    '}',
    '',
    `Customer language: ${languageLabel}`,
    `Channel: ${channel || 'unknown'}`,
    `Intent: ${intent || 'unknown'}`,
    `Source group: ${sourceGroup || 'unknown'}`,
    `Source name: ${sourceName || 'unknown'}`,
    `Source key: ${sourceKey || 'unknown'}`,
    `Required customer-facing brand name: ${expectedBrand}`,
    `Reply source: ${aiSource || 'unknown'}`,
    `Search query used for retrieval: ${searchQuery || '(none)'}`,
    'Conversation context state:',
    contextText,
    handoff?.needed
      ? `System action: this conversation IS being handed over to ${expectedBrand} staff now (${handoff.reason || 'staff follow-up'}). A draft saying staff were notified / will check is true, not an unsupported claim.`
      : 'System action: no staff handoff is planned for this message.',
    `Customer profile: phone already provided = ${customer?.phone ? 'yes' : 'no'}`,
    `Summary of this customer's earlier conversation (older than the recent messages below; facts in it, such as an order staff confirmed, are supported): ${compactText(customer?.profile_summary || '', 2000) || '(none)'}`,
    `Customer invoice details on file: ${[customer?.company_name, customer?.tax_code ? `tax code ${customer.tax_code}` : ''].filter(Boolean).join(', ') || '(none)'}. A tax code is not a phone number and a company name is not the customer's name.`,
    '',
    'Latest customer message:',
    String(userText || '').trim(),
    '',
    'Recent conversation (compact):',
    historyText || '(empty)',
    '',
    'Catalog products the reply was written from (names, prices, stock, links and description facts in the draft that match them are supported):',
    productsText || '(none)',
    ...(agentEvidence ? [
      '',
      'Tool results the reply agent looked up (catalog search, product details, policy text, verified store info). These are trusted evidence: facts in the draft that match them are supported.',
      compactText(agentEvidence, 7000)
    ] : []),
    '',
    'Official web sources used for product guidance (compact):',
    webSourcesText || '(none)',
    '',
    'Trusted FAQ and policy knowledge for this source (facts in the draft that match it are supported):',
    trustedSourceKnowledge || '(none)',
    '',
    'Verified store contact info (the ONLY allowed addresses, hotlines and phone numbers):',
    buildContactPromptBlock(sourceKey),
    '',
    'Draft reply to judge:',
    String(reply || '').trim(),
    '',
    'Validator status:',
    validationText,
    '',
    'Audit checklist:',
    '1. Answer the latest customer message. Use old context only for a real follow-up. An alternative-product request may intentionally change model/brand within active source scope.',
    '2. Every product name, SKU, price, seller link, stock, policy, or store fact must be supported by the evidence pack. Reject invented or mismatched facts immediately.',
    '   Stock: the evidence pack stock status is synced from the store inventory. Saying "còn hàng"/"hết hàng" (in stock/out of stock) is allowed when it matches that status. Reject any exact stock quantity, and reject an in-stock claim when the status is unknown ("chua ro").',
    '3. Reject a reply that changes the active product on a follow-up, changes source/brand, or lists unrelated products.',
    '4. Official web sources support only usage, setup, connection, configuration, and troubleshooting; never commercial facts.',
    '5. A brief, polite staff handoff is acceptable when data is insufficient. Check language, tone, and do not ask for a phone again when one is already known.',
    '',
    'Correction rules:',
    '- If wrong but fixable using only supplied context, provide correctedReply in the customer language.',
    '- If a specific product/brand/model is asked but not supported by catalog, correctedReply must clearly say it was not found in the current catalog/source, then offer staff check.',
    '- If the customer asks for a follow-up link and the previous product is visible in recent conversation, provide that link only if it is visible here; otherwise ask staff to confirm the exact link.',
    '- If unsafe and cannot be fixed from supplied context, provide a brief safe correctedReply and set needsHandoff true.',
    '- Do not invent products, prices, stock, warranty details, links, promotions, or policies.',
    '- Never write a hotline, phone number, Zalo, email or store address that is not in the verified store contact info.',
    '- Keep correctedReply short, natural, polite, and ready to send.',
    '- If the customer is writing in Vietnamese, reply in Vietnamese. If English, reply in English. If Simplified Chinese, reply in Simplified Chinese.',
  ].join('\n');
}

function normalizeJudgeResult(parsed, fallbackReply = '') {
  const data = parsed && typeof parsed === 'object' ? parsed : {};
  const approve = asBool(data.approve, false);
  const needsHandoff = asBool(data.needsHandoff, !approve);
  const confidence = Math.max(0, Math.min(1, asNumber(data.confidence, approve ? 0.8 : 0.5)));
  const reason = String(data.reason || '').trim() || (approve ? 'AI chấm duyệt' : 'AI chấm không duyệt');
  const severity = normalizeSeverity(data.severity);
  let correctedReply = String(data.correctedReply || '').trim() || (!approve ? String(fallbackReply || '').trim() : '');
  const inferredCustomerNeed = String(data.inferredCustomerNeed || data.customerNeed || '').trim();
  const riskType = String(data.riskType || data.risk || (approve ? 'ok' : 'unsafe_to_answer')).trim() || (approve ? 'ok' : 'unsafe_to_answer');
  const correctedSimilarity = !approve && correctedReply
    ? tokenSimilarity(correctedReply, fallbackReply)
    : 0;
  let finalReason = reason;
  if (!approve && correctedReply && correctedSimilarity >= 0.9) {
    correctedReply = '';
    finalReason = `${reason} Câu sửa lại gần giống bản nháp bị chặn.`;
  }

  return {
    approve,
    inferredCustomerNeed,
    riskType,
    reason: finalReason,
    severity,
    confidence,
    needsHandoff,
    correctedReply,
    correctedSimilarity
  };
}

function normalizeEvidenceText(text) {
  return String(text || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[đĐ]/g, 'd')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function approveTrustedSourceStoreInfo(payload = {}) {
  if (payload.aiSource !== 'rule_source_store_info') return null;

  const contact = getVerifiedContact(payload.sourceKey || '');
  if (!contact) return null;

  const normalizedReply = normalizeEvidenceText(payload.reply);
  const allLinesQuoted = contact.entries
    .filter(entry => !entry.question)
    .every(entry => normalizedReply.includes(normalizeEvidenceText(entry.text)));
  const isExactFaqAnswer = contact.entries.some(entry => entry.answer && normalizedReply === normalizeEvidenceText(entry.answer));
  if (!allLinesQuoted && !isExactFaqAnswer) return null;

  return {
    approve: true,
    inferredCustomerNeed: 'Customer asks for a store or support location',
    riskType: 'ok',
    reason: 'Store locations and hotlines were generated directly from the FAQ contact section of the active source.',
    severity: 'low',
    confidence: 1,
    needsHandoff: false,
    correctedReply: '',
    correctedSimilarity: 0,
    deterministic: true
  };
}

function isJudgeCapacityError(error) {
  const message = String(error?.message || error || '');
  return error?.code === 'EMPTY_LLM_RESPONSE'
    || /returned empty response/i.test(message)
    || /finish_reason=length/i.test(message)
    || /native_finish_reason=length/i.test(message);
}

function judgeUnavailableResult(reason, payload = {}) {
  return buildLocalJudgeFallback({ ...payload, reason });
}

function isTrustedDeterministicReplySource(aiSource = '') {
  const source = String(aiSource || '').trim();
  return new Set([
    'rule',
    'rule_policy',
    'rule_service_faq',
    'rule_order_support',
    'rule_catalog_overview',
    'rule_broad_consultation',
    'rule_retrieval_clarification',
    'rule_context_clarification',
    'rule_conversation_stop',
    'rule_human_handoff',
    'rule_contact_info',
    'rule_no_catalog_match',
    'rule_technical_support',
    'rule_replacement_part'
  ]).has(source);
}

async function judgeAiReply(payload) {
  const enabled = process.env.REPLY_JUDGE_ENABLED !== 'false';
  if (!enabled) {
    return {
      approve: true,
      reason: 'Judge disabled by env',
      severity: 'low',
      confidence: 1,
      needsHandoff: false,
      correctedReply: ''
    };
  }

  const trustedStoreInfo = approveTrustedSourceStoreInfo(payload);
  if (trustedStoreInfo) return trustedStoreInfo;

  if (isTrustedDeterministicReplySource(payload?.aiSource)) {
    return {
      approve: true,
      inferredCustomerNeed: '',
      riskType: 'ok',
      reason: `Judge skipped for deterministic reply source: ${payload.aiSource}`,
      severity: 'low',
      confidence: 1,
      needsHandoff: false,
      correctedReply: '',
      correctedSimilarity: 0,
      deterministic: true,
      skipped: 'deterministic_reply_source'
    };
  }

  const timeoutMs = Number(process.env.OPENAI_JUDGE_TIMEOUT_MS || process.env.AI_TIMEOUT_MS || 45000);
  const attempts = Math.max(1, Number(process.env.OPENAI_JUDGE_RETRIES || 2));
  const prompt = buildJudgePrompt(payload);
  let lastError = '';
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const retryPrompt = attempt === 1
        ? prompt
        : `${prompt}\n\nPrevious attempt failed to return parseable JSON. Return exactly one JSON object now.`;
      const raw = await callOpenAI(retryPrompt, timeoutMs, attempt);
      const parsed = safeJsonParse(raw);
      if (!parsed) {
        lastError = 'Judge returned invalid JSON';
        continue;
      }
      return normalizeJudgeResult(parsed, payload?.reply || '');
    } catch (error) {
      lastError = error.message || String(error);
      if (isJudgeCapacityError(error) && attempt < attempts) {
        console.warn(`Judge capacity error; retrying with a larger output budget (${attempt}/${attempts}): ${lastError}`);
        continue;
      }
      if (isJudgeCapacityError(error)) {
        return judgeUnavailableResult(lastError, payload);
      }
      if (attempt >= attempts) {
        return buildLocalJudgeFallback({ ...payload, reason: `Judge error: ${lastError}` });
      }
    }
  }

  return buildLocalJudgeFallback({ ...payload, reason: lastError || 'Judge returned invalid JSON' });
}

module.exports = {
  judgeAiReply,
  approveTrustedSourceStoreInfo,
  buildJudgePrompt,
  judgeUnavailableResult,
  isTrustedDeterministicReplySource
};
