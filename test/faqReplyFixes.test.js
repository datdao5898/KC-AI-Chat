const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { improveNoDataReply } = require('../src/messagePipeline');

// 2026-12-15: a full Black Mist answer (the judge's corrected reply) was sent with
// "Dạ em đã chuyển thông tin này cho nhân viên… xin thêm số điện thoại hoặc model" appended.
test('a complete reply is not padded with the staff/phone sentence; staff is still alerted', () => {
  const reply = 'Dạ, filter Black Mist tạo hiệu ứng khuếch tán ánh sáng, không phải lỗi ạ.';
  const handoff = { needed: true, reason: 'judge' };
  assert.equal(improveNoDataReply(reply, handoff, 'black mist có làm mờ hình không'), reply);
  assert.equal(handoff.needed, true);
  assert.match(improveNoDataReply('', handoff, 'còn hàng không'), /chuyển thông tin này cho nhân viên/);
  assert.equal(improveNoDataReply(reply, { needed: false }, 'x'), reply);
});

// "Đồ lỗi có được đổi mới liền không" was answered "đổi mới 1:1 trong 7 ngày" with no condition:
// the KingCom policy file lacked the check that the shared policy and FAQ-062 have.
test('the KingCom exchange policy states the check and what the customer sends', () => {
  const policy = fs.readFileSync(path.join(__dirname, '..', 'data', 'sources', 'website', 'kingcom', 'policies.md'), 'utf8');
  const line = policy.split('\n').find(l => l.includes('đổi mới 1:1'));
  assert.match(line, /kiểm tra xác nhận/);
  assert.match(line, /mã đơn/);
});

// "làm sao em biết hàng bên shop là chính hãng" only reached FAQ-004 ("có phải chính hãng không":
// "shop cam kết…"), not the how-to-check entry: it had no "kiểm tra" in it.
test('a how-to-check genuine question reaches FAQ-074', () => {
  const { matchServiceFaq } = require('../src/brandFaq');
  const ids = matchServiceFaq({ userText: 'làm sao em biết hàng bên shop là chính hãng', sourceKey: 'website/kingcom' }).map(c => c.id);
  assert.equal(ids[0], 'FAQ-074');
});
