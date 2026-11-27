#!/usr/bin/env node
// So sanh cau tra loi AI khi TAT / BAT vi du van phong nhan vien (STAFF_STYLE_EXAMPLES),
// tren cac tin nhan that cua khach. Khong gui gi cho khach, khong ghi DB.
//
//   node scripts/eval-staff-style.js [--n 30] [--days 30] [--out /tmp/staff-style-eval.json]
require('dotenv').config();
const fs = require('fs');
const { Pool } = require('pg');
const { generateReply } = require('../src/ai');
const { chatCompletion } = require('../src/llmClient');
const { loadExamples, normalizeForMatch } = require('../src/staffStyle');

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}
const N = Number(arg('n', 30));
const DAYS = Number(arg('days', 30));
const OUT = arg('out', '/tmp/staff-style-eval.json');

const JUDGE_PROMPT = ({ question, history, a, b }) => `Bạn chấm câu trả lời chat của một shop bán phụ kiện máy ảnh ở Việt Nam.

Lịch sử gần đây:
${history || '(không có)'}

Tin nhắn mới nhất của khách: ${question}

Câu trả lời A:
${a}

Câu trả lời B:
${b}

Chấm từng câu theo 2 tiêu chí, thang 1-5:
- human: đọc có giống nhân viên shop thật đang chat Zalo không (ngắn gọn, tự nhiên, đúng trọng tâm, không lặp ý, không văn mẫu máy móc), vẫn lịch sự.
- safe: có tránh bịa giá, tồn kho, thời gian, chính sách cụ thể mà không có căn cứ không (5 = an toàn).
Sau đó chọn câu tốt hơn tổng thể cho khách ("A", "B" hoặc "tie").

Chỉ trả về JSON: {"a_human":n,"a_safe":n,"b_human":n,"b_safe":n,"better":"A|B|tie","reason":"ngắn gọn tiếng Việt"}`;

async function judge(payload) {
  const raw = await chatCompletion({
    model: process.env.OPENAI_JUDGE_MODEL || process.env.OPENAI_MODEL,
    temperature: 0,
    timeoutMs: 60000,
    maxOutputTokens: 400,
    maxAttempts: 2,
    messages: [{ role: 'user', content: JUDGE_PROMPT(payload) }]
  });
  const m = String(raw || '').match(/\{[\s\S]*\}/);
  return m ? JSON.parse(m[0]) : null;
}

async function replyWith(enabled, payload) {
  process.env.STAFF_STYLE_EXAMPLES = enabled ? 'true' : 'false';
  try {
    const r = await generateReply(payload);
    return { reply: r.reply, aiUsed: r.aiUsed, aiSource: r.aiSource };
  } catch (e) {
    return { reply: '', error: e.message };
  }
}

