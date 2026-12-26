const test = require('node:test');
const assert = require('node:assert/strict');

const llm = require('../src/llmClient');
const { searchCatalog, runTool } = require('../src/agentTools');

function loadAgentWith(fakeChat) {
  llm.chatWithTools = fakeChat;
  delete require.cache[require.resolve('../src/agent')];
  return require('../src/agent');
}

test('search_products excludes brands, applies price and never exposes quantities', () => {
  const result = searchCatalog({ category: 'tripod', exclude_brands: ['Ulanzi', 'SmallRig'], max_price: 2000000, limit: 10 }, 'website/kingcom');
  assert.ok(result.products.length > 0);
  for (const p of result.products) {
    assert.doesNotMatch(`${p.brand} ${p.name}`, /ulanzi|smallrig/i);
    assert.ok(!p.price || p.price <= 2000000);
    assert.equal('inventory_quantity' in p, false);
    assert.equal('stock_total' in p, false);
  }
});

test('handoff tool records the reason', () => {
  const state = { products: new Map(), policies: new Set(), handoff: null };
  runTool('handoff_to_staff', { reason: 'Khách muốn chốt đơn' }, { sourceKey: 'website/kingcom', state });
  assert.deepEqual(state.handoff, { needed: true, reason: 'Khách muốn chốt đơn' });
});

test('agent calls a tool, then answers with a link it was given', async () => {
  let call = 0;
  let url = '';
  const { runAgent } = loadAgentWith(async ({ messages }) => {
    call += 1;
    if (call === 1) {
      return { content: '', toolCalls: [{ id: 't1', type: 'function', function: { name: 'search_products', arguments: JSON.stringify({ category: 'tripod', limit: 1 }) } }], usage: {} };
    }
    const toolMsg = messages.find(m => m.role === 'tool');
    url = JSON.parse(toolMsg.content).products[0].url;
    return { content: `Dạ bên em có mẫu này ạ: ${url}`, toolCalls: [], usage: {} };
  });
  const result = await runAgent({ userText: 'tư vấn tripod', sourceKey: 'website/kingcom', channel: 'haravan_website' });
  assert.equal(result.aiSource, 'agent');
  assert.match(result.reply, /Dạ bên em có mẫu này/);
  assert.equal(result.ragProducts.length, 1);
  assert.equal(result.agentTrace.tools[0].name, 'search_products');
});

test('agent reply with a link not returned by tools is rejected', async () => {
  const { runAgent } = loadAgentWith(async () => ({ content: 'Dạ anh xem https://kingcom.com.vn/products/khong-co-that ạ', toolCalls: [], usage: {} }));
  await assert.rejects(runAgent({ userText: 'tripod', sourceKey: 'website/kingcom' }), /link not returned by tools/);
});

test('phone numbers and emails stay on the deterministic flow, order messages reach the agent', () => {
  const { agentEligible } = require('../src/agent');
  assert.equal(agentEligible({ userText: '0903 898 478' }), false);
  assert.equal(agentEligible({ userText: 'mail mình abc@gmail.com' }), false);
  assert.equal(agentEligible({ userText: 'ngoài ulanzi còn hãng nào làm tripod' }), true);
  assert.equal(agentEligible({ userText: 'dạ loại em mua hôm qua ạ' }), true);
  assert.equal(agentEligible({ userText: 'kiểm tra giúp mình đơn hàng' }), true);
});
