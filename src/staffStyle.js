// Vi du van phong tu tin nhan that cua nhan vien, dua vao prompt de AI noi giong nguoi that.
// Chi dung cac vi du da duoc duyet trong data/staff-style-examples.json (approved: true).
// Bat bang env STAFF_STYLE_EXAMPLES=true.
const fs = require('fs');
const path = require('path');

const EXAMPLES_FILE = process.env.STAFF_STYLE_EXAMPLES_FILE
  || path.join(__dirname, '..', 'data', 'staff-style-examples.json');
const MAX_EXAMPLES = Number(process.env.STAFF_STYLE_MAX_EXAMPLES || 4);

const PERSONAL_PATTERNS = [
  /https?:\/\/|www\.|\.com\b|\.vn\b/i,                       // link
  /[\w.+-]+@[\w-]+\.[\w.]+/,                                 // email
  /(?:\+?84|0)(?:[\s.-]?\d){8,10}\b/,                        // so dien thoai
  /\d{8,}/,                                                  // ma don, STK, MST
  /\b(stk|số tài khoản|so tai khoan|ngân hàng|vietcombank|techcombank|mbbank|acb|vpbank|bidv|tpbank)\b/i,
  /\b(mst|mã số thuế|ma so thue|mã vận đơn|mvd)\b/i,
  /\d+\s*\/\s*\d+[a-z]?\s+[a-zà-ỹ]/i,                         // dia chi kieu 83/20 pham van bach
  /\b(phường|quận|huyện|đường|p\.\s*\d|q\.\s*\d|tp\.?\s*hcm|hà nội|ha noi)\b/i,
  /\d[\d.,]*\s*(k|đ|d|vnd|vnđ|tr|triệu|nghìn|ngàn)\b/i,       // gia tien
  /\d{1,3}(?:\.\d{3}){1,}/                                    // 1.200.000
];

function cleanText(text = '') {
  return String(text || '').replace(/\r/g, '').replace(/[ \t]+/g, ' ').replace(/\n{2,}/g, '\n').trim();
}

function looksPersonal(text = '') {
  return PERSONAL_PATTERNS.some(re => re.test(text));
}

function normalizeForMatch(text = '') {
  return String(text || '')
    .toLowerCase()
    .normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokens(text = '') {
  return new Set(normalizeForMatch(text).split(' ').filter(t => t.length > 1));
}

let cache = { mtimeMs: -1, examples: [] };

function loadExamples(file = EXAMPLES_FILE) {
  try {
    const { mtimeMs } = fs.statSync(file);
    if (mtimeMs === cache.mtimeMs && cache.file === file) return cache.examples;
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    const examples = (Array.isArray(raw) ? raw : [])
      .filter(e => e && e.approved === true && e.customer && e.staff)
      .map(e => ({ ...e, customer: cleanText(e.customer), staff: cleanText(e.staff), _tokens: tokens(e.customer) }));
    cache = { file, mtimeMs, examples };
    return examples;
  } catch {
    cache = { file, mtimeMs: -1, examples: [] };
    return [];
  }
}

function isEnabled() {
  return process.env.STAFF_STYLE_EXAMPLES === 'true';
}

function selectStaffStyleExamples({ userText = '', intent = '', channel = '', limit = MAX_EXAMPLES, examples } = {}) {
  const pool = examples || loadExamples();
  if (!pool.length || limit <= 0) return [];
  const q = tokens(userText);
  const scored = pool.map(e => {
    let overlap = 0;
    for (const t of q) if (e._tokens?.has(t)) overlap += 1;
    const sim = q.size ? overlap / Math.sqrt(q.size * Math.max(1, e._tokens?.size || 1)) : 0;
    const score = (intent && e.intent === intent ? 1 : 0) + sim * 2 + (channel && e.channel === channel ? 0.2 : 0);
    return { e, score };
  });
  scored.sort((a, b) => b.score - a.score || a.e.id - b.e.id);
  const picked = [];
  const usedStaff = new Set();
  for (const { e } of scored) {
    const k = normalizeForMatch(e.staff);
    if (usedStaff.has(k)) continue;
    usedStaff.add(k);
    picked.push(e);
    if (picked.length >= limit) break;
  }
  return picked;
}

function buildStaffStylePromptBlock({ userText = '', intent = '', channel = '', lang = 'vi', examples } = {}) {
  if (!isEnabled() && !examples) return '';
  if (lang && lang !== 'vi') return '';
  const picked = selectStaffStyleExamples({ userText, intent, channel, examples });
  if (!picked.length) return '';
  const lines = picked.map((e, i) => `Ví dụ ${i + 1}\nKhách: ${e.customer}\nNhân viên: ${e.staff}`).join('\n\n');
  return `
Văn phong tham khảo (tin nhắn thật của nhân viên shop với khách khác):
${lines}

Cách dùng văn phong tham khảo:
- Chỉ học cách xưng hô, độ dài, nhịp câu và giọng điệu tự nhiên của nhân viên.
- KHÔNG lấy giá, tồn kho, thời gian giao, chính sách, tên sản phẩm hay bất kỳ thông tin nào từ các ví dụ; thông tin chỉ lấy từ "Dữ liệu tham khảo".
- Viết ngắn như nhân viên thật: thường 1-3 câu, không mở đầu dài dòng, không nhắc lại câu hỏi, không lặp ý. Chỉ xuống dòng/liệt kê khi đưa nhiều sản phẩm.
- Nhân viên trong ví dụ làm được việc (lên đơn, book ship, giữ hàng, báo phí); bạn thì KHÔNG. Không nói "em book ship", "em lên đơn", "em giữ hàng", không xác nhận phí hay thời gian giao; chỉ nói em ghi nhận và chuyển nhân viên xử lý.
- Vẫn giữ lịch sự: xưng "em", gọi "anh/chị", dùng "dạ", "ạ", "nha" tự nhiên; không dùng từ lóng hay viết tắt khó hiểu.
`;
}

module.exports = {
  buildStaffStylePromptBlock,
  selectStaffStyleExamples,
  loadExamples,
  looksPersonal,
  cleanText,
  normalizeForMatch,
  isEnabled
};
