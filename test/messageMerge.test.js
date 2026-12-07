const test = require('node:test');
const assert = require('node:assert/strict');
const { collectCustomerBurst, mergeBurstText, replyMergeWindowMs } = require('../src/messagePipeline');

test('burst is the customer messages after the last reply', () => {
  const burst = collectCustomerBurst([
    { direction: 'in', text: 'cũ' },
    { direction: 'out', text: 'Dạ' },
    { direction: 'in', text: 'Shop ơi' },
    { direction: 'in', text: 'còn Meet SE không' }
  ]);
  assert.deepEqual(burst.map(m => m.text), ['Shop ơi', 'còn Meet SE không']);
  assert.deepEqual(collectCustomerBurst([{ direction: 'in', text: 'a' }, { direction: 'out', text: 'b' }]), []);
});

test('merged text joins words and keeps what was recognized in photos', () => {
  const merged = mergeBurstText([
    { text: 'Shop ơi' },
    { text: '[Khách gửi hình ảnh sản phẩm]', raw_json: JSON.stringify({ _media: { vision: { recognized: true, searchText: 'OBSBOT Meet SE' } } }) },
    { text: 'mẫu này còn không' }
  ]);
  assert.equal(merged.text, 'Shop ơi\nmẫu này còn không');
  assert.match(merged.processing, /Internal image analysis: OBSBOT Meet SE/);
  assert.match(merged.stored, /\[Khách gửi hình ảnh sản phẩm\]/);
});

test('only pushed channels wait; the website widget and tests reply at once', () => {
  const previous = process.env.REPLY_MERGE_WINDOW_SECONDS;
  delete process.env.REPLY_MERGE_WINDOW_SECONDS;
  try {
    assert.equal(replyMergeWindowMs({ sendFn: () => {} }), 15000);
    assert.equal(replyMergeWindowMs({ sendFn: null }), 0);
    assert.equal(replyMergeWindowMs({ sendFn: () => {}, testMode: true }), 0);
  } finally {
    if (previous !== undefined) process.env.REPLY_MERGE_WINDOW_SECONDS = previous;
  }
});
