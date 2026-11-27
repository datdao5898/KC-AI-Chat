// Ton kho Sapo theo chi nhanh, doc tu file app dong bo Sapo -> Haravan ghi sau moi lan chay
// (reports/stock_snapshot.json, ~30 phut/lan). Nhanh hon va chi tiet hon ton tren website
// (bot dong bo website moi gio, website khong co ton theo chi nhanh).
// Chi tra ve trang thai con/het hang; so luong khong bao gio ra ngoai module nay.
const fs = require('fs');

const SNAPSHOT_FILE = process.env.SAPO_STOCK_SNAPSHOT
  || '/srv/inventory-syncing-Kingcom-Sapo/reports/stock_snapshot.json';
// File cu hon muc nay (app dong bo dung/loi) thi bo qua, dung ton tren website.
const MAX_AGE_MINUTES = Number(process.env.SAPO_STOCK_MAX_AGE_MINUTES || 120);

let cache = { file: '', mtimeMs: -1, snapshot: null };

function branchOf(name = '') {
  const n = String(name).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd');
  if (/ha noi|\bhn\b/.test(n)) return 'hn';
  if (/ho chi minh|hcm|sai gon|tan binh/.test(n)) return 'hcm';
  return '';
}

function normSku(sku) {
  return String(sku || '').trim().toUpperCase();
}

const RECHECK_MS = 5000; // stockStatus chay cho tung san pham: chi stat file toi da 5 giay/lan

function loadSnapshot(file = SNAPSHOT_FILE, now = Date.now()) {
  if (!(cache.file === file && Date.now() - (cache.checkedAt || 0) < RECHECK_MS)) {
    let stat;
    try { stat = fs.statSync(file); } catch { cache = { file, mtimeMs: -1, snapshot: null, checkedAt: Date.now() }; return null; }
    if (cache.file !== file || cache.mtimeMs !== stat.mtimeMs) {
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
      const branches = {};
      for (const loc of raw.locations || []) branches[String(loc.id)] = branchOf(loc.name);
      cache = {
        file,
        mtimeMs: stat.mtimeMs,
        snapshot: { generatedAt: Date.parse(raw.generated_at) || stat.mtimeMs, branches, stock: raw.stock || {} }
      };
    } catch {
      cache = { file, mtimeMs: stat.mtimeMs, snapshot: null };
    }
    }
    cache.checkedAt = Date.now();
  }
  const snap = cache.snapshot;
  if (!snap) return null;
  if (MAX_AGE_MINUTES > 0 && now - snap.generatedAt > MAX_AGE_MINUTES * 60 * 1000) return null;
  return snap;
}

// SKU cua san pham: SKU chinh + SKU tung bien the ("... | SKU ABC123 | ...").
function productSkus(product = {}) {
  const skus = new Set();
  if (product.sku) skus.add(normSku(product.sku));
  for (const m of String(product.variants || '').matchAll(/\bSKU\s+([^\s|;]+)/gi)) skus.add(normSku(m[1]));
  skus.delete('');
  return [...skus];
}

// { status, hcm, hn } giong rag.stockStatus, hoac null neu Sapo khong co SKU nao cua san pham.
function sapoStockStatus(product = {}, options = {}) {
  const snap = loadSnapshot(options.file, options.now);
  if (!snap) return null;
  const rows = productSkus(product).map(sku => snap.stock[sku]).filter(Boolean);
  if (!rows.length) return null;
  const perBranch = { hcm: '', hn: '' };
  let any = false;
  for (const row of rows) {
    for (const [locId, qty] of Object.entries(row)) {
      const inStock = Number(qty) > 0;
      any = any || inStock;
      const branch = snap.branches[locId];
      if (branch) perBranch[branch] = inStock || perBranch[branch] === 'in_stock' ? 'in_stock' : 'out_of_stock';
    }
  }
  return { status: any ? 'in_stock' : 'out_of_stock', hcm: perBranch.hcm, hn: perBranch.hn, source: 'sapo' };
}

module.exports = { sapoStockStatus, productSkus, loadSnapshot, branchOf };
