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

const fs = require('node:fs');
const path = require('node:path');
const { parseBrandFaq, matchServiceFaq, pickServiceFaq, pickedServiceFaqText, aiRulesText } = require('../src/brandFaq');
const { orderSupportHandoff } = require('../src/orderSupport');
const KINGCOM = path.join(__dirname, '..', 'data', 'sources', 'website', 'kingcom');
const entriesOf = file => parseBrandFaq(fs.readFileSync(path.join(KINGCOM, file), 'utf8'));

async function withMode(mode, run) {
  const saved = process.env.BRAND_FAQ_MODE;
  process.env.BRAND_FAQ_MODE = mode;
  try { return await run(); } finally {
    if (saved === undefined) delete process.env.BRAND_FAQ_MODE; else process.env.BRAND_FAQ_MODE = saved;
  }
}

test('all 371 questions of the training document are stored, and each is found by its own wording', () => {
  const brand = entriesOf('brand_faq.md');
  const service = entriesOf('service_faq.md');
  const stored = new Set([...brand, ...service].map(entry => entry.id));
  for (let n = 1; n <= 371; n += 1) assert.ok(stored.has(`FAQ-${String(n).padStart(3, '0')}`), `FAQ ${n}`);
  for (const entry of brand) assert.ok(ids(entry.question).includes(entry.id), entry.question);
  for (const entry of service.filter(item => !['dữ liệu thật', 'chính sách'].includes(item.tag))) {
    assert.ok(matchServiceFaq({ userText: entry.question, sourceKey: 'website/kingcom' }).some(item => item.id === entry.id), entry.question);
  }
});

test('a service entry is used only when the model confirms the meaning', async () => {
  const sourceKey = 'website/kingcom';
  await withMode('on', async () => {
    const userText = 'bị trừ tiền 2 lần';
    const picked = await pickServiceFaq({ userText, sourceKey, askModel: async () => '1' });
    assert.equal(picked.id, 'FAQ-331');
    assert.equal(picked.staff, true);
    assert.match(pickedServiceFaqText({ userText, sourceKey }), /OTP/);
    const unrelated = 'gửi e mã vận đơn';
    assert.equal(await pickServiceFaq({ userText: unrelated, sourceKey, askModel: async () => '0' }), null);
    assert.equal(pickedServiceFaqText({ userText: unrelated, sourceKey }), '');
    assert.equal(await pickServiceFaq({ userText: 'còn hàng không shop', sourceKey, askModel: async () => '1' }), null);
  });
  await withMode('off', async () => {
    assert.equal(await pickServiceFaq({ userText: 'bị trừ tiền 2 lần', sourceKey, askModel: async () => '1' }), null);
  });
});

test('safety signs always reach staff', () => {
  for (const text of ['pin bị phồng', 'pin máy bị phồng thì sao', 'phồng pin rồi shop ơi', 'đèn có mùi khét', 'sạc bốc khói']) assert.match(orderSupportHandoff(text).reason, /KHẨN/);
  for (const text of ['phông nền chụp ảnh giá sao', 'có pin dự phòng không', 'pin sạc dự phòng ulanzi']) assert.equal(orderSupportHandoff(text), null, text);
});

test('the AI rules are read from the source', () => {
  assert.match(aiRulesText('website/kingcom'), /OTP/);
  assert.equal(aiRulesText('website/newlite'), '');
});
