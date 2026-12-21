const test = require('node:test');
const assert = require('node:assert/strict');
const { isBotOptOutRequest, optOutAcknowledgement } = require('../src/botOptOut');

test('customer asks to stop the automatic replies', () => {
  for (const text of [
    'bên mình bỏ cái trả lời tự động đi', // real message, 15/12
    'ben minh bo cai tra loi tu dong di',
    'tắt bot đi shop',
    'shop tắt chatbot giùm mình',
    'Tắt cái chat bot đi',
    'dừng trả lời tự động giúp em',
    'ngừng tin nhắn tự động đi',
    'không muốn nói chuyện với bot',
    'ko chat với máy trả lời đâu',
    'đừng trả lời tự động nữa',
    'đừng để bot trả lời nữa',
    'không cần bot, cho mình gặp nhân viên',
    'cho mình gặp người thật',
    'muốn nói chuyện với nhân viên thật',
    'bot trả lời phiền quá tắt đi',
    'thôi bỏ auto reply đi',
    'chatbot hay nhân viên vậy, tắt bot đi'
  ]) {
    assert.equal(isBotOptOutRequest(text), true, text);
  }
});

test('questions about the bot, complaints and product questions are not a request to stop', () => {
  for (const text of [
    'ủa chatbot hay nhân viên đang trả lời vậy ạ?', // real message, 18/12
    'đây là bot hả',
    'có phải trả lời tự động không',
    'người thật hay bot vậy',
    'phiền lắm',
    'k trả lời đúng trọng tâm',
    'cho mình gặp nhân viên',
    'gimbal có tắt chế độ tự động được không',
    'đèn này tự động tắt sau bao lâu',
    'mic có tự động tắt khi không dùng không',
    'dùng bot livestream được không',
    'tắt máy rồi bật lại vẫn lỗi',
    'không ai trả lời hết vậy',
    'bọt biển chống gió mic còn không',
    'robot hút bụi bên mình có bán không'
  ]) {
    assert.equal(isBotOptOutRequest(text), false, text);
  }
});

test('the acknowledgement names the shop', () => {
  assert.match(optOutAcknowledgement('KingCom'), /Nhân viên KingCom sẽ trực tiếp trả lời/);
  assert.match(optOutAcknowledgement(''), /Nhân viên shop/);
});
