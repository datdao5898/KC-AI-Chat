// The shop's product knowledge: finds the products a message is about and writes down what may be
// said about them. rag.js (RAG_ENGINE=v1) stays as it was; see mode.js.
const fs = require('fs');
const path = require('path');
const { ragEngine } = require('./mode');
const { knowledgeCatalog, warmKnowledge } = require('./catalog');
const { earlierMessages, findForMessage, questionOf } = require('./conversation');
const { productEvidence } = require('./evidence');
const { presentFound, priceLabel, stockLabel } = require('./present');
const { stripGreeting, understand } = require('./query');
const { retrieve } = require('./retrieve');
const { asksForPerson, asksShopContact, asksWhatShopSells } = require('./requests');
const { slugOf } = require('./catalogIndex');

// Everything the AI needs for one message: { kind, reason, reading, items, group, evidence, products }.
function lookUp({ text = '', history = [], context = {}, sourceKey = '', limit = 8 } = {}) {
  const catalog = knowledgeCatalog({ sourceKey });
  const found = findForMessage({ text, history, context, catalog, limit });
  const earlierTexts = earlierMessages(history, text).map(message => String(message.text || '')).filter(item => /https?:\/\//i.test(item));
  const { text: evidence, products } = presentFound(found, { text: questionOf(text), earlierTexts });
  return { ...found, evidence, products };
}

// The product a text names for certain (link, model, whole name), for the conversation's memory.
// { product, confidence, products } like findExplicitProduct() in conversationContext.js.
function findNamedProduct(text = '', { sourceKey = '' } = {}) {
  const nothing = { product: null, confidence: 0, products: [] };
  const question = questionOf(text);
  if (!question) return nothing;
  const { index, inStock } = knowledgeCatalog({ sourceKey });
  const reading = understand(question, index);
  if (!reading.units.length && !reading.title && !reading.slugs.some(slug => index.slugs.has(slug))) return nothing;
  const { items, reason } = retrieve(reading, index, { limit: 4, inStock });
  if (reason !== 'linked' && reason !== 'exact') return nothing;
  const products = items.filter(item => item.kind === 'exact').map(item => ({ ...item.doc.row, score: 100 }));
  return { product: products[0], confidence: reason === 'linked' ? 0.98 : 0.9, products };
}

// search_products / get_product of the reply agent (agentTools.js).
function searchForAgent({ query = '', include = [], exclude = [], maxPrice = 0, minPrice = 0, types = [], stockOk = () => true, limit = 8, sourceKey = '' } = {}) {
  const { index, inStock } = knowledgeCatalog({ sourceKey });
  const reading = understand([query, ...include].filter(Boolean).join(' '), index);
  reading.hasProduct = true;
  if (maxPrice) reading.price = { ...reading.price, max: maxPrice };
  if (minPrice) reading.price = { ...reading.price, min: minPrice };
  const banned = exclude.map(brand => understand(brand, index).brands[0]?.key).filter(Boolean);
  const named = reading.units.length || reading.title || reading.slugs.length;
  const { items, reason } = retrieve(reading, index, { limit: 40, inStock, ...(types.length && !named ? { types } : {}) });
  const kept = items.filter(item => !banned.some(brand => item.doc.brands.has(brand))
    && !((maxPrice || minPrice) && item.range < 0) && stockOk(item.doc.row));
  return { reading, reason, total: kept.length, items: kept.slice(0, limit) };
}

function productForAgent({ sku = '', url = '', question = '', sourceKey = '' } = {}) {
  const { index } = knowledgeCatalog({ sourceKey });
  const doc = index.slugs.get(slugOf(url)) || (sku && index.docs.find(item => String(item.row.sku || '').toLowerCase() === String(sku).toLowerCase().trim())) || null;
  if (!doc) return null;
  const evidence = productEvidence(doc.row, understand(questionOf(question), index), { doc, depth: 'full', maxChars: 2200 });
  return {
    row: doc.row,
    facts: [
      ...evidence.lines, ...evidence.specs, ...evidence.compat.map(answer => answer.text),
      ...(evidence.missing.length ? [`Trang sản phẩm KHÔNG ghi: ${evidence.missing.join(', ')}. Không đoán.`] : [])
    ].join('\n')
  };
}

const SHADOW_LOG = path.join(__dirname, '..', '..', 'data', 'rag_shadow.log');

// RAG_ENGINE=shadow: what v2 would have found, next to what the reply was written from.
function logRagShadow({ userText = '', history = [], context = {}, sourceKey = '', result = {} } = {}) {
  if (ragEngine() !== 'shadow') return;
  setImmediate(() => {
    try {
      const startedAt = Date.now();
      const found = lookUp({ text: userText, history, context, sourceKey });
      const brief = product => ({ name: product.name || product.title || '', url: product.url || '', price: product.price || '' });
      fs.appendFileSync(SHADOW_LOG, `${JSON.stringify({
        ts: new Date().toISOString(), sourceKey, userText,
        v1: { source: result.aiSource || '', products: (result.ragProducts || []).slice(0, 5).map(brief) },
        v2: { kind: found.kind, reason: found.reason, products: found.products.slice(0, 5).map(product => ({ ...brief(product), match: product.match_type, note: product.match_note })), evidence: found.evidence },
        reply: result.reply || '', ms: Date.now() - startedAt
      })}\n`);
    } catch (error) {
      console.error('RAG shadow error:', error.message);
    }
  });
}

module.exports = { asksForPerson, asksShopContact, asksWhatShopSells, findNamedProduct, logRagShadow, lookUp, priceLabel, productForAgent, ragEngine, searchForAgent, stockLabel, stripGreeting, warmKnowledge };
