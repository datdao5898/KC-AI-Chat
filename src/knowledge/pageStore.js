// The passages of every product page (pageText.js), kept next to the catalog of the same source:
//   data/sources/<group>/<source>/knowledge.json
// The catalog's description is cut at 6000 characters and has lost the tables; this file has not.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { passagesFromHtml } = require('./pageText');

const FILE_NAME = 'knowledge.json';
// Raise it when pageText.js reads pages differently, so the next sync reads all of them again.
const VERSION = 1;
const pause = () => new Promise(resolve => setImmediate(resolve));

function knowledgeFile(dir) {
  return path.join(dir, FILE_NAME);
}

function readStore(file) {
  try {
    const store = JSON.parse(fs.readFileSync(file, 'utf8'));
    return store?.version === VERSION && store.products ? store : { version: VERSION, products: {} };
  } catch {
    return { version: VERSION, products: {} };
  }
}

// `products`: the storefront's product JSON. Pages that did not change are not read again. Works in
// slices, so customers' messages are answered while it runs.
async function buildPageStore(products = [], previous = { products: {} }, slice = 40) {
  const out = {};
  let read = 0;
  for (let i = 0; i < products.length; i++) {
    const { handle, body_html: html } = products[i] || {};
    if (!handle) continue;
    const key = String(handle).toLowerCase();
    const hash = crypto.createHash('md5').update(String(html || '')).digest('hex').slice(0, 16);
    const known = previous.products?.[key];
    if (known?.h === hash) out[key] = known;
    else {
      out[key] = { h: hash, p: passagesFromHtml(html).map(item => [item.kind, item.title, item.text]) };
      read++;
    }
    if (i % slice === slice - 1) await pause();
  }
  return { store: { version: VERSION, builtAt: new Date().toISOString(), products: out }, read };
}

async function writePageStore(dir, products = []) {
  const file = knowledgeFile(dir);
  const { store, read } = await buildPageStore(products, readStore(file));
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(store), 'utf8');
  fs.renameSync(tmp, file);
  CACHE.delete(file);
  return { pages: Object.keys(store.products).length, read };
}

const CACHE = new Map();
const RECHECK_MS = 5000;

// Map: product slug -> [{ kind, title, text }]. Empty when the source has no store yet.
function loadPageStore(file) {
  const cached = CACHE.get(file);
  if (cached && Date.now() - cached.checkedAt < RECHECK_MS) return cached.pages;
  let stat = null;
  try { stat = fs.statSync(file); } catch { /* no store */ }
  if (cached && stat && cached.mtimeMs === stat.mtimeMs) { cached.checkedAt = Date.now(); return cached.pages; }
  const pages = new Map();
  if (stat) {
    for (const [slug, page] of Object.entries(readStore(file).products)) {
      pages.set(slug, (page.p || []).map(([kind, title, text]) => ({ kind, title, text })));
    }
  }
  CACHE.set(file, { pages, mtimeMs: stat ? stat.mtimeMs : -1, checkedAt: Date.now() });
  return pages;
}

module.exports = { FILE_NAME, VERSION, buildPageStore, knowledgeFile, loadPageStore, readStore, writePageStore };
