const test = require('node:test');
const assert = require('node:assert/strict');

// Mistakes the agent made on real messages 19-26/12/2026 (agent_shadow.log).
const rag = require('../src/rag');
const { mapProduct } = require('../src/catalogSync');
const { modelNote } = require('../src/modelMatch');
const mismatch = (asked, names) => modelNote(asked, names).not_the_model_asked || '';

const XM_URL = 'https://kingcom.com.vn/products/synco-xmic-xm2-xm8';
const row = mapProduct({
  id: 9,
  title: 'SYNCO XMic - Hệ Thống Micro Không Dây Chính Hãng | Kingcom',
  handle: 'synco-xmic-xm2-xm8',
  vendor: 'SYNCO',
  options: [{ name: 'Phiên bản' }],
  body_html: '<p>Micro không dây</p>',
  variants: [
    { id: 1163158460, title: 'XM2', sku: 'TXM2', price: 8320000, available: true },
    { id: 1163158461, title: 'XM8', sku: 'TXM8', price: 33300000, available: true }
  ]
}, 'https://kingcom.com.vn', {}, new Map(), new Map());
rag.loadProducts = () => [row];
rag.searchProducts = () => [row];
const { runTool } = require('../src/agentTools');
const llm = require('../src/llmClient');
const { buildSystemPrompt, knownOrderCode, runAgent } = (() => {
  llm.chatWithTools = (...args) => fakeChat(...args);
  return require('../src/agent');
})();
let fakeChat = async () => ({ content: 'Dạ vâng ạ', toolCalls: [], usage: {} });

const call = (name, args, customer) => runTool(name, args, {
  sourceKey: 'website/kingcom',
  state: { products: new Map(), policies: new Set(), handoff: null },
  customer
});

test('the variant in the customer link decides price, whatever link the model passes', () => {
  const link = `${XM_URL}?variant=1163158461&srsltid=abc`;
  for (const url of [link, XM_URL]) {
    const result = call('get_product', { url }, { customerText: `${link} giá bao nhiêu` });
    assert.equal(result.found, true);
    assert.equal(result.price, 33300000);
    assert.equal(result.price_and_stock_are_for, 'XM8');
  }
  assert.equal(call('search_products', { query: 'synco xmic' }, { customerText: link }).products[0].price, 33300000);
  const later = call('get_product', { url: XM_URL }, { customerText: 'còn hàng không', earlierTexts: [link] });
  assert.equal(later.price, 33300000, 'the link earlier in the chat still counts');
});

test('a newly named variant beats an older link', () => {
  const result = call('get_product', { url: XM_URL }, {
    customerText: 'còn XM2 thì sao', earlierTexts: [`${XM_URL}?variant=1163158461`]
  });
  assert.equal(result.price, 8320000);
});

test('every version is listed with its own price', () => {
  const result = call('get_product', { url: XM_URL }, {});
  assert.equal(result.all_versions.length, 2);
  assert.match(result.all_versions[1], /^XM8: 33\.300\.000đ/);
});

test('a near model is marked, the same model is not', () => {
  assert.match(mismatch('Zeapon Micro 2 Plus', ['Zeapon Micro 2 Slider']), /plus/);
  assert.match(mismatch('grip iphone 17 pro', ['SmallRig Grip iPhone 17 Pro Max']), /pro max|"max"/);
  assert.match(modelNote('viltrox EF-L', ['Viltrox EF-L Pro']).version_note, /pro/);
  assert.match(mismatch('viltrox EF-L pro', ['Viltrox EF-L']), /pro/);
  assert.equal(mismatch('iphone 17 pro', ['Case iPhone 17 Pro / 17 Pro Max']), '');
  assert.equal(mismatch('Zeapon Micro 2', ['Zeapon Micro 2 Slider']), '');
  assert.equal(mismatch('ip 17 prm', ['Case iPhone 17 Pro Max']), '');
  // Real pages: the only 35mm F1.7 is the Air, and a grip without a phone name fits any phone.
  assert.match(modelNote('Viltrox 35mm f1.7', ['Viltrox AF 35mm F1.7 Air For Sony E']).version_note, /air/);
  assert.match(mismatch('Telesin Master Grip iPhone 16 Pro', ['Telesin Master Grip Cho iPhone 18 Pro, 18 Pro Max']), /đời 16/);
  assert.equal(mismatch('Telesin Master Grip iPhone 18 Pro', ['Telesin Master Grip Cho iPhone 18 Pro, 18 Pro Max']), '');
  assert.deepEqual(modelNote('Telesin master grip iphone 16 pro', ['Tay cầm từ tính Telesin Fun Shot']), {});
  assert.equal(mismatch('tripod mini', ['Chân máy để bàn Ulanzi MT-08']), '');
  assert.equal(mismatch('đèn led', ['Đèn LED Nanlite Forza 60']), '');
});

test('an order code already sent is not asked for again', () => {
  assert.equal(knownOrderCode(['mã vận đơn 841234567 của mình', 'x']), '841234567');
  assert.equal(knownOrderCode(['đơn #10234']), '10234');
  assert.equal(knownOrderCode(['giá 1500000 đúng không', '']), '');
  const prompt = buildSystemPrompt({
    customerBrand: 'KingCom', sourceKey: 'website/kingcom', userText: 'sao chưa thấy giao',
    history: [{ sender_type: 'customer', text: 'mã đơn 10234' }]
  });
  assert.match(prompt, /đã gửi mã 10234/);
});

test('an order message is answered by the agent and staff are alerted anyway', async () => {
  fakeChat = async () => ({ content: 'Dạ em đã báo nhân viên kiểm tra đơn giúp anh/chị ạ.', toolCalls: [], usage: {} });
  const result = await runAgent({ userText: 'Kiểm tra giúp tôi mã đơn hàng #101888', sourceKey: 'website/kingcom' });
  assert.equal(result.handoff.needed, true);
  assert.match(result.agentEvidence, /staff WAS notified/);
});

test('a safety report keeps the urgent alert when the model writes its own reason', async () => {
  let round = 0;
  fakeChat = async () => (round++ === 0
    ? { content: '', toolCalls: [{ id: 'a', type: 'function', function: { name: 'handoff_to_staff', arguments: '{"reason":"khách hỏi pin"}' } }], usage: {} }
    : { content: 'Dạ anh/chị ngừng sạc ngay giúp em ạ.', toolCalls: [], usage: {} });
  const result = await runAgent({ userText: 'pin mình mua bị phồng rồi shop ơi', sourceKey: 'website/kingcom' });
  assert.match(result.handoff.reason, /^KHẨN/);
});
