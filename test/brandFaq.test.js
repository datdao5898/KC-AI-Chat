const test = require('node:test');
const assert = require('node:assert/strict');
const { matchBrandFaq, brandFaqText } = require('../src/brandFaq');

const ids = (userText, sourceKey = 'website/kingcom', conversationContext = {}) =>
  matchBrandFaq({ userText, sourceKey, conversationContext }).map(item => item.id);

test('a knowledge question finds its entry', () => {
  assert.equal(ids('ngàm bowens là gì')[0], 'FAQ-085');
  assert.equal(ids('fifine k688 có cần phantom 48v không')[0], 'FAQ-226');
  assert.equal(ids('gimbal zhiyun bị lệch đường chân trời')[0], 'FAQ-187');
  assert.equal(ids('có cần cài driver không', 'website/kingcom', { current_brand: 'OBSBOT' })[0], 'FAQ-133');
});

test('price, stock, buying and bare product names are left to live data', () => {
  for (const text of ['OBSBOT Meet 2', 'shop còn ngàm bowens không', 'giá gimbal zhiyun smooth 5s', 'anh hỏi mua đèn nanlite', 'chào shop']) {
    assert.deepEqual(ids(text), [], text);
  }
});

test('another brand never gets this brand\'s answer', () => {
  assert.deepEqual(ids('mic hollyland có bluetooth không'), []);
  assert.deepEqual(ids('mic godox chống ồn không'), []);
});

test('NewLite has no brand file; nothing reaches the prompt unless the mode is on', () => {
  assert.deepEqual(ids('ngàm bowens là gì', 'website/newlite'), []);
  const saved = process.env.BRAND_FAQ_MODE;
  process.env.BRAND_FAQ_MODE = 'shadow';
  assert.equal(brandFaqText({ userText: 'ngàm bowens là gì', sourceKey: 'website/kingcom' }), '');
  process.env.BRAND_FAQ_MODE = 'on';
  assert.match(brandFaqText({ userText: 'ngàm bowens là gì', sourceKey: 'website/kingcom' }), /Bowens là một chuẩn ngàm/);
  if (saved === undefined) delete process.env.BRAND_FAQ_MODE; else process.env.BRAND_FAQ_MODE = saved;
});
