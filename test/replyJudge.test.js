const test = require('node:test');
const assert = require('node:assert/strict');
const {
  judgeAiReply,
  approveTrustedSourceStoreInfo,
  buildJudgePrompt,
  judgeUnavailableResult,
  isTrustedDeterministicReplySource
} = require('../src/replyJudge');
const { buildStoreContactReply } = require('../src/storeContacts');

test('trusted source store address is approved without model judgment', async () => {
  const result = await judgeAiReply({
    aiSource: 'rule_source_store_info',
    intent: 'store_info',
    sourceKey: 'website/kingcom',
    customerBrand: 'KingCom',
    reply: buildStoreContactReply({ sourceKey: 'website/kingcom', lang: 'vi' })
  });

  assert.equal(result.approve, true);
  assert.equal(result.needsHandoff, false);
  assert.equal(result.deterministic, true);
});

test('the exact FAQ hotline answer is approved without model judgment', () => {
  const payload = { aiSource: 'rule_source_store_info', intent: 'store_info', sourceKey: 'website/kingcom', customerBrand: 'KingCom' };
  const answer = buildStoreContactReply({ sourceKey: 'website/kingcom', lang: 'vi', userText: 'hotline shop là gì' });

  assert.match(answer, /HOTLINE HCM: 0903 898 478/);
  assert.equal(approveTrustedSourceStoreInfo({ ...payload, reply: answer })?.deterministic, true);
  assert.equal(approveTrustedSourceStoreInfo({ ...payload, reply: answer.replace('478', '479') }), null);
});

test('store address outside source FAQ is not auto-approved', () => {
  const result = approveTrustedSourceStoreInfo({
    aiSource: 'rule_source_store_info',
    intent: 'store_info',
    sourceKey: 'website/kingcom',
    customerBrand: 'KingCom',
    reply: 'Dạ địa chỉ là 123 địa chỉ không có trong FAQ.'
  });

  assert.equal(result, null);
});

test('judge prompt uses compact context and active product state', () => {
  const longHistoryText = 'khach hoi rat dai '.repeat(200);
  const longDescription = 'catalog description '.repeat(500);
  const prompt = buildJudgePrompt({
    channel: 'haravan_website',
    userText: 'thong so cua no',
    history: Array.from({ length: 12 }, (_, index) => ({
      sender_type: index % 2 ? 'ai' : 'customer',
      text: `${index}: ${longHistoryText}`
    })),
    reply: 'Da em gui thong so dung san pham.',
    ragProducts: [{
      name: 'May Tao Khoi Cam Tay Lensgo Smoke B',
      sku: 'XLS1',
      vendor: 'Lensgo',
      price: '3390000',
      url: 'https://newlite.vn/products/may-tao-khoi-cam-tay-lensgo-smoke-b',
      description: longDescription
    }],
    intent: 'product_specs',
    sourceKey: 'website/newlite',
    sourceName: 'NewLite',
    sourceGroup: 'website',
    customerBrand: 'NewLite',
    aiSource: 'provider_product_specs',
    searchQuery: 'thong so Lensgo Smoke B',
    conversationContext: {
      current_product_name: 'May Tao Khoi Cam Tay Lensgo Smoke B',
      current_product_sku: 'XLS1',
      context_confidence: 0.9
    },
    webSources: [{
      title: 'Official manual',
      url: 'https://example.com/manual',
      content: 'manual content '.repeat(300)
    }]
  });

  assert.match(prompt, /Conversation context state:/);
  assert.match(prompt, /May Tao Khoi Cam Tay Lensgo Smoke B/);
  assert.match(prompt, /\[truncated\]/);
  // The source's full policy and FAQ are included on purpose (see the next test); the rest stays compact.
  const knowledgeStart = prompt.indexOf('Trusted FAQ and policy knowledge');
  const knowledgeEnd = prompt.indexOf('Verified store contact info');
  assert.ok(prompt.length - (knowledgeEnd - knowledgeStart) < 16000);
  assert.ok(prompt.length < 45000);
});

