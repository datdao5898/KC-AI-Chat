// The catalog a message is answered from: rows, their index and the text of their pages.
const path = require('path');
const { catalogIndex, hasIndex, slugOf, warmCatalogIndex } = require('./catalogIndex');
const { knowledgeFile, loadPageStore } = require('./pageStore');

const ATTACHED = new WeakMap();
const SERVED = new Map();

// Gives each row the passages of its page. Hidden from JSON and object spread: a reply's product
// list is logged, and copied, many times.
function attachPassages(rows, file) {
  const pages = file ? loadPageStore(knowledgeFile(path.dirname(file))) : new Map();
  if (ATTACHED.get(rows) === pages) return;
  ATTACHED.set(rows, pages);
  if (!pages.size) return;
  for (const row of rows) {
    const passages = pages.get(slugOf(row.url || row.link || row.product_url || ''));
    if (passages?.length) Object.defineProperty(row, 'passages', { value: passages, enumerable: false, configurable: true, writable: true });
  }
}

function serve(file, rows) {
  attachPassages(rows, file);
  // Loaded late: rag.js itself is loaded by modules that load this one.
  const { stockStatus } = require('../rag');
  const catalog = { rows, index: catalogIndex(rows), inStock: row => stockStatus(row).status === 'in_stock' };
  SERVED.set(file, catalog);
  return catalog;
}

function knowledgeCatalog(options = {}) {
  const { catalogSource } = require('../rag');
  const { file, rows } = catalogSource(options);
  const served = SERVED.get(file);
  // The hourly sync just replaced the file: the last catalog answers while the new index is built.
  if (served && served.rows !== rows && !hasIndex(rows)) {
    warmCatalogIndex(rows).catch(error => console.error('Catalog index error:', error.message));
    return served;
  }
  if (served && served.rows === rows) {
    attachPassages(rows, file);
    return served;
  }
  return serve(file, rows);
}

// Builds the index right after a sync or at start, so no customer waits for it.
async function warmKnowledge(sourceKey = '') {
  const { catalogSource } = require('../rag');
  const { file, rows } = catalogSource({ sourceKey });
  await warmCatalogIndex(rows);
  serve(file, rows);
  return rows.length;
}

module.exports = { attachPassages, knowledgeCatalog, warmKnowledge };
