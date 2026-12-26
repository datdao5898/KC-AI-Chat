const test = require('node:test');
const assert = require('node:assert/strict');
const { newDb, DataType } = require('pg-mem');

// The three faults found in the live replies of 19-26/12/2026: empty or cut replies, "Hi"
// greeted in English, guessed products while the model provider was down.
process.env.REPLY_MERGE_WINDOW_SECONDS = '0';
process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgres://test@localhost/test';
process.env.AI_TRACE_LOG = 'false';
process.env.REPLY_JUDGE_ENABLED = 'false';
process.env.AUTO_SUMMARY = 'false';
const memoryDb = newDb();
memoryDb.public.registerFunction({
  name: 'nullif', args: [DataType.text, DataType.text], returns: DataType.text,
  implementation: (value, other) => (value === other ? null : value)
});
require.cache[require.resolve('pg')] = { exports: memoryDb.adapters.createPg() };
require.cache[require.resolve('../src/staffAlert')] = { exports: { notifyStaff: async () => {}, notifyNewMessage: async () => {} } };

const llmClient = require('../src/llmClient');
let answer = async () => 'Dạ KingCom chào anh/chị ạ.';
const prompts = [];
llmClient.chatCompletion = async request => {
  prompts.push(request.messages.map(message => message.content).join('\n'));
  return answer(request);
};
const dbModule = require('../src/db');
const { processIncoming, avoidRepeatedContactRequest } = require('../src/messagePipeline');
const { isBareGreeting, understandCustomerMessage } = require('../src/messageLanguage');

let nextId = 0;
async function send(text) {
  const sent = [];
  nextId += 1;
  const result = await processIncoming({
    channel: 'haravan_website', externalUserId: `safety-${nextId}`, text, externalMessageId: `safety-${nextId}`,
    raw: { siteName: 'kingcom' }, testMode: true, sendFn: async (user, reply) => { sent.push(reply); return {}; }
  });
  return { result, sent };
}

test('only the phone part is dropped when the shop already has the number', () => {
  const customer = { phone: '0944190237' };
  const cut = text => avoidRepeatedContactRequest(text, customer, 'kiểm tra giúp mình');
  assert.equal(
    cut('Dạ anh/chị vui lòng gửi giúp em mã đơn hàng hoặc số điện thoại đặt hàng để nhân viên kiểm tra ạ.'),
    'Dạ anh/chị vui lòng gửi giúp em mã đơn hàng để nhân viên kiểm tra ạ.'
  );
  assert.match(cut('Dạ, em ghi nhận ạ. Anh/Chị gửi giúp em mã đơn hoặc số điện thoại đặt hàng (0989636941) để nhân viên kiểm tra nha.'), /gửi giúp em mã đơn để nhân viên/);
  assert.match(cut('Anh/chị cho em xin số điện thoại hoặc mã đơn ạ.'), /xin mã đơn ạ/);
});

test('bare greetings are recognised, real messages are not', () => {
  for (const text of ['Hi', 'hi em', 'hi', 'Hello shop!', 'alo ạ']) assert.equal(isBareGreeting(text), true, text);
  for (const text of ['Hi, do you have this in stock?', 'hello how much', 'high', 'giá bao nhiêu', '']) assert.equal(isBareGreeting(text), false, text);
});

test('"Hi" stays Vietnamese unless the customer already wrote in another language', async () => {
  const unused = async () => { throw new Error('no model call expected'); };
  assert.equal((await understandCustomerMessage({ text: 'Hi', history: [] }, unused)).language, 'vi');
  const foreign = async () => '{"language":"en","vietnamese":"Xin chào"}';
  const history = [{ sender_type: 'customer', text: 'Do you ship to Hanoi?' }];
  assert.equal((await understandCustomerMessage({ text: 'Hi', history }, foreign)).language, 'en');
});

test('with the provider down the customer only hears that staff will reply', async () => {
  await dbModule.initDb();
  answer = async () => { throw new Error('403 This model is not available in your region'); };
  for (const text of ['tư vấn giúp mình micro thu âm phòng họp loại nào tốt', 'báo giá sau discount giúp mình']) {
    const { result, sent } = await send(text);
    assert.equal(sent.length, 1);
    assert.match(sent[0], /đã chuyển tin nhắn .* nhân viên/, text);
    assert.doesNotMatch(sent[0], /https?:|\d{3}đ|VAT/);
    assert.equal(result.needsHuman, true);
  }
});

test('"Hi" is greeted in Vietnamese, also while the provider is down', async () => {
  const { sent } = await send('Hi');
  assert.match(sent[0], /[Cc]hào/);
  assert.doesNotMatch(sent[0], /Hello|How can/i);
});