// Week of 2026-12-01: the judge saw 6 messages and the policy only for policy questions, and
// called "giao tỉnh 3-5 ngày, COD" in an answer to "Mình ở tỉnh á", or an order staff confirmed
// 8 messages earlier, invented.
test('judge sees the 12 recent messages, the earlier-conversation summary and the full policy', () => {
  const history = Array.from({ length: 12 }, (_, index) => ({
    sender_type: index % 2 ? 'staff' : 'customer',
    text: index === 0 ? 'NV: em chốt đơn Tiny 3 Lite giao Tân Bình nhé' : `tin ${index}`
  }));
  const prompt = buildJudgePrompt({
    userText: 'Mình ở tỉnh á',
    reply: 'Dạ tỉnh thì giao 3-5 ngày, có COD ạ',
    history,
    sourceKey: 'website/kingcom',
    customer: { profile_summary: 'Khách đã đặt Tiny 3 Lite hôm 05/12' }
  });
  assert.match(prompt, /chốt đơn Tiny 3 Lite/);
  assert.match(prompt, /Khách đã đặt Tiny 3 Lite hôm 05\/12/);
  assert.match(prompt, /Policies \(full\):/);
  assert.match(prompt, /FAQ \(full\):/);
  assert.match(prompt, /COD/);
});

test('judge unavailable fallback does not force handoff', () => {
  const result = judgeUnavailableResult('OpenAI returned empty response (finish_reason=length)');

  assert.equal(result.approve, true);
  assert.equal(result.needsHandoff, false);
  assert.equal(result.confidence, 0.2);
  assert.match(result.reason, /AI chấm không chạy được/);
});

test('judge unavailable fallback hands off when REPLY_JUDGE_FAIL_CLOSED=true', () => {
  process.env.REPLY_JUDGE_FAIL_CLOSED = 'true';
  try {
    const result = judgeUnavailableResult('OpenAI 400: reasoning is mandatory');
    assert.equal(result.approve, false);
    assert.equal(result.needsHandoff, true);
    assert.match(result.correctedReply, /chuyển thông tin cho nhân viên/);
  } finally {
    delete process.env.REPLY_JUDGE_FAIL_CLOSED;
  }
});

test('judge prompt shows synced stock status without quantities', () => {
  const prompt = buildJudgePrompt({
    userText: 'MT-38 còn hàng không',
    reply: 'Dạ MT-38 còn hàng ạ.',
    ragProducts: [
      { name: 'Ulanzi MT-38', price: '179000', stock_total: '27', url: 'https://kingcom.com.vn/products/mt-38' },
      { name: 'Ulanzi MT-99', price: '199000', stock_total: '0' },
      { name: 'Ulanzi MT-00', price: '99000' }
    ]
  });
  assert.match(prompt, /Ulanzi MT-38[^\n]*Stock status[^\n]*con hang/);
  assert.match(prompt, /Ulanzi MT-99[^\n]*het hang/);
  assert.match(prompt, /Ulanzi MT-00[^\n]*chua ro/);
  assert.doesNotMatch(prompt, /\b27\b/);
});

test('judge unavailable fallback blocks obvious product drift on follow-up questions', () => {
  const result = judgeUnavailableResult('OpenAI returned empty response (finish_reason=length)', {
    userText: 'có kèm remote không',
    intent: 'general',
    reply: 'NewLite tìm thấy sản phẩm phù hợp: Kingjoy LC-26+LC-15 Ngàm kẹp điện thoại + Remote (SKU: FK139), giá 49.000đ.',
    conversationContext: {
      current_product_name: 'Ulanzi MT-78 Tripod Black',
      current_brand: 'Ulanzi',
      current_source_key: 'website/newlite'
    },
    ragProducts: [{
      name: 'Kingjoy LC-26+LC-15 Ngàm kẹp điện thoại + Remote',
      brand: 'Kingjoy',
      sku: 'FK139'
    }]
  });

  assert.equal(result.approve, false);
  assert.equal(result.needsHandoff, true);
  assert.equal(result.riskType, 'wrong_product');
  assert.match(result.correctedReply, /chuyển thông tin cho nhân viên/i);
});

