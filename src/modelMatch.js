// "Micro 2 Plus" is not "Micro 2", "17 Pro" is not "17 Pro Max". The search returns the nearest
// product, and the reply agent presented it as the one asked for. This compares only the words
// that tell versions of a model apart.
const QUALIFIERS = new Set(['pro', 'max', 'plus', 'mini', 'ultra', 'se', 'lite', 'air', 'ii', 'iii', 'iv']);

function modelWords(text = '') {
  return String(text || '')
    .toLowerCase()
    .replace(/đ/g, 'd')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/(\d)\s*(?:prm|promax|pm)\b/g, '$1 pro max')
    .replace(/(\d)(pro|plus|max|mini|ultra|se|air|lite)\b/g, '$1 $2')
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

const PHONES = new Set(['iphone', 'ip', 'samsung', 'galaxy']);

// '' when the names can be the model asked for, else a sentence for the model. `soft` is set
// when the page may well be what the customer means under a longer name ("35mm f1.7" -> "F1.7 Air").
function compareModel(asked = '', names = []) {
  const wanted = modelWords(asked);
  if (!wanted.length) return { text: '' };
  const wantedSet = new Set(wanted);
  const segments = (names || []).flatMap(name => String(name || '').split(/[/|,()]/)).map(modelWords).filter(words => words.length);
  const all = new Set(segments.flat());
  // "grip iphone 16 pro": a product that names no phone fits any of them.
  const phoneAsked = wanted.some(word => PHONES.has(word));
  if (phoneAsked && ![...PHONES].some(word => all.has(word))) return { text: '' };
  // Asked for iPhone 16, the page only names iPhone 18.
  const phoneNumber = wanted.find((word, index) => /^\d{1,2}$/.test(word) && PHONES.has(wanted[index - 1]));
  if (phoneNumber && !all.has(phoneNumber)) {
    return { text: `Tên sản phẩm không ghi iPhone/điện thoại đời ${phoneNumber}. Chỉ nói dùng được cho máy của khách nếu mô tả (get_product) ghi rõ; không thấy thì nói chưa xác nhận được và gọi handoff_to_staff.` };
  }

  // "tripod mini", "pin max" describe a product; they name a version only next to a model number.
  const hasNumber = wanted.some(word => /\d/.test(word));
  const missing = wanted.filter(word => QUALIFIERS.has(word) && (hasNumber || word === 'pro') && !all.has(word));
  if (missing.length) return { text: `Khách hỏi bản "${missing.join(' ')}", sản phẩm này không phải bản đó. Không được nói đây là mẫu khách hỏi.` };

  // "17 pro" asked, every "17 pro" in the name goes on with "max".
  for (const word of wantedSet) {
    // Single letters too: "EF-L" is not "EF-L Pro".
    if (!/\d/.test(word) && word.length > 1 && !QUALIFIERS.has(word)) continue;
    const next = segments.flatMap(words => words
      .map((item, index) => (item === word ? (words[index + 1] || '') : null))
      .filter(item => item !== null));
    if (next.length && next.every(item => QUALIFIERS.has(item) && !wantedSet.has(item))) {
      if (phoneAsked || QUALIFIERS.has(word)) {
        return { text: `Đây là bản "${word} ${next[0]}", khách hỏi "${word}" (không có "${next[0]}"). Phải nói rõ là bản khác, không được nói đây là mẫu khách hỏi.` };
      }
      return { soft: true, text: `Tên đầy đủ là bản "${next[0]}", khách không nhắc chữ này. Nêu rõ "${next[0]}" trong câu trả lời để khách xác nhận đúng bản.` };
    }
  }
  return { text: '' };
}

// Fields to add to a search result.
function modelNote(asked = '', names = []) {
  const { text, soft } = compareModel(asked, names);
  if (!text) return {};
  return soft ? { version_note: text } : { not_the_model_asked: text };
}

module.exports = { modelNote, modelWords };
