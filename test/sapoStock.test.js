const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { sapoStockStatus, productSkus, branchOf } = require('../src/sapoStock');

function writeSnapshot(data) {
  const file = path.join(os.tmpdir(), `sapo-stock-${process.pid}-${Math.random()}.json`);
  fs.writeFileSync(file, JSON.stringify(data));
  return file;
}

const SNAPSHOT = {
  generated_at: new Date().toISOString(),
  qty_field: 'available',
  locations: [{ id: 821598, name: 'KingCom Hà Nội' }, { id: 821504, name: 'KingCom Hồ Chí Minh' }],
  stock: {
    FNM08: { 821598: 0, 821504: 2 },
    'MT-38': { 821598: 0, 821504: 0 },
    VAR1: { 821598: 1, 821504: 0 }
  }
};

test('branch names map to hcm / hn', () => {
  assert.equal(branchOf('KingCom Hà Nội'), 'hn');
  assert.equal(branchOf('KingCom Hồ Chí Minh'), 'hcm');
  assert.equal(branchOf('Kho tổng'), '');
});

test('product SKUs include variant SKUs from the synced catalog', () => {
  assert.deepEqual(productSkus({ sku: 'fnm08 ', variants: 'Màu: Đen | SKU VAR1 | còn hàng ; Trắng | SKU var2 | hết hàng' }), ['FNM08', 'VAR1', 'VAR2']);
});

test('Sapo status per branch, in stock if any variant has stock', () => {
  const file = writeSnapshot(SNAPSHOT);
  try {
    assert.deepEqual(sapoStockStatus({ sku: 'FNM08' }, { file }), { status: 'in_stock', hcm: 'in_stock', hn: 'out_of_stock', source: 'sapo' });
    assert.deepEqual(sapoStockStatus({ sku: 'MT-38' }, { file }), { status: 'out_of_stock', hcm: 'out_of_stock', hn: 'out_of_stock', source: 'sapo' });
    assert.equal(sapoStockStatus({ sku: 'X', variants: 'A | SKU VAR1 | hết hàng' }, { file }).hn, 'in_stock');
    assert.equal(sapoStockStatus({ sku: 'NOT-IN-SAPO' }, { file }), null);
    assert.equal(sapoStockStatus({ sku: '' }, { file }), null);
  } finally {
    fs.unlinkSync(file);
  }
});

test('stale or missing snapshot falls back to website stock', () => {
  const file = writeSnapshot({ ...SNAPSHOT, generated_at: new Date(Date.now() - 5 * 60 * 60 * 1000).toISOString() });
  try {
    assert.equal(sapoStockStatus({ sku: 'FNM08' }, { file }), null);
  } finally {
    fs.unlinkSync(file);
  }
  assert.equal(sapoStockStatus({ sku: 'FNM08' }, { file: path.join(os.tmpdir(), 'missing-sapo.json') }), null);
});

test('no quantity ever leaves the module', () => {
  const file = writeSnapshot({ ...SNAPSHOT, stock: { BIG: { 821598: 27, 821504: 13 } } });
  try {
    const result = sapoStockStatus({ sku: 'BIG' }, { file });
    assert.doesNotMatch(JSON.stringify(result), /27|13/);
  } finally {
    fs.unlinkSync(file);
  }
});
