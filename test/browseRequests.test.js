const test = require('node:test');
const assert = require('node:assert/strict');
const { classifyIntent } = require('../src/intent');
const { parseCustomerMessage } = require('../src/customerIntentParser');
const { extractExcludedBrand } = require('../src/conversationContext');

test('"của hãng" is not "cửa hàng" (store info)', () => {
  assert.notEqual(classifyIntent('còn sản phẩm nào khác ngoài của hãng ulanzi không').intent, 'store_info');
  assert.equal(classifyIntent('cửa hàng mở cửa mấy giờ').intent, 'store_info');
  assert.equal(classifyIntent('cua hang o dau').intent, 'store_info');
  assert.equal(classifyIntent('cho mình địa chỉ').intent, 'store_info');
});

test('brand + product type does not guess a single product', () => {
  for (const text of ['cần tư vấn tripod ulanzi', 'micro boya', 'đèn nanlite', 'Sản phẩm ulanzi có tốt không']) {
    assert.equal(parseCustomerMessage(text, { sourceKey: 'website/kingcom' }).product, '', text);
  }
  assert.match(parseCustomerMessage('tripod ulanzi mt-38', { sourceKey: 'website/kingcom' }).product, /MT-38/i);
});

test('excluded brand is detected only with an exclusion cue', () => {
  assert.equal(extractExcludedBrand('còn sản phẩm nào khác ngoài của hãng ulanzi không', 'Ulanzi'), 'Ulanzi');
  assert.equal(extractExcludedBrand('có hãng nào ngoài ulanzi không', 'Ulanzi'), 'Ulanzi');
  assert.equal(extractExcludedBrand('trừ ulanzi ra', 'Ulanzi'), 'Ulanzi');
  assert.equal(extractExcludedBrand('tripod ulanzi', 'Ulanzi'), '');
  assert.equal(extractExcludedBrand('ulanzi khác gì smallrig', 'Ulanzi'), '');
});
