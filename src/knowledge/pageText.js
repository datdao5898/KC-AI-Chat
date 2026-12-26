// Turns a product page into short passages that can be looked up one by one:
//   { kind, title, text }   kind: spec | box | faq | fit | text
// A two-column table row becomes "Trọng lượng: 5 g", a comparison table row "Pin: Bản A = 6 giờ | Bản B = 8 giờ",
// so a number is never separated from what it measures.
const { fold } = require('./text');

const ENTITIES = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", ndash: '–', mdash: '—', hellip: '…', deg: '°', times: '×', bull: '•', rsquo: '’', lsquo: '‘', ldquo: '“', rdquo: '”', plusmn: '±', le: '≤', ge: '≥', frac12: '1/2', frac14: '1/4', trade: '™', reg: '®', copy: '©', Omega: 'Ω', micro: 'µ', ocirc: 'ô', acirc: 'â', ecirc: 'ê', agrave: 'à', aacute: 'á', eacute: 'é', egrave: 'è', iacute: 'í', igrave: 'ì', oacute: 'ó', ograve: 'ò', uacute: 'ú', ugrave: 'ù', yacute: 'ý', atilde: 'ã', otilde: 'õ', acute: '´' };

function decode(text = '') {
  return String(text)
    .replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCodePoint(parseInt(code, 16) || 32))
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code) || 32))
    .replace(/&([a-z][a-z0-9]*);/gi, (match, name) => ENTITIES[name] ?? ENTITIES[name.toLowerCase()] ?? match);
}

function clean(text = '') {
  return decode(text).normalize('NFC').replace(/[\u200b-\u200d\ufeff]/g, '').replace(/\s+/g, ' ').trim();
}

function cellText(html = '') {
  return clean(html.replace(/<br[^>]*>|<\/p>|<\/li>|<\/div>/gi, ' ; ').replace(/<[^>]+>/g, ' '))
    .replace(/(?:\s*;\s*)+/g, '; ').replace(/^[;\s]+|[;\s]+$/g, '').replace(/:;/g, ':');
}

const LABEL_HEAD = /^(?:thong so(?: ky thuat)?|thong tin|hang muc.*|muc|dac diem|dac tinh|thuoc tinh|tinh nang|chi tieu|tieu chi|noi dung|ten|loai|specifications?|specs?|items?|features?|model|san pham|parameters?|category|stt|cau hinh|thanh phan)$/;
const VALUE_HEAD = /^(?:chi tiet.*|gia tri|thong so.*|noi dung|mo ta|thong tin.*|details?|descriptions?|values?|specifications?|so lieu|du lieu)$/;

