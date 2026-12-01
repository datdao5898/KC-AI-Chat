const test = require('node:test');
const assert = require('node:assert/strict');
const { generateReply, buildProductSpecsEvidenceReply } = require('../src/ai');
const { searchProducts, isQuantityToken } = require('../src/rag');

// Real Zalo messages from 2026-11-28..12-01 that got another product's price or specs.
const ZALO = { channel: 'zalo', history: [], customer: {}, sourceKey: 'zalo/3671093085974343975', sourceName: 'KingCom', sourceGroup: 'zalo' };
const FS300B_PHOTO = 'Khách gửi hình ảnh sản phẩm.\n\n[Internal image analysis: Product type: Studio LED light. Brand: NANLITE. Model: FS-300B. Visible text: NANLITE; FS-300B; Công suất 300W; Ngàm Bowens Mount; 2700K-6500K. Visual description: Product image shows a black studio light with a reflector and mounting yoke.]';
const BM88_STOCK = 'mình còn mẫu này không\n\n[Internal image analysis: Product type: Microphone boom arm desk mount. Brand: FIFINE. Model: BM88. Visible text: FIFINE BM88 Chân Đế Tầm Thấp Linh Hoạt Cho Micro Tải Trọng 1.5kg; Thương hiệu: FiFine; SKU: FETA3. Visual description: Black articulated microphone arm with a desk clamp and a small attachment at the end.]';

test('"2c" is a quantity, but real catalog codes like 6C and 150C stay model codes', () => {
  assert.equal(isQuantityToken('2c'), true);
  assert.equal(isQuantityToken('20sp'), true);
  assert.equal(isQuantityToken('3cai'), true);
  assert.equal(isQuantityToken('6c'), false);
  assert.equal(isQuantityToken('150c'), false);
  assert.equal(isQuantityToken('bm88'), false);
});

test('"OBSBOT Meet 2: 2c" finds Meet 2, not another product with a 2 and a c', () => {
  for (const query of ['OBSBOT Meet 2: 2c\ne xin giá 2c nhé ạ', 'OBSBOT Meet 2: 2c ạ']) {
    const [top] = searchProducts(query, 3, { sourceKey: ZALO.sourceKey });
    assert.match(top?.name || '', /OBSBOT Meet 2/i, query);
  }
});

test('quantity handling keeps searches for Nanlite C models working', () => {
  assert.match(searchProducts('giá nanlite 150c', 3, { sourceKey: ZALO.sourceKey })[0]?.name || '', /150C/);
  const pavo = searchProducts('Nanlite PavoTube II 6C', 3, { sourceKey: ZALO.sourceKey });
  assert.ok(pavo.some(p => /PavoTube II 6C/i.test(p.name)));
});

test('price for "OBSBOT Meet 2: 2c" quotes Meet 2', async () => {
  const result = await generateReply({ ...ZALO, intent: 'price', userText: 'OBSBOT Meet 2: 2c\ne xin giá 2c nhé ạ' });
  assert.match(result.ragProducts[0]?.name || '', /OBSBOT Meet 2/i);
  assert.match(result.reply, /OBSBOT Meet 2/i);
  assert.doesNotMatch(result.reply, /Tail|SmallRig/i);
});

test('a photo of NANLITE FS-300B finds FS-300B (FN134), not Compac 68', async () => {
  const result = await generateReply({ ...ZALO, intent: 'product_specs', userText: FS300B_PHOTO });
  assert.equal(result.ragProducts[0]?.sku, 'FN134');
  assert.match(result.reply, /FS-300B/i);
  assert.doesNotMatch(result.reply, /Compac/i);
});

test('a photo of a model the shop does not carry gets no other light\'s specs', async () => {
  const userText = FS300B_PHOTO.replace(/FS-300B/g, 'FS-999X');
  const result = await generateReply({ ...ZALO, intent: 'product_specs', userText });
  assert.notEqual(result.aiSource, 'direct_catalog_product_specs');
  assert.doesNotMatch(result.reply, /Compac|FS-300/i);
  assert.match(result.reply, /NANLITE FS-999X/i);
});

test('"mình còn mẫu này không" with a photo is not answered with the catalog description', async () => {
  const result = await generateReply({ ...ZALO, intent: 'product_specs', userText: BM88_STOCK });
  assert.notEqual(result.aiSource, 'direct_catalog_product_specs');
  assert.equal(result.ragProducts[0]?.sku, 'FETA3');
});

test('price for "OBSBOT Meet 2: 2c" says the quantity and hands over to staff', async () => {
  const result = await generateReply({ ...ZALO, intent: 'price', userText: 'OBSBOT Meet 2: 2c\ne xin giá 2c nhé ạ' });
  assert.match(result.reply, /cần 2 chiếc/);
  assert.equal(result.handoff?.needed, true);
});

test('"BOYA Link 3" finds BOYALINK 3 written as one word', () => {
  for (const query of ['BOYA Link 3', 'boya link']) {
    const [top] = searchProducts(query, 3, { sourceKey: ZALO.sourceKey });
    assert.match(top?.name || '', /BOYALINK 3/i, query);
  }
  const [smallrig] = searchProducts('Small Rig 3212', 3, { sourceKey: ZALO.sourceKey });
  assert.match(smallrig?.name || '', /SmallRig 3212/i);
});

