const test = require('node:test');
const assert = require('node:assert/strict');
const { mapProduct } = require('../src/catalogSync');
const { applyAskedVariant } = require('../src/productVariant');
const { stockStatus, inStockAlternatives } = require('../src/rag');
const { validateAiReply } = require('../src/replyValidator');
const { buildJudgePrompt } = require('../src/replyJudge');

// 2026-12-14: "obsbot meet 2 còn hàng không" was answered "còn hàng, 2.490.000đ": all Meet 2
// colours were sold out, the price and stock were those of Meet Flip, sold on the same page.
function page(title, variants) {
  return mapProduct({
    id: 1, title, handle: 'p', vendor: 'X', options: [{ name: 'Phiên bản' }], body_html: '',
    variants: variants.map(([name, price, available], i) => ({ id: 100 + i, title: name, sku: `ZZTEST${i}`, price, available }))
  }, 'https://kingcom.com.vn', {}, new Map(), new Map());
}
const meet2 = page('OBSBOT Meet 2 Webcam 4K Hỗ Trợ AI', [
  ['MEET 2 (Grey)', 2590000, false], ['MEET 2 (White)', 2590000, false], ['MEET FLIP (Black)', 2490000, true]
]);
const ask = (product, text) => {
  const p = applyAskedVariant(product, text);
  return [p.price, stockStatus(p).status];
};

test('a sold-out model is not quoted with another model of the page', () => {
  assert.equal(meet2.price, '2490000');
  for (const text of ['obsbot meet 2 còn hàng không', 'OBSBOT Meet 2: 2c', 'meet2 giá sao', 'còn hàng không']) {
    assert.deepEqual(ask(meet2, text), ['2590000', 'out_of_stock'], text);
  }
  assert.deepEqual(ask(meet2, 'meet flip còn không'), ['2490000', 'in_stock']);
  const p = applyAskedVariant(meet2, 'meet 2 còn không');
  assert.deepEqual(inStockAlternatives(p).map(v => v.title), ['MEET FLIP (Black)']);
  assert.equal(p.name, meet2.name);
  assert.equal(applyAskedVariant(p, 'meet flip'), p);
});

test('close model names are told apart', () => {
  const dc = page('Monitor Viltrox DC-550 / DC-550 Pro / DC-550 Pro II', [['DC-550', 4490000, true], ['DC-550 PRO', 5190000, false], ['DC-550 PRO II', 5590000, false]]);
  assert.deepEqual(ask(dc, 'dc-550 giá'), ['4490000', 'in_stock']);
  assert.deepEqual(ask(dc, 'dc550 pro giá'), ['5190000', 'out_of_stock']);
  assert.deepEqual(ask(dc, 'DC-550 Pro II còn không'), ['5590000', 'out_of_stock']);
  const boya = page('BOYA BY-V1/V10/V2/V20', [['Boya V1 (V2.0)', 729000, true], ['Boya V2 (V2.0)', 900000, false], ['Boya V20 (V2.0)', 910000, true]]);
  assert.deepEqual(ask(boya, 'boya v2 còn không'), ['900000', 'out_of_stock']);
  assert.deepEqual(ask(boya, 'boya v20 còn không'), ['910000', 'in_stock']);
  const q5 = page('Gimbal Zhiyun Smooth Q5', [['SMOOTH Q5', 1969000, false], ['SMOOTH Q5 ULTRA COMBO', 2519000, true]]);
  assert.deepEqual(ask(q5, 'smooth q5 giá'), ['1969000', 'out_of_stock']);
  assert.deepEqual(ask(q5, 'smooth q5 ultra combo giá'), ['2519000', 'in_stock']);
  const miro = page('Nanlite Miro 30C / 60C', [['Miro 30C (Mint Blue)', 2990000, true], ['Miro 60C (Mint Blue)', 3990000, true]]);
  assert.deepEqual(ask(miro, 'miro 60c giá'), ['3990000', 'in_stock']);
});

test('a page whose variants the message and name do not tell apart is unchanged', () => {
  const lens = page('Ống Kính NISI ATHENA Prime 85mm T1.9', [['E Mount', 25900000, false], ['NiSi Lens Cap for 85mm T1.9', 399000, true]]);
  assert.equal(applyAskedVariant(lens, 'giá bao nhiêu'), lens);
  assert.doesNotMatch(applyAskedVariant(lens, 'lens nisi 85mm giá bao nhiêu').asked_variants || '', /Cap/);
  assert.equal(applyAskedVariant(lens, 'nisi lens cap 85mm').price, '399000');
  // The brand is not a variant: "đèn zhiyun 100w" does not mean the "ZHIYUN Dome Diffusion".
  const light = { ...page('Zhiyun Molus X100 RGB', [['X100 RGB (Pro)', 5000000, false], ['ZHIYUN Dome Diffusion', 980000, true]]), vendor: 'ZHIYUN' };
  assert.deepEqual(ask(light, 'đèn zhiyun 100w có hàng chưa'), ['5000000', 'out_of_stock']);
  assert.deepEqual(inStockAlternatives(applyAskedVariant(light, 'x100 rgb còn không')), []);
  const filter = page('Kase AGC CPL Filter (từ 37mm - 95mm)', [['37mm', 1, false], ['67mm', 2, true], ['95mm', 3, false]]);
  assert.equal(applyAskedVariant(filter, 'còn hàng không'), filter);
  assert.deepEqual(ask(filter, 'filter 67mm còn không'), ['2', 'in_stock']);
  const crane = page('Gimbal Zhiyun CRANE 4 Combo', [['Crane 4 Combo', 13900000, true], ['Crane 4', 12900000, true]]);
  assert.equal(applyAskedVariant(crane, 'giá bao nhiêu'), crane);
});

test('the alternative may be offered, and the judge knows which model is asked about', () => {
  const p = applyAskedVariant(meet2, 'meet 2 còn không');
  const prompt = buildJudgePrompt({ userText: 'meet 2 còn không', reply: 'x', ragProducts: [p] });
  assert.match(prompt, /customer asks about: MEET 2 \(Grey\), MEET 2 \(White\)/);
  assert.match(prompt, /MEET FLIP \(Black\)/);
  const result = validateAiReply({
    reply: 'Dạ OBSBOT Meet 2 giá 2.590.000đ đang hết hàng. Bên em có Meet Flip giá 2.490.000đ còn hàng ạ.',
    userText: 'obsbot meet 2 còn hàng không', ragProducts: [p]
  });
  assert.ok(!JSON.stringify(result).match(/unsupported_(price|availability)/), JSON.stringify(result));
});

test('"60c" in the product\'s name is its model, "2c" is a quantity', async () => {
  const { generateReply } = require('../src/ai');
  const result = await generateReply({
    channel: 'zalo', history: [], customer: {}, sourceKey: 'website/kingcom', sourceName: 'KingCom', sourceGroup: 'website',
    intent: 'price', userText: 'nanlite miro 60c giá bao nhiêu'
  });
  assert.doesNotMatch(result.reply, /cần 60 chiếc/);
  assert.match(result.ragProducts[0]?.name || '', /Miro 30C/i);
});
