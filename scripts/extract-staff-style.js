#!/usr/bin/env node
// Trich cap (tin khach -> tin nhan vien tra loi that) tu DB de lam vi du van phong cho AI.
// Chi xuat ra file ung vien de duyet; AI chi dung file data/staff-style-examples.json (da duyet).
//
//   node scripts/extract-staff-style.js [--days 90] [--per-intent 12] [--out data/staff-style-candidates.json]
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { Pool } = require('pg');
const { looksPersonal, cleanText, normalizeForMatch } = require('../src/staffStyle');

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const DAYS = Number(arg('days', 90));
const PER_INTENT = Number(arg('per-intent', 12));
const OUT = path.resolve(arg('out', path.join(__dirname, '..', 'data', 'staff-style-candidates.json')));
const TURN_GAP_MS = 10 * 60 * 1000;
const REPLY_WINDOW_MS = 3 * 60 * 60 * 1000;

const BRAND_RE = /\b(king\s*com|kingcom|newlite|new\s*lite)\b/i;
const PLACEHOLDER_ONLY_RE = /^(\[[^\]]+\]\s*)+$/;
const AUTO_TEXT_RE = /(chào mừng bạn đến|cảm ơn bạn đã quan tâm|theo dõi đơn giao hàng|hành trình đơn)/i;

function mergeTurns(messages) {
  const turns = [];
  for (const m of messages) {
    const text = cleanText(m.text);
    if (!text) continue;
    const last = turns[turns.length - 1];
    const at = new Date(m.created_at).getTime();
    if (last && last.sender === m.sender_type && at - last.endAt <= TURN_GAP_MS) {
      last.texts.push(text);
      last.endAt = at;
      if (m.intent) last.intent = m.intent;
    } else {
      turns.push({ sender: m.sender_type, texts: [text], startAt: at, endAt: at, intent: m.intent || '', channel: m.channel });
    }
  }
  return turns;
}

function scorePair(customer, staff) {
  let s = 0;
  const len = staff.length;
  if (len >= 15 && len <= 220) s += 2;
  else if (len <= 320) s += 1;
  if (/^(dạ|da|vâng|ok)/i.test(staff)) s += 1;
  if (/\b(nha|nhé|ạ|nè|á)\b/i.test(staff)) s += 1;
  if (customer.length >= 8 && customer.length <= 200) s += 1;
  if (/\n/.test(staff)) s -= 1;
  return s;
}

async function main() {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const { rows } = await pool.query(`
    select m.conversation_id, m.sender_type, m.text, m.intent, m.channel, m.created_at
    from messages m join conversations c on c.id = m.conversation_id
    where m.created_at > now() - ($1 || ' days')::interval
      and m.deleted_at is null and coalesce(c.is_test, 0) = 0
      and m.channel in ('zalo', 'haravan_website', 'facebook')
    order by m.conversation_id, m.created_at`, [String(DAYS)]);
  await pool.end();

  const byConv = new Map();
  for (const r of rows) {
    if (!byConv.has(r.conversation_id)) byConv.set(r.conversation_id, []);
    byConv.get(r.conversation_id).push(r);
  }

  const pairs = [];
  for (const msgs of byConv.values()) {
    const turns = mergeTurns(msgs);
    for (let i = 1; i < turns.length; i += 1) {
      const t = turns[i];
      const prev = turns[i - 1];
      if (t.sender !== 'staff' || prev.sender !== 'customer') continue;
      if (t.startAt - prev.endAt > REPLY_WINDOW_MS) continue;
      pairs.push({
        intent: prev.intent || 'general',
        channel: t.channel,
        customer: prev.texts.slice(-3).join('\n'),
        staff: t.texts.slice(0, 4).join('\n')
      });
    }
  }

  // Cau lap lai nhieu lan = tin tu dong / mau co san -> bo.
  const freq = new Map();
  for (const p of pairs) {
    const k = normalizeForMatch(p.staff);
    freq.set(k, (freq.get(k) || 0) + 1);
  }

  const kept = [];
  const seen = new Set();
  const dropped = {};
  const drop = reason => { dropped[reason] = (dropped[reason] || 0) + 1; };
  for (const p of pairs) {
    const key = normalizeForMatch(p.staff);
    if (freq.get(key) >= 3) { drop('lap_lai_tu_dong'); continue; }
    if (seen.has(key)) { drop('trung'); continue; }
    if (AUTO_TEXT_RE.test(p.staff)) { drop('tin_tu_dong'); continue; }
    if (p.staff.length < 6 || p.staff.length > 360) { drop('do_dai'); continue; }
    const customerCore = p.customer.replace(/\[[^\]]+\]/g, '').trim();
    if (PLACEHOLDER_ONLY_RE.test(p.customer) || customerCore.length < 4) { drop('khach_chi_gui_anh'); continue; }
    if (looksPersonal(p.staff) || looksPersonal(p.customer)) { drop('thong_tin_ca_nhan'); continue; }
    if (BRAND_RE.test(p.staff)) { drop('nhac_ten_thuong_hieu'); continue; }
    if (/\[hình ảnh\]|\[file\]|\[sticker\]/i.test(p.staff)) { drop('nhan_vien_gui_anh'); continue; }
    seen.add(key);
    kept.push({ ...p, score: scorePair(p.customer, p.staff) });
  }

  const byIntent = new Map();
  for (const p of kept) {
    if (!byIntent.has(p.intent)) byIntent.set(p.intent, []);
    byIntent.get(p.intent).push(p);
  }
  const out = [];
  let n = 0;
  for (const [intent, list] of [...byIntent.entries()].sort((a, b) => b[1].length - a[1].length)) {
    list.sort((a, b) => b.score - a.score || a.staff.length - b.staff.length);
    for (const p of list.slice(0, PER_INTENT)) {
      n += 1;
      out.push({ id: n, intent, channel: p.channel, customer: p.customer, staff: p.staff, approved: false });
    }
  }

  fs.writeFileSync(OUT, JSON.stringify(out, null, 2));
  console.log(JSON.stringify({ pairs: pairs.length, kept: kept.length, written: out.length, dropped, out: OUT }, null, 2));
}

main().catch(err => { console.error(err); process.exit(1); });