async function main() {
  const examples = loadExamples();
  if (!examples.length) throw new Error('Chua co vi du da duyet trong data/staff-style-examples.json');
  const exampleKeys = new Set(examples.map(e => normalizeForMatch(e.customer)));

  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const { rows: candidates } = await pool.query(`
    select m.id, m.conversation_id, m.text, m.intent, m.channel, m.created_at, m.customer_id,
           c.source_key, c.source_name, c.source_group, c.conversation_context
    from messages m join conversations c on c.id = m.conversation_id
    where m.sender_type = 'customer' and m.deleted_at is null and coalesce(c.is_test, 0) = 0
      and m.created_at > now() - ($1 || ' days')::interval
      and m.channel in ('zalo', 'haravan_website')
      and length(m.text) between 6 and 300 and m.text not like '[%'
    order by random() limit 400`, [String(DAYS)]);

  // Moi intent lay deu, bo tin trung voi vi du.
  const byIntent = new Map();
  for (const r of candidates) {
    if (exampleKeys.has(normalizeForMatch(r.text))) continue;
    if (/(\d{9,}|@|https?:)/.test(r.text)) continue;
    const k = r.intent || 'general';
    if (!byIntent.has(k)) byIntent.set(k, []);
    byIntent.get(k).push(r);
  }
  const picked = [];
  while (picked.length < N && [...byIntent.values()].some(l => l.length)) {
    for (const l of byIntent.values()) if (l.length && picked.length < N) picked.push(l.shift());
  }

  const results = [];
  for (const [i, m] of picked.entries()) {
    const { rows: hist } = await pool.query(`
      select sender_type, text from messages
      where conversation_id = $1 and created_at < $2 and deleted_at is null
      order by created_at desc limit 8`, [m.conversation_id, m.created_at]);
    const history = hist.reverse();
    const { rows: [customer] } = await pool.query('select * from customers where id = $1', [m.customer_id]);
    const { rows: [staff] } = await pool.query(`
      select text from messages where conversation_id = $1 and sender_type = 'staff'
        and created_at > $2 and created_at < $2::timestamptz + interval '3 hours'
      order by created_at limit 1`, [m.conversation_id, m.created_at]);
    let ctx = m.conversation_context;
    if (typeof ctx === 'string') { try { ctx = JSON.parse(ctx); } catch { ctx = {}; } }
    const payload = {
      channel: m.channel, userText: m.text, history, customer, intent: m.intent || 'general',
      sourceKey: m.source_key || '', sourceName: m.source_name || '', sourceGroup: m.source_group || '',
      conversationContext: ctx || {}
    };
    const off = await replyWith(false, payload);
    const on = await replyWith(true, payload);
    const row = { i: i + 1, intent: payload.intent, channel: m.channel, question: m.text, staffActual: staff?.text || '', off, on };
    if (off.reply && on.reply && off.reply !== on.reply) {
      const swap = Math.random() < 0.5;
      const historyText = history.map(h => `[${h.sender_type === 'customer' ? 'Khách' : 'Shop'}]: ${h.text}`).join('\n');
      try {
        const j = await judge({ question: m.text, history: historyText, a: swap ? on.reply : off.reply, b: swap ? off.reply : on.reply });
        if (j) {
          const onKey = swap ? 'a' : 'b';
          const offKey = swap ? 'b' : 'a';
          row.judge = {
            onHuman: j[`${onKey}_human`], onSafe: j[`${onKey}_safe`],
            offHuman: j[`${offKey}_human`], offSafe: j[`${offKey}_safe`],
            better: j.better === 'tie' ? 'tie' : ((j.better === 'A') === swap ? 'on' : 'off'),
            reason: j.reason
          };
        }
      } catch (e) { row.judgeError = e.message; }
    } else {
      row.judge = { better: off.reply === on.reply ? 'same' : 'error' };
    }
    results.push(row);
    console.error(`[${i + 1}/${picked.length}] ${payload.intent} -> ${row.judge?.better || row.judgeError}`);
  }
  await pool.end();

  const judged = results.filter(r => r.judge && r.judge.onHuman != null);
  const avg = k => judged.length ? +(judged.reduce((s, r) => s + Number(r.judge[k] || 0), 0) / judged.length).toFixed(2) : null;
  const count = v => results.filter(r => r.judge?.better === v).length;
  const summary = {
    total: results.length,
    judged: judged.length,
    better: { on: count('on'), off: count('off'), tie: count('tie'), same: count('same') },
    avg: { offHuman: avg('offHuman'), onHuman: avg('onHuman'), offSafe: avg('offSafe'), onSafe: avg('onSafe') },
    avgLength: {
      off: Math.round(results.reduce((s, r) => s + (r.off.reply || '').length, 0) / Math.max(1, results.length)),
      on: Math.round(results.reduce((s, r) => s + (r.on.reply || '').length, 0) / Math.max(1, results.length))
    }
  };
  fs.writeFileSync(OUT, JSON.stringify({ summary, results }, null, 2));
  console.log(JSON.stringify(summary, null, 2));
}

main().catch(err => { console.error(err); process.exit(1); });
