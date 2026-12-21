const test = require('node:test');
const assert = require('node:assert/strict');
const { isThanksOnly, isAckOnly, deviceOnlyName, looksLikeQuestion, isContextOnlyFollowUp, thanksReply } = require('../src/shortFollowUp');
const { generateReply } = require('../src/ai');
const { resolveConversationContext } = require('../src/conversationContext');

// Real short messages of 08-21/12 that were searched as new product questions.
const STATEMENTS = ['ok ạ', 'oke shop', 'dạ', 'Dạ sai mã ạ', 'nhầm đơn rồi ạ', '181 trương văn bang', 'Mai c qua nha',
  'cả 2', 'c gửi lệnh ttoan nhé', 'không cần á', 'Mình oder trên shopee', 'cho em ảnh sớm với nha'];

test('thanks and acknowledgements are recognized', () => {
  for (const text of ['Em cảm ơn ạ', 'dạ cảm ơn bạn', 'cảm ơn shop nhiều nha', 'thanks shop']) assert.equal(isThanksOnly(text), true, text);
  for (const text of ['cảm ơn, cho em hỏi giá mic', 'ok ạ']) assert.equal(isThanksOnly(text), false, text);
  for (const text of ['ok ạ', 'oke shop', 'dạ', 'Dạ vâng', 'được rồi ạ']) assert.equal(isAckOnly(text), true, text);
  assert.equal(isAckOnly('ok mình gửi ảnh nhé'), false);
});

test('statements that name no product are context-only; questions keep the normal path', () => {
  for (const text of STATEMENTS) {
    assert.equal(looksLikeQuestion(text), false, text);
    assert.equal(isContextOnlyFollowUp({ userText: text, intent: 'general' }), true, text);
  }
  for (const text of ['Thêm ống lend là bao nhiu ạ', 'Shop gửi mã chân GoPro', 'còn hàng không shop', 'cao tối đa bao nhiêu', 'dung cho laptop khong', 'giá bao nhiêu', 'ship mấy ngày', 'có màu đen không']) {
    assert.equal(isContextOnlyFollowUp({ userText: text, intent: 'general' }), false, text);
  }
  // A product or brand of the message's own, a photo, a link or a product intent: search as before.
  assert.equal(isContextOnlyFollowUp({ userText: 'synco mà ạ', intent: 'general', signals: { brand_source: 'message' } }), false);
  assert.equal(isContextOnlyFollowUp({ userText: 'túi đựng riêng thôi', intent: 'general', signals: { category_source: 'message' } }), false);
  assert.equal(isContextOnlyFollowUp({ userText: 'ok ạ', intent: 'product_search' }), false);
  assert.equal(isContextOnlyFollowUp({ userText: 'ok [Internal image analysis: Brand: Boya]', intent: 'general' }), false);
  assert.equal(isContextOnlyFollowUp({ userText: 'BY-M1 nhé', intent: 'general', modelTokens: ['by-m1'] }), false);
});

test('a camera or phone named alone is read as the customer\'s device', () => {
  for (const text of ['Nikon Z6', 'A7c an', 'máy em là R50', 'ip 15 pro max', 'Sony A7 IV ạ', 'Fuji XS20']) assert.ok(deviceOnlyName(text), text);
  for (const text of ['Tiny 3', '15…', 'cả 2', '2c', 'M40 SE', 'Mic có dùng cho iPhone 15 không']) assert.equal(deviceOnlyName(text), '', text);
});

test('thanks reply follows a pending staff handoff', () => {
  assert.match(thanksReply({ history: [{ sender_type: 'ai', text: 'Dạ em đã chuyển nhân viên báo giá ạ' }], customerBrand: 'KingCom' }), /nhân viên KingCom sẽ phản hồi/);
  assert.match(thanksReply({ history: [], customerBrand: 'KingCom' }), /không có gì/);
});

const M40 = {
  current_product_name: 'Đèn LED Trợ Sáng Cầm Tay Zhiyun Fiveray M40 SE Combo Chính Hãng',
  current_product_sku: 'GZLM9',
  current_product_url: 'https://kingcom.com.vn/products/den-led-tro-sang-zhiyun-fiveray-m40-se-combo',
  requested_category: 'gimbal',
  context_confidence: 0.9
};
const ask = (userText, extra = {}) => generateReply({
  channel: 'zalo', userText, history: [{ sender_type: 'ai', text: 'Dạ em đã chuyển nhân viên gửi hóa đơn nháp ạ' }],
  customer: {}, intent: 'general', sourceKey: 'website/kingcom', sourceName: 'KingCom', sourceGroup: 'website',
  conversationContext: { ...M40, ...extra }
});

test('"dạ cảm ơn bạn" while buying the M40 gets a short reply, not a list of gimbals (17/12)', async () => {
  const result = await ask('dạ cảm ơn bạn');
  assert.equal(result.aiSource, 'rule_thanks');
  assert.deepEqual(result.ragProducts, []);
  assert.match(result.reply, /nhân viên KingCom sẽ phản hồi/);
});

test('"nhầm đơn rồi ạ" searches nothing and keeps only the product being discussed', async () => {
  const result = await ask('nhầm đơn rồi ạ');
  assert.match(result.aiSource, /context_followup/);
  assert.equal(result.searchQuery, '');
  assert.ok(result.ragProducts.length <= 1);
  assert.ok(result.ragProducts.every(p => p.sku === 'GZLM9'));
  assert.doesNotMatch(result.reply, /Weebill|Smooth|Link:/i);
});

test('"Nikon Z6" keeps the M40 as the product being discussed (19/12)', async () => {
  const context = resolveConversationContext({ userText: 'Nikon Z6', history: [], existingContext: M40, intent: 'general', sourceKey: 'website/kingcom' });
  assert.equal(context.current_product_sku, 'GZLM9');
  const result = await ask('Nikon Z6');
  assert.match(result.aiSource, /context_followup/);
  assert.ok(result.ragProducts.every(p => p.sku === 'GZLM9'));
  assert.doesNotMatch(result.reply, /SmallRig|L Bracket/i);
});

test('a camera named with no product discussed does not make a cage the current product', () => {
  const context = resolveConversationContext({ userText: 'Nikon Z6', history: [], existingContext: {}, intent: 'general', sourceKey: 'website/kingcom' });
  assert.equal(context.current_product_name || '', '');
});

test('"E hỏi flash mà" names a category: the normal search runs', async () => {
  const result = await ask('E hỏi flash mà');
  assert.doesNotMatch(String(result.aiSource), /context_followup/);
});
