const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const {
  buildStaffStylePromptBlock,
  selectStaffStyleExamples,
  loadExamples,
  looksPersonal
} = require('../src/staffStyle');

const EXAMPLES = [
  { id: 1, intent: 'greeting', customer: 'alo em', staff: 'dạ em nghe ạ', approved: true },
  { id: 2, intent: 'buy', customer: 'anh mua 1 cái nghe', staff: 'Dạ anh cho em xin thông tin lên đơn nha ạ', approved: true },
  { id: 3, intent: 'product_search', customer: 'Tư vấn sản phẩm', staff: 'Dạ chị chia sẻ nhu cầu để em hỗ trợ nha', approved: true },
  { id: 4, intent: 'buy', customer: 'cho mình mua', staff: 'không dùng', approved: false }
];

function withEnv(vars, fn) {
  const old = {};
  for (const k of Object.keys(vars)) { old[k] = process.env[k]; process.env[k] = vars[k]; }
  try { return fn(); } finally {
    for (const k of Object.keys(vars)) { if (old[k] === undefined) delete process.env[k]; else process.env[k] = old[k]; }
  }
}

test('looksPersonal catches phone, email, link, address and prices', () => {
  assert.ok(looksPersonal('số em 0903 898 478 nha'));
  assert.ok(looksPersonal('mail abc@gmail.com'));
  assert.ok(looksPersonal('https://express.grab.com/x'));
  assert.ok(looksPersonal('83/20 phạm văn bạch tân bình'));
  assert.ok(looksPersonal('em để giá 524K cho anh'));
  assert.ok(looksPersonal('giá 1.200.000 ạ'));
  assert.ok(!looksPersonal('dạ anh cho em xin thông tin lên đơn nha'));
});

test('loadExamples keeps only approved examples', () => {
  const file = path.join(os.tmpdir(), `staff-style-${process.pid}.json`);
  fs.writeFileSync(file, JSON.stringify(EXAMPLES));
  try {
    const loaded = loadExamples(file);
    assert.deepStrictEqual(loaded.map(e => e.id), [1, 2, 3]);
  } finally {
    fs.unlinkSync(file);
  }
});

test('selection prefers same intent and similar wording', () => {
  const pool = loadExamplesFrom(EXAMPLES);
  const picked = selectStaffStyleExamples({ userText: 'cho anh mua 1 cái', intent: 'buy', examples: pool, limit: 2 });
  assert.strictEqual(picked[0].id, 2);
  assert.strictEqual(picked.length, 2);
});

test('prompt block is empty when disabled or not Vietnamese', () => {
  withEnv({ STAFF_STYLE_EXAMPLES: 'false', STAFF_STYLE_EXAMPLES_FILE: '/nonexistent.json' }, () => {
    assert.strictEqual(buildStaffStylePromptBlock({ userText: 'alo', intent: 'greeting' }), '');
  });
  const pool = loadExamplesFrom(EXAMPLES);
  assert.strictEqual(buildStaffStylePromptBlock({ userText: 'hello', lang: 'en', examples: pool }), '');
});

test('prompt block warns not to copy facts from examples', () => {
  const pool = loadExamplesFrom(EXAMPLES);
  const block = buildStaffStylePromptBlock({ userText: 'alo em', intent: 'greeting', examples: pool });
  assert.match(block, /Nhân viên: dạ em nghe ạ/);
  assert.match(block, /KHÔNG lấy giá, tồn kho/);
  assert.doesNotMatch(block, /Nhân viên: không dùng/);
});

function loadExamplesFrom(list) {
  const file = path.join(os.tmpdir(), `staff-style-sel-${process.pid}-${Math.random()}.json`);
  fs.writeFileSync(file, JSON.stringify(list));
  try { return loadExamples(file); } finally { fs.unlinkSync(file); }
}