test('general specs list the description\'s spec table, never a cut-off description', () => {
  // Same layout as FIFINE BM88 on kingcom.com.vn: one table cell per line.
  const table = {
    name: 'FIFINE BM88 Chân Đế Tầm Thấp',
    url: 'https://kingcom.com.vn/products/fifine-bm88',
    description: 'Giá đỡ micro cho livestream.\nThông số kỹ thuật\nThông số\nChi tiết\nThương hiệu\nFIFINE\nModel\nBM88\nTải trọng tối đa\n1,5kg\nTầm với tối đa\n70,6cm\nGóc xoay ngang\n360°\nMua hàng chính hãng tại Kingcom\nSản phẩm được bảo hành chính hãng 12 tháng.'
  };
  const reply = buildProductSpecsEvidenceReply([table], 'thông số', 'vi');
  assert.match(reply, /- Tải trọng tối đa: 1,5kg/);
  assert.match(reply, /- Góc xoay ngang: 360°/);
  assert.doesNotMatch(reply, /Mua hàng|Mô tả catalog/);

  const dashes = { name: 'NANLite Compac 68', description: 'Thông số kĩ thuật: – Nguồn điện: 100-240V AC – Công suất: 68W – Nhiệt độ màu: 5600K – Trọng lượng sản phẩm (KG): 2,5' };
  assert.match(buildProductSpecsEvidenceReply([dashes], 'thông số', 'vi'), /- Công suất: 68W/);

  // Only marketing text: no direct reply, the model summarises it instead.
  const prose = { name: 'Nanlite FS-300B', description: 'Nanlite FS-300B Đèn studio thiết kế bóng đèn AC hai màu đẳng cấp cao, cung cấp tính linh hoạt.\nĐầu ra ánh sáng tuyệt vời cho mức giá hợp lý\n- Với mức giá này đèn rất sáng.' };
  assert.equal(buildProductSpecsEvidenceReply([prose], 'thông số', 'vi'), null);
});

test('a spec table flattened to one row per line is listed row by row', () => {
  // Same layout as BOYALINK 3 on kingcom.com.vn.
  const product = {
    name: 'Micro Không Dây BOYALINK 3',
    description: 'Giới thiệu.\nThông số kỹ thuật\nThông số Chi tiết\nKết nối Không dây 2.4GHz\nChất lượng thu 48kHz / 24bit\nKhoảng cách 300m (không vật cản)\nBảo hành 24 tháng\nBộ sản phẩm gồm\n- 2 micro (bộ phát)'
  };
  const reply = buildProductSpecsEvidenceReply([product], 'thông số', 'vi');
  assert.match(reply, /- Kết nối Không dây 2\.4GHz\n/);
  assert.match(reply, /- Bảo hành 24 tháng/);
  assert.doesNotMatch(reply, /Bộ sản phẩm|2 micro|: $/m);
});

test('a photo naming "BOYA Link 3" is answered for BOYALINK 3, not asked again', async () => {
  const userText = 'Khách gửi hình ảnh sản phẩm.\n\n[Internal image analysis: Product type: Wireless microphone system. Brand: BOYA. Model: BOYA Link 3. Visible text: BOYA Link 3 – Wireless Microphone Specifications; BOYA Link 3 Wireless Microphone; Type-C / Lightning; BOYA. Visual description: A specifications table for the BOYA Link 3 wireless microphone, with an image showing a black charging case, small microphone units, and a receiver.]';
  const result = await generateReply({ ...ZALO, intent: 'product_specs', userText });
  assert.notEqual(result.aiSource, 'rule_context_clarification');
  assert.match(result.ragProducts[0]?.name || '', /BOYALINK 3/i);
});

test('specs for "fifine bm88" (a mic arm) are not blocked as off-category for a mic brand', () => {
  const { validateAiReply } = require('../src/replyValidator');
  const product = searchProducts('fifine bm88', 1, { sourceKey: 'website/kingcom' })[0];
  assert.equal(product?.sku, 'FETA3');
  const reply = `Dạ, trong catalog của ${product.name} có các thông tin sau:\n\n- Tải trọng tối đa: 1,5kg\n\nLink sản phẩm: ${product.url}`;
  const result = validateAiReply({ userText: 'cho mình xin thông số fifine bm88', history: [], reply, ragProducts: [product] });
  assert.equal(result.ok, true, result.reason);
});

test('comparison highlights never print a spec row as "label: " with an empty value', async () => {
  const result = await generateReply({ ...ZALO, intent: 'buy', userText: 'nên mua boya mini 2 hay boyalink 3 để quay vlog' });
  // No "Kết nối Không dây 2.4GHz: ;" and no description cut off mid-word.
  assert.doesNotMatch(result.reply, /\S:\s*;/);
  assert.doesNotMatch(result.reply, /Thông số nổi bật: .{150,}/);
});

test('the judge sees the spec table and that staff are being notified', () => {
  const { buildJudgePrompt } = require('../src/replyJudge');
  const product = {
    name: 'FIFINE BM88', sku: 'FETA3', price: '1360000',
    description: `${'Giới thiệu dài. '.repeat(40)}\nThông số kỹ thuật\nThông số\nChi tiết\nTải trọng tối đa\n1,5kg\nTầm với tối đa\n70,6cm\nGóc xoay ngang\n360°\nMua hàng chính hãng tại Kingcom`
  };
  const prompt = buildJudgePrompt({
    userText: 'cho mình xin thông số fifine bm88', reply: '- Tầm với tối đa: 70,6cm', ragProducts: [product],
    aiSource: 'direct_catalog_product_specs', sourceKey: 'website/kingcom',
    handoff: { needed: true, reason: 'Khách cần 2 chiếc' }
  });
  assert.match(prompt, /Specification table from the catalog description: .*Tầm với tối đa: 70,6cm/);
  assert.match(prompt, /IS being handed over to .* staff now \(Khách cần 2 chiếc\)/);
  assert.match(buildJudgePrompt({ userText: 'x', reply: 'y', sourceKey: 'website/kingcom' }), /no staff handoff is planned/);
});
