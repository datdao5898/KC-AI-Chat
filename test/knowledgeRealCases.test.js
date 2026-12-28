// Defects found by replaying a week of real messages through RAG_ENGINE=v2 (2026-12-26).
const test = require('node:test');
const assert = require('node:assert/strict');
process.env.RAG_ENGINE = 'v2';
const { catalogIndex } = require('../src/knowledge/catalogIndex');
const { retrieve } = require('../src/knowledge/retrieve');
const { questionOf } = require('../src/knowledge/conversation');
const { classifyIntent } = require('../src/intent');
const { enforceVerifiedContactInfo } = require('../src/storeContacts');

const row = (sku, name, vendor, category, slug) => ({ sku, name, vendor, category, price: '1000000', url: `https://kingcom.com.vn/products/${slug}`, availability: 'in stock', inventory_quantity: '3', description: name });
const index = catalogIndex([
  row('A1', 'Slider Zeapon Micro 2 Plus', 'Zeapon', 'Slider', 'slider-zeapon-micro-2-plus'),
  row('A2', 'Motor Zeapon Micro 2 Plus', 'Zeapon', 'Slider', 'motor-zeapon-micro-2-plus'),
  row('A3', 'Zeapon Motoried Micro 2 Plus', 'Zeapon', 'Slider', 'zeapon-motoried-micro-2-plus'),
  row('B1', 'Ống Kính Viltrox AF 40mm F1.2 Pro APS-C cho Máy Ảnh Sony E', 'Viltrox', 'Ống kính', 'ong-kinh-viltrox-af-40mm-f1-2-pro-aps-c'),
  row('B2', 'Ống kính Viltrox AF 40mm F2.5 Full-Frame cho Sony E-mount', 'Viltrox', 'Ống kính', 'viltrox-af-40mm-f2-5'),
  row('C1', 'Báng Tay Cầm Chụp Ảnh, Quay Phim Chuyên Nghiệp Cho Điện Thoại iPhone 17 Pro Max (Standard Kit)', 'Telesin', 'Tay cầm điện thoại', 'bang-tay-cam-17'),
  row('C2', 'Báng Tay Cầm Chụp Ảnh, Quay Phim Telesin Master Grip Neo Kit for iPhone 18 Series (RED)', 'Telesin', 'Tay cầm điện thoại', 'master-grip-18'),
  row('C3', 'Telesin Master Grip Kit Tay Cầm Chụp Ảnh Kèm Ống Kính Tele Cho iPhone 18 Pro', 'Telesin', 'Tay cầm điện thoại', 'master-grip-18-pro')
]);
const first = text => retrieve(text, index).items[0];

test('the whole name of a product finds that product, however plain its words', () => {
  const item = first('Slider Zeapon Micro 2 Plus còn hàng không');
  assert.equal(item.kind, 'exact');
  assert.equal(item.doc.row.sku, 'A1');
});

test('a renamed page is found by its link even with a greeting beside it', () => {
  const text = 'https://kingcom.com.vn/products/ong-kinh-viltrox-af-40mm-f1-2-pro-aps | Chào shop bên mình hiện đã có sản phẩm này cho máy Sony ở Hà Nội chưa nhỉ';
  const item = first(text);
  assert.equal(item.kind, 'exact');
  assert.equal(item.doc.row.sku, 'B1');
  assert.notEqual(classifyIntent(text).intent, 'greeting');
});

test('the grip for the phone asked for comes before grips for other phones', () => {
  const item = first('Mình muốn hỏi thông tin master grip cho ip17prm');
  assert.equal(item.doc.row.sku, 'C1');
  assert.match(item.note, /17 pro max/i);
});

test('the widget button text is not the question', () => {
  assert.equal(questionOf('Chào bạn Tôi cần tư vấn Tv đèn này giúp mình nha').includes('Tôi cần tư vấn'), false);
  assert.equal(questionOf('Tôi cần tư vấn'), 'Tôi cần tư vấn');
});

test('dropping an unknown number does not add the shop addresses to an unrelated reply', () => {
  const reply = 'Dạ, em đã ghi nhận và nhờ nhân viên kiểm tra đơn hàng ạ. Nhân viên sẽ phản hồi anh theo số 0912345678.';
  const checked = enforceVerifiedContactInfo(reply, { sourceKey: 'website/kingcom', userText: 'Đơn hàng được lấy đi chưa ạ' });
  assert.equal(checked.reply, 'Dạ, em đã ghi nhận và nhờ nhân viên kiểm tra đơn hàng ạ.');
});

test('the decimal of an aperture is no quantity', () => {
  const { requestedQuantity } = require('../src/ai');
  assert.equal(requestedQuantity('Hi shop, cho hỏi con Viltrox 35mm f1.7 còn hàng k?'), 0);
  assert.equal(requestedQuantity('lấy anh 2c nhé'), 2);
  assert.equal(requestedQuantity('Viltrox 35mm f1.7 cần 3 cái'), 3);
});

test('a district next to the goods asked for does not turn the message into an address', () => {
  const { understand } = require('../src/knowledge/query');
  const lamps = catalogIndex([
    row('L1', 'Đèn LED Ulanzi VL120 RGB 2500K-9000K', 'Ulanzi', 'Đèn', 'den-led-ulanzi-vl120-rgb'),
    row('L2', 'Đèn Ulanzi VL49 Mini LED Video Light', 'Ulanzi', 'Đèn', 'den-ulanzi-vl49')
  ]);
  const asked = understand('To bằng bàn tay, loại đèn chỉnh nhiệt độ màu trắng vàng ấy ạ\nE ở quận 5 sg', lamps);
  assert.equal(asked.isAddress, false);
  assert.equal(asked.hasProduct, true);
  for (const text of ['353 An Dương Vương, phường Chợ Quán, quận 5', 'giao về quận 5 giúp e', 'Công ty Đèn Việt, quận 5']) {
    const reading = understand(text, lamps);
    assert.equal(reading.isAddress, true, text);
    assert.equal(reading.hasProduct, false, text);
  }
});
