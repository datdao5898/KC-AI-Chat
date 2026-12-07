const test = require('node:test');
const assert = require('node:assert/strict');
const { buildDashboardUrl, formatAlert, formatNewMessageAlert } = require('../src/staffAlert');

test('buildDashboardUrl opens the separated conversations page', () => {
  const previousBaseUrl = process.env.PUBLIC_BASE_URL;
  process.env.PUBLIC_BASE_URL = 'https://ai.kingcom.com.vn/';

  try {
    assert.equal(
      buildDashboardUrl('conversation id/123'),
      'https://ai.kingcom.com.vn/admin/conversations.html?conversation=conversation%20id%2F123'
    );
  } finally {
    if (previousBaseUrl === undefined) delete process.env.PUBLIC_BASE_URL;
    else process.env.PUBLIC_BASE_URL = previousBaseUrl;
  }
});

test('staff alert includes the current admin conversation URL', () => {
  const previousBaseUrl = process.env.PUBLIC_BASE_URL;
  process.env.PUBLIC_BASE_URL = 'https://ai.kingcom.com.vn';

  try {
    const message = formatAlert({
      channel: 'facebook',
      externalUserId: 'customer-1',
      intent: 'price',
      reason: 'Needs checking',
      text: 'Hello',
      conversationId: 'abc-123',
      sourceGroup: 'facebook',
      sourceName: 'Viltrox',
      sourceKey: 'facebook/260016447958834'
    });

    assert.match(
      message,
      /https:\/\/ai\.kingcom\.com\.vn\/admin\/conversations\.html\?conversation=abc-123/
    );
  } finally {
    if (previousBaseUrl === undefined) delete process.env.PUBLIC_BASE_URL;
    else process.env.PUBLIC_BASE_URL = previousBaseUrl;
  }
});

test('new message alert shows the customer message, AI reply and status', () => {
  const message = formatNewMessageAlert({
    channel: 'zalo',
    externalUserId: 'user-1',
    customer: { name: 'Anh Tuấn', phone: '0900000000' },
    text: 'Còn hàng không?',
    status: 'AI đã trả lời',
    reply: 'Dạ còn hàng ạ.',
    conversationId: 'conv-1',
    sourceName: 'KingCom Zalo'
  });
  assert.match(message, /KingCom - tin nhắn mới \(Zalo\)/);
  assert.match(message, /Tên: Anh Tuấn/);
  assert.match(message, /"Còn hàng không\?"/);
  assert.match(message, /Trạng thái: AI đã trả lời/);
  assert.match(message, /AI trả lời:\n"Dạ còn hàng ạ\."/);
  assert.match(message, /conversation=conv-1/);
});

test('new message alert omits the AI reply block when the AI stayed silent', () => {
  const message = formatNewMessageAlert({ channel: 'facebook', externalUserId: 'u', text: 'hi', status: 'Staff hours', conversationId: 'c' });
  assert.doesNotMatch(message, /AI trả lời/);
});

test('new message ping is sent once per conversation until it goes quiet', () => {
  const { shouldAnnounceNewMessage, resetNewMessageAlertState } = require('../src/staffAlert');
  const previous = process.env.NEW_MESSAGE_ALERT_QUIET_MINUTES;
  process.env.NEW_MESSAGE_ALERT_QUIET_MINUTES = '120';
  resetNewMessageAlertState();
  try {
    const t0 = Date.parse('2026-12-01T08:00:00Z');
    const min = 60 * 1000;
    assert.equal(shouldAnnounceNewMessage('conv-a', t0), true);
    assert.equal(shouldAnnounceNewMessage('conv-a', t0 + 5 * min), false);
    assert.equal(shouldAnnounceNewMessage('conv-b', t0 + 6 * min), true);
    // Messages keep the conversation "active": 100 min after the previous one is still quiet-free.
    assert.equal(shouldAnnounceNewMessage('conv-a', t0 + 105 * min), false);
    // Customer comes back after more than 2 hours of silence: ping again.
    assert.equal(shouldAnnounceNewMessage('conv-a', t0 + 230 * min), true);
    assert.equal(shouldAnnounceNewMessage(undefined, t0), true);
  } finally {
    resetNewMessageAlertState();
    if (previous === undefined) delete process.env.NEW_MESSAGE_ALERT_QUIET_MINUTES;
    else process.env.NEW_MESSAGE_ALERT_QUIET_MINUTES = previous;
  }
});
