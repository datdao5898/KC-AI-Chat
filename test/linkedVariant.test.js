const test = require('node:test');
const assert = require('node:assert/strict');
const { mapProduct } = require('../src/catalogSync');
const { applyLinkedVariant, applyLinkedVariants, linkedVariants, linkedVariantNote } = require('../src/productVariant');
const { buildJudgePrompt } = require('../src/replyJudge');
const { extractExactPrice } = require('../src/rag');

// 2026-12-07: the customer sent the "Two set S6-FLM-26" (119.000đ) link; the reply judge saw
// only the primary variant (99.000đ) and sent that price instead.
const TELESIN_URL = 'https://kingcom.com.vn/products/bo-dan-cuong-luc-telesin-bao-ve-man-hinh-ong-kinh-cho-dji-osmo-action-6';
const TELESIN_LINK = `${TELESIN_URL}?variant=1174199933\nbên mình còn này ko ạ`;
const storefrontProduct = {
  id: 1,
  title: 'TELESIN S6-FLM-25 - Kính Cường Lực Màn Hình & Ống Kính Cho DJI Osmo Action 6 Chính Hãng | Kingcom',
  handle: 'bo-dan-cuong-luc-telesin-bao-ve-man-hinh-ong-kinh-cho-dji-osmo-action-6',
  vendor: 'TELESIN',
  options: [{ name: 'Phiên bản' }],
  body_html: '<p>Kính cường lực</p>',
  variants: [
    { id: 1174199926, title: 'One set S6-FLM-25', sku: 'FTADV', price: 99000, available: true },
    { id: 1174199933, title: 'Two set S6-FLM-26', sku: 'FTADW', price: 119000, available: true }
  ]
};
const catalogRow = mapProduct(storefrontProduct, 'https://kingcom.com.vn', {}, new Map(), new Map());

test('catalog sync keeps every variant id, SKU and price', () => {
  const data = JSON.parse(catalogRow.variant_data);
  assert.deepEqual(data.map(v => [String(v.id), v.sku, v.price]), [
    ['1174199926', 'FTADV', '99000'],
    ['1174199933', 'FTADW', '119000']
  ]);
  assert.equal(catalogRow.price, '99000');
  const single = mapProduct({ ...storefrontProduct, variants: [storefrontProduct.variants[0]] }, 'https://kingcom.com.vn', {}, new Map(), new Map());
  assert.equal(single.variant_data, '');
});

test('a link with ?variant= gives that variant\'s name, SKU and price', () => {
  assert.deepEqual(linkedVariants(TELESIN_LINK), [{ slug: storefrontProduct.handle, id: '1174199933' }]);
  const product = applyLinkedVariant(catalogRow, TELESIN_LINK);
  assert.equal(product.price, '119000');
  assert.equal(product.sku, 'FTADW');
  assert.equal(product.selected_variant, 'Two set S6-FLM-26');
  assert.match(product.name, /Two set S6-FLM-26/);
  assert.match(product.variants, /FTADW/);
  assert.doesNotMatch(product.variants, /FTADV/);
  assert.match(linkedVariantNote([product]), /Two set S6-FLM-26.*119\.000đ/);
});

test('without a matching variant link the product is unchanged', () => {
  assert.equal(applyLinkedVariant(catalogRow, `${TELESIN_URL}\ncòn hàng không`), catalogRow);
  assert.equal(applyLinkedVariant(catalogRow, `${TELESIN_URL}?variant=999`), catalogRow);
  assert.equal(applyLinkedVariant(catalogRow, 'https://kingcom.com.vn/products/khac?variant=1174199933'), catalogRow);
  const products = [catalogRow];
  assert.equal(applyLinkedVariants(products, 'giá bao nhiêu'), products);
  // A catalog synced before variant_data existed.
  assert.equal(applyLinkedVariant({ ...catalogRow, variant_data: '' }, TELESIN_LINK).price, '99000');
});

test('the reply judge sees every variant, or the one the link selects', () => {
  const all = buildJudgePrompt({ userText: 'bản two set giá bao nhiêu', reply: 'x', ragProducts: [catalogRow] });
  assert.match(all, /Two set S6-FLM-26 \| SKU FTADW \| giá 119\.000đ/);
  const chosen = buildJudgePrompt({ userText: TELESIN_LINK, reply: 'x', ragProducts: [applyLinkedVariant(catalogRow, TELESIN_LINK)] });
  assert.match(chosen, /selects this variant: Two set S6-FLM-26/);
  assert.match(chosen, /Price: 119000/);
  assert.match(chosen, /primary SKU FTADV/);
  assert.match(chosen, /One set S6-FLM-25 \| SKU FTADV \| giá 99\.000đ/);
});

test('a variant id in a link is not read as a price', () => {
  // 2026-12-01: "?variant=1158320616" became "no product costs 1.158.320.616đ".
  assert.equal(extractExactPrice('https://kingcom.com.vn/products/obsbot-meet-se-webcam-full-hd-1080p-ho-tro-ai-co-chuc-nang-lam-dep?variant=1158320616'), null);
  assert.equal(extractExactPrice('sản phẩm giá 1.290.000 là gì'), 1290000);
});