test('only low-risk deterministic reply sources skip the model judge', async () => {
  for (const aiSource of ['rule_policy', 'rule_no_catalog_match']) {
    assert.equal(isTrustedDeterministicReplySource(aiSource), true);
    const result = await judgeAiReply({
      aiSource,
      intent: 'product_search',
      reply: 'Câu trả lời được tạo trực tiếp từ dữ liệu đã xác định.'
    });

    assert.equal(result.approve, true);
    assert.equal(result.needsHandoff, false);
    assert.equal(result.skipped, 'deterministic_reply_source');
  }

  assert.equal(isTrustedDeterministicReplySource('direct_catalog_product_specs'), false);
  assert.equal(isTrustedDeterministicReplySource('rule_scoped_products'), false);
});

test('provider and fallback replies still require model or local judge checks', () => {
  assert.equal(isTrustedDeterministicReplySource('rule_source_store_info'), false);
  assert.equal(isTrustedDeterministicReplySource('provider'), false);
  assert.equal(isTrustedDeterministicReplySource('provider_web_product_specs'), false);
  assert.equal(isTrustedDeterministicReplySource('fallback'), false);
});

test('local judge allows different catalog models for an alternative product request', () => {
  const result = judgeUnavailableResult('OpenAI timeout after 45000ms', {
    userText: 'mình muốn tư vấn sản phẩm tai nghe khác',
    intent: 'product_search',
    reply: [
      'Dạ NewLite còn các lựa chọn khác:',
      '1. Fifine H6 - Tai nghe USB',
      '2. Fifine H9 - Tai nghe USB'
    ].join('\n'),
    conversationContext: {
      current_product_name: 'BOYA BY-HP2 Tai nghe giám sát',
      current_brand: 'Boya',
      alternative_product_request: true,
      previous_product_name: 'BOYA BY-HP2 Tai nghe giám sát',
      previous_product_sku: 'FB501'
    },
    ragProducts: [
      { name: 'Fifine H6 - Tai nghe USB', brand: 'Fifine', sku: 'FEKA1' },
      { name: 'Fifine H9 - Tai nghe USB', brand: 'Fifine', sku: 'FEKA3' }
    ]
  });

  assert.equal(result.approve, true);
  assert.equal(result.needsHandoff, false);
});

// Week of 2026-12-01: the judge saw 5 of the 12 products the reply was written from, without
// descriptions, and called the 6th (Ulanzi BT03 cart) and description facts invented.
test('judge sees every product the reply saw, with its description', () => {
  const ragProducts = Array.from({ length: 12 }, (_, index) => ({
    name: index === 7 ? 'Xe đẩy chụp ảnh Ulanzi BT03' : `San pham ${index}`,
    price: '4490000',
    description: index === 7 ? 'Chất liệu PU chống thấm, lót xốp chống va đập, có bánh xe' : 'mo ta'
  }));
  const prompt = buildJudgePrompt({ userText: 'Xe', reply: 'x', ragProducts, aiSource: 'provider' });
  assert.match(prompt, /Xe đẩy chụp ảnh Ulanzi BT03/);
  assert.match(prompt, /PU chống thấm/);
  assert.match(prompt, /12\. San pham 11/);
  const long = buildJudgePrompt({ userText: 'tải trọng', reply: 'x', ragProducts: [{ name: 'Zeapon Micro 3 E500', description: `${'a '.repeat(600)}tải trọng ngang lên đến 12kg` }] });
  assert.match(long, /tải trọng ngang lên đến 12kg/);
});
