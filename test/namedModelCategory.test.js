const test = require('node:test');
const assert = require('node:assert/strict');
const { searchProducts, matchesRequiredCategory } = require('../src/rag');

// 2026-12-15: a photo of the 7RYMS WA2 voice amplifier was read as "Model: WA2", but the
// question was classified as "microphone". The category filter dropped WA2 (no "micro" in
// its name) and the bot answered "WA2 is not in our catalog", offering WA1 instead.
test('a model the customer named is kept when the guessed category does not fit', () => {
  const query = '7RYMS WA2 Khách gửi hình ảnh sản phẩm.';
  const wa2 = product => /\bwa2\b/i.test(product.name || '');
  const filtered = searchProducts(query, 12, { sourceKey: 'website/kingcom', requiredCategory: 'microphone' });
  assert.ok(!filtered.some(wa2), 'without the exemption the category filter drops WA2');
  const kept = searchProducts(query, 12, { sourceKey: 'website/kingcom', requiredCategory: 'microphone', categoryExempt: wa2 });
  assert.ok(kept.some(wa2), JSON.stringify(kept.map(p => p.name)));
  assert.equal(matchesRequiredCategory(kept.find(wa2), 'microphone'), false);
});

// 2026-12-14: "telesin 18prm len 2x" was searched as a Telesin model "18PRM" and found nothing.
test('phone shorthand and "len" are read as iPhone and lens, not as model codes', () => {
  const { expandCustomerShorthand, modelCodes, queryWords } = require('../src/rag');
  assert.equal(expandCustomerShorthand('telesin 18prm len 2x ạ'), 'telesin iphone 18 pro max lens 2x ạ');
  assert.equal(expandCustomerShorthand('cho ip18prm còn mấy cái'), 'cho iphone 18 pro max còn mấy cái');
  assert.equal(expandCustomerShorthand('iphone 16pm'), 'iphone 16 pro max');
  assert.equal(expandCustomerShorthand('ip 15 pro max'), 'iphone 15 pro max');
  assert.equal(expandCustomerShorthand('ip13'), 'iphone 13');
  // Not touched: "lên" with its accent, a time, a real lens query.
  assert.equal(expandCustomerShorthand('hàng về lên 2x'), 'hàng về lên 2x');
  assert.equal(expandCustomerShorthand('12pm giao'), '12pm giao');
  assert.equal(expandCustomerShorthand('lens 2x'), 'lens 2x');
  assert.ok(!modelCodes('telesin 18prm len 2x').hard.includes('18prm'));
  assert.deepEqual(queryWords('telesin 18prm len 2x'), ['telesin', 'iphone', '18', 'pro', 'max', 'lens', '2x']);
  // A reply that only names the phone is not a product search: the conversation's product is used.
  const { searchProducts: search } = require('../src/rag');
  for (const text of ['ip16 promax', '16prm', 'cho ip18prm']) assert.deepEqual(search(text, 3, { sourceKey: 'website/kingcom' }), [], text);
});
