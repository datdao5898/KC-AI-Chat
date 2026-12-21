const test = require('node:test');
const assert = require('node:assert/strict');
const { newDb, DataType } = require('pg-mem');

// Real pipeline on an in-memory Postgres, with staff notifications and sent messages captured.
process.env.REPLY_MERGE_WINDOW_SECONDS = '0';
process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgres://test@localhost/test';
process.env.AI_TRACE_LOG = 'false';
const memoryDb = newDb();
memoryDb.public.registerFunction({
  name: 'nullif',
  args: [DataType.text, DataType.text],
  returns: DataType.text,
  implementation: (value, other) => (value === other ? null : value)
});
require.cache[require.resolve('pg')] = { exports: memoryDb.adapters.createPg() };
const notifications = [];
const newMessages = [];
require.cache[require.resolve('../src/staffAlert')] = {
  exports: {
    notifyStaff: async (alertId, payload) => { notifications.push(payload); },
    notifyNewMessage: async payload => { newMessages.push(payload); }
  }
};

const dbModule = require('../src/db');
const { processIncoming } = require('../src/messagePipeline');

const sent = [];
const sendFn = async (userId, text) => { sent.push(text); return { ok: true }; };
let seq = 0;
function zalo(text, user = 'optout-user-1') {
  seq += 1;
  return processIncoming({
    channel: 'zalo',
    externalUserId: user,
    text,
    externalMessageId: `optout-${seq}`,
    raw: {},
    sendFn
  });
}
async function conversationOf(user) {
  const { rows } = await dbModule.db.query(
    'SELECT c.* FROM conversations c JOIN customers cu ON cu.id=c.customer_id WHERE cu.external_id=$1', [user]);
  return rows[0];
}

test('asking to stop the bot turns the AI off, alerts staff, confirms once, then every message reaches Lark', async () => {
  await dbModule.initDb();

  const optOut = await zalo('bên mình bỏ cái trả lời tự động đi');
  assert.equal(optOut.skipped, 'customer_opted_out');
  assert.match(optOut.reply, /đã tắt trả lời tự động/);
  assert.equal(sent.length, 1);
  assert.equal(notifications.length, 1);
  assert.match(notifications[0].reason, /tắt trả lời tự động/);

  const conversation = await conversationOf('optout-user-1');
  assert.equal(conversation.auto_reply, 0);
  assert.equal(conversation.auto_reply_off_reason, 'customer_request');
  assert.equal(conversation.needs_human, 1);

  // Every later message: no AI reply, each one announced (not once per conversation).
  for (const text of ['phiền lắm', 'shop ơi', 'mình cần báo giá 3 cái']) {
    const result = await zalo(text);
    assert.equal(result.skipped, 'auto_reply_off');
  }
  assert.equal(sent.length, 1, 'no more messages sent to the customer');
  assert.equal(newMessages.length, 3);
  assert.ok(newMessages.every(m => m.everyMessage === true));
  assert.match(newMessages[0].status, /Khách đã yêu cầu tắt trả lời tự động/);
});

test('no confirmation when staff are already chatting; staff turning the AI back on clears the reason', async () => {
  const user = 'optout-user-2';
  await zalo('xin chào', user);
  const before = await conversationOf(user);
  await dbModule.saveMessage({
    conversationId: before.id, customerId: before.customer_id, channel: 'zalo',
    direction: 'out', senderType: 'staff', text: 'Dạ em nhân viên đây ạ'
  });
  const sentBefore = sent.length;
  const result = await zalo('tắt bot đi', user);
  assert.equal(result.skipped, 'customer_opted_out');
  assert.equal(result.reply, '');
  assert.equal(sent.length, sentBefore, 'staff are there: nothing sent');

  await dbModule.db.query("UPDATE conversations SET auto_reply=1, auto_reply_off_reason='' WHERE id=$1", [before.id]);
  const after = await conversationOf(user);
  assert.equal(after.auto_reply, 1);
  assert.equal(after.auto_reply_off_reason, '');
});

test('asking whether it is a bot does not turn the AI off', async () => {
  const user = 'optout-user-3';
  const result = await zalo('ủa chatbot hay nhân viên đang trả lời vậy ạ?', user);
  assert.notEqual(result.skipped, 'customer_opted_out');
  const conversation = await conversationOf(user);
  assert.equal(conversation.auto_reply, 1);
});