function tableRows(html = '') {
  const carried = [];
  const rows = [];
  for (const [, body] of html.matchAll(/<tr\b[^>]*>([\s\S]*?)(?=<\/tr>|<tr\b|$)/gi)) {
    const cells = [];
    let column = 0;
    const fill = () => {
      while (carried[column]?.left > 0) { cells[column] = carried[column].text; carried[column].left--; column++; }
    };
    for (const [, attributes, inner] of body.matchAll(/<t[dh]\b([^>]*)>([\s\S]*?)(?=<\/t[dh]>|<t[dh]\b|$)/gi)) {
      fill();
      const text = cellText(inner);
      const across = Math.min(12, Number((/colspan\s*=\s*["']?(\d+)/i.exec(attributes) || [])[1]) || 1);
      const down = Number((/rowspan\s*=\s*["']?(\d+)/i.exec(attributes) || [])[1]) || 1;
      for (let n = 0; n < across; n++) {
        cells[column] = n ? '' : text;
        carried[column] = { text: n ? '' : text, left: down - 1 };
        column++;
      }
    }
    fill();
    if (cells.some(Boolean)) rows.push(Array.from(cells, cell => cell || ''));
  }
  return rows;
}

const sameText = (a, b) => fold(a).replace(/[^a-z0-9]/g, '') === fold(b).replace(/[^a-z0-9]/g, '');

// Lines { type: 'row' | 'p' | 'h', text } of one table.
function tableLines(html = '') {
  const rows = tableRows(html);
  if (!rows.length) return [];
  const width = Math.max(...rows.map(row => row.length));
  const plain = rows.map(row => row.map(cell => fold(cell).replace(/[^a-z0-9 ]/g, '').trim()));
  const out = [];
  if (width === 1) {
    rows.forEach(row => out.push({ type: /^[^:]{2,60}:\s*\S/.test(row[0]) ? 'row' : 'p', text: row[0] }));
    return out;
  }
  const isHead = LABEL_HEAD.test(plain[0][0]) && (width > 2 || VALUE_HEAD.test(plain[0][1] || '') || LABEL_HEAD.test(plain[0][1] || ''));
  if (width === 2) {
    rows.slice(isHead ? 1 : 0).forEach(([label, value = '']) => {
      if (label && value) out.push({ type: 'row', text: `${label.replace(/\s*:$/, '')}: ${value}` });
      else if (label || value) out.push({ type: label && label.length <= 80 ? 'h' : 'p', text: label || value });
    });
    return out;
  }
  const head = rows[0];
  // "Hạng mục | Thông số | Chi tiết": a group, a label and a value - not three products side by side.
  const blankFirst = rows.slice(1).filter(row => !row[0]).length;
  const grouped = width === 3 && (VALUE_HEAD.test(plain[0][2] || '') || blankFirst >= (rows.length - 1) / 2);
  if (grouped) {
    let group = '';
    rows.slice(isHead || VALUE_HEAD.test(plain[0][2] || '') ? 1 : 0).forEach(([first, label = '', value = '']) => {
      if (first) group = /^\d+$/.test(first) ? '' : first;
      if (label && value) out.push({ type: 'row', text: `${group && !sameText(group, label) ? `${group} – ` : ''}${label.replace(/\s*:$/, '')}: ${value}` });
      else if (label || value) out.push({ type: 'row', text: `${group}: ${label || value}` });
    });
    return out;
  }
  const names = head.slice(1);
  const compares = names.filter(Boolean).length >= 2;
  rows.slice(compares ? 1 : 0).forEach(row => {
    const label = row[0].replace(/\s*:$/, '');
    const values = row.slice(1);
    const given = values.filter(Boolean);
    if (!given.length) { if (label) out.push({ type: label.length <= 80 ? 'h' : 'p', text: label }); return; }
    if (given.length === 1 || given.every(value => sameText(value, given[0]))) out.push({ type: 'row', text: label ? `${label}: ${given[0]}` : given[0] });
    else if (compares) out.push({ type: 'row', text: `${label}: ${values.map((value, n) => (value ? `${names[n] || `cột ${n + 2}`} = ${value}` : '')).filter(Boolean).join(' | ')}` });
    else out.push({ type: 'row', text: `${label}: ${given.join(' | ')}` });
  });
  return out;
}

// The page as lines: headings, list items, table rows, paragraphs.
function pageLines(html = '') {
  const source = String(html || '')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|iframe|svg|noscript)\b[\s\S]*?<\/\1>/gi, ' ');
  const lines = [];
  let text = '';
  let bold = '';
  let inBold = 0;
  let inItem = 0;
  let heading = false;
  const flush = (type = '') => {
    const value = clean(text);
    const strong = clean(bold);
    if (value && /[\p{L}\p{N}]/u.test(value)) {
      // A paragraph that is one short bold phrase is a heading in all but name.
      const isBoldHead = !inItem && value.length <= 90 && strong.length >= value.length - 2 && !/[.;,]$/.test(value) && !/^[^:]{2,40}:\s+\S/.test(value);
      lines.push({ type: type || (heading ? 'h' : inItem ? 'li' : isBoldHead ? 'h' : 'p'), text: value.replace(/^[-–•*✔✅➤►▶]+\s*/u, '') });
    }
    text = '';
    bold = '';
  };
  let last = 0;
  const TAG = /<table\b[\s\S]*?(?:<\/table>|$)|<(\/?)([a-z][a-z0-9]*)\b[^>]*>/gi;
  for (const match of source.matchAll(TAG)) {
    const between = source.slice(last, match.index);
    text += between;
    if (inBold) bold += between;
    last = match.index + match[0].length;
    if (!match[2]) { flush(); lines.push(...tableLines(match[0])); continue; }
    const closing = match[1] === '/';
    const name = match[2].toLowerCase();
    if (/^h[1-6]$/.test(name)) { flush(closing ? 'h' : ''); heading = !closing; }
    else if (name === 'li') { flush(); inItem = Math.max(0, inItem + (closing ? -1 : 1)); }
    else if (/^(?:p|div|ul|ol|section|article|br|hr|blockquote|figcaption|figure|tr|td|dt|dd)$/.test(name)) flush();
    else if (name === 'strong' || name === 'b') inBold = Math.max(0, inBold + (closing ? -1 : 1));
    else { text += ' '; if (inBold) bold += ' '; }
  }
  text += source.slice(last);
  flush();
  return lines;
}

const HEAD_KIND = [
  ['faq', /\b(?:cau hoi|faq|hoi dap|giai dap)\b/],
  ['box', /\b(?:bo san pham|tron bo|trong hop|dong goi|packing|package|in the box|phu kien (?:di )?kem|bao gom|san pham gom|bo (?:kit )?gom|mo hop|box contents?|what s included|includes?)\b/],
  ['spec', /\b(?:thong so|specifications?|tech specs?|specs|ky thuat|cau hinh|bang so sanh|so sanh)\b/],
  ['fit', /\b(?:tuong thich|thiet bi ho tro|compatib\w*|ho tro (?:cac )?(?:thiet bi|dong may|may anh))\b/]
];
const LINE_KIND = [
  ['box', /^(?:trong hop|bo san pham|tron bo|phu kien (?:di )?kem|bao gom|hop gom|package|in the box|san pham gom)\b/],
  ['fit', /\b(?:tuong thich|compatible)\b/]
];

function kindOfHead(title = '') {
  const plain = fold(title).replace(/[^a-z0-9]+/g, ' ').trim();
  return (HEAD_KIND.find(([, pattern]) => pattern.test(plain)) || ['text'])[0];
}

const LONG = 420;

function splitLong(text = '') {
  if (text.length <= LONG) return [text];
  const parts = [];
  let part = '';
  for (const sentence of text.split(/(?<=[.!?;])\s+/)) {
    if (part && part.length + sentence.length > LONG) { parts.push(part); part = ''; }
    part += (part ? ' ' : '') + sentence;
  }
  if (part) parts.push(part);
  return parts.map(value => value.slice(0, LONG * 2));
}

function passagesOf(lines = []) {
  const passages = [];
  let title = '';
  let kind = 'text';
  let faqDepth = false;
  const add = (type, text) => {
    const plain = fold(text).replace(/[^a-z0-9]+/g, ' ').trim();
    if (plain.length < 2) return;
    const own = LINE_KIND.find(([, pattern]) => pattern.test(plain))?.[0];
    const isRow = type === 'row' || (kind === 'spec' && /^[^:]{2,60}:\s*\S/.test(text) && text.length <= 220);
    const as = kind === 'box' || kind === 'faq' ? kind : own || (isRow ? 'spec' : kind === 'spec' && type === 'p' && text.length > 220 ? 'text' : kind);
    for (const part of splitLong(text)) passages.push({ kind: as, title, text: part });
  };
  for (let i = 0; i < lines.length; i++) {
    const { type, text } = lines[i];
    const isQuestion = /\?\s*$/.test(text) && text.length <= 220;
    if (type === 'h' || (faqDepth && isQuestion)) {
      if (isQuestion) {
        // A question and what is said until the next heading or question.
        const answer = [];
        while (lines[i + 1] && lines[i + 1].type !== 'h' && lines[i + 1].type !== 'row' && !(/\?\s*$/.test(lines[i + 1].text) && lines[i + 1].text.length <= 220) && answer.join(' ').length < LONG * 1.5) answer.push(lines[++i].text);
        if (answer.length) { passages.push({ kind: 'faq', title: text.replace(/^(?:q|hỏi|câu hỏi)?\s*\d*\s*[:.)]\s*/i, ''), text: answer.join(' ').slice(0, LONG * 2) }); title = ''; if (!faqDepth) kind = 'text'; continue; }
      }
      title = text.replace(/\s*:$/, '').slice(0, 120);
      kind = kindOfHead(title);
      faqDepth = kind === 'faq' ? true : type === 'h' && kind !== 'text' ? false : faqDepth && kind === 'text';
      if (faqDepth && kind === 'text') kind = 'faq';
      continue;
    }
    // "Trong hộp: 2 mic, 1 bộ thu": the label says what the line is.
    add(type, text);
  }
  // One thing said twice (feature list and detail) is kept once.
  const seen = new Set();
  return passages.filter(item => {
    const key = fold(`${item.kind === 'faq' ? item.title : ''}${item.text}`).replace(/[^a-z0-9]/g, '');
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function passagesFromHtml(html = '') {
  return passagesOf(pageLines(html));
}

// The same from the plain text the catalog keeps, for products whose page was not stored.
function passagesFromText(text = '') {
  const lines = String(text || '').split(/\r?\n/).map(line => clean(line)).filter(Boolean);
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const item = /^[-–•*]\s*/.test(line);
    const value = line.replace(/^[-–•*]+\s*/, '');
    const words = value.split(' ').length;
    const isHead = !item && words <= 12 && value.length <= 90 && !/[.;,]$/.test(value) && !/^[^:]{2,40}:\s+\S/.test(value)
      && (kindOfHead(value) !== 'text' || /\?$/.test(value));
    out.push({ type: isHead ? 'h' : item ? 'li' : 'p', text: value });
  }
  return passagesOf(out);
}

module.exports = { clean, decode, kindOfHead, pageLines, passagesFromHtml, passagesFromText, passagesOf, tableLines };
