const test = require('node:test');
const assert = require('node:assert/strict');
const { rewriteSearchQuery, cleanRewrite, buildRewritePrompt } = require('../src/searchRewrite');

test('the rewrite is one line of search words, or nothing', () => {
  assert.equal(cleanRewrite('Telesin lens 2x cho iPhone 18 Pro Max'), 'Telesin lens 2x cho iPhone 18 Pro Max');
  assert.equal(cleanRewrite('"Telesin lens 2x"\nvì khách hỏi...'), 'Telesin lens 2x');
  assert.equal(cleanRewrite('Từ khóa: Ulanzi tripod'), 'Ulanzi tripod');
  assert.equal(cleanRewrite('NONE'), '');
  assert.equal(cleanRewrite(''), '');
  assert.equal(cleanRewrite('x'.repeat(200)), '');
});

test('the rewrite asks for the customer\'s product and fails quietly', async () => {
  let prompt = '';
  const query = await rewriteSearchQuery({
    userText: 'telesin 18prm len 2x ạ',
    history: [{ sender_type: 'customer', text: 'xin chào' }],
    askModel: async p => { prompt = p; return 'Telesin lens 2x cho iPhone 18 Pro Max'; }
  });
  assert.equal(query, 'Telesin lens 2x cho iPhone 18 Pro Max');
  assert.match(prompt, /telesin 18prm len 2x/);
  assert.match(prompt, /Khách: xin chào/);
  assert.equal(await rewriteSearchQuery({ userText: 'x', askModel: async () => { throw new Error('down'); } }), '');
  const old = process.env.SEARCH_REWRITE_MODE;
  process.env.SEARCH_REWRITE_MODE = 'off';
  try {
    assert.equal(await rewriteSearchQuery({ userText: 'x', askModel: async () => 'Ulanzi' }), '');
  } finally {
    if (old === undefined) delete process.env.SEARCH_REWRITE_MODE; else process.env.SEARCH_REWRITE_MODE = old;
  }
  assert.match(buildRewritePrompt('a'), /NONE/);
});
