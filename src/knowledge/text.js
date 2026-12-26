// Text handling shared by the catalog knowledge base: tokens that keep their Vietnamese accents
// next to the accent-free form, so "cảm ơn" never matches "cẩm"/"cam", while a customer who types
// without accents is still understood.

function fold(value = '') {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[đĐ]/g, 'd')
    .toLowerCase();
}

function cleanAccent(value = '') {
  return String(value || '').normalize('NFC').toLowerCase();
}

const FOLDED = new Map();
function foldWord(word) {
  let folded = FOLDED.get(word);
  if (folded === undefined) {
    if (FOLDED.size > 60000) FOLDED.clear();
    folded = /^[a-z0-9.]+$/.test(word) ? word : fold(word);
    FOLDED.set(word, folded);
  }
  return folded;
}

// [{ w: 'cam', a: 'cảm', i: 0 }]. A dot or comma between digits stays ("f1.7", "2,5" -> "2.5").
function tokenize(text = '') {
  const source = cleanAccent(text)
    .replace(/(\d)[.,](?=\d)/g, '$1.')
    .replace(/[’‘`´]/g, "'");
  const tokens = [];
  const pattern = /[\p{L}\p{N}]+(?:\.\p{N}[\p{L}\p{N}]*)*/gu;
  let match = pattern.exec(source);
  while (match) {
    tokens.push({ w: foldWord(match[0]), a: match[0], i: tokens.length, at: match.index, end: match.index + match[0].length });
    match = pattern.exec(source);
  }
  return tokens;
}

function words(text = '') {
  return tokenize(text).map(token => token.w);
}

function hasAccents(text = '') {
  return fold(text) !== cleanAccent(text);
}

// True when a customer's token can be the accented word `target` ("đèn"): written the same, or
// typed without accents.
function sameWord(token, target) {
  if (!token) return false;
  if (token.a === target) return true;
  return token.a === token.w && token.w === fold(target);
}

// Codes written with or without separators: "MT-44B", "mt44b", "MT 44B" -> "mt44b".
function compact(value = '') {
  return fold(value).replace(/[^a-z0-9]/g, '');
}

// A Vietnamese syllable without accents ("nhung", "giuong"). Anything else in a message is a
// foreign word, an abbreviation or a typing error.
const SYLLABLE = /^(?:b|ch|c|d|gh|gi|g|h|kh|k|l|m|ngh|ng|nh|n|ph|p|qu|r|s|th|tr|t|v|x)?(?:a|ai|ao|au|ay|e|eo|eu|i|ia|ie|ieu|iu|o|oa|oai|oao|oay|oe|oeo|oi|oo|u|ua|uay|ue|ui|uo|uoi|uou|uu|uy|uya|uye|uyu|y|ye|yeu)(?:c|ch|m|n|ng|nh|p|t)?$/;
function isVietnameseSyllable(word = '') {
  return SYLLABLE.test(word);
}

// Edit distance with neighbouring swaps ("varialbe" / "variable" = 1), stopping past `max`.
function editDistance(a = '', b = '', max = 2) {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let previousPrevious = [];
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let value = Math.min(previous[j] + 1, row[j - 1] + 1, previous[j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        value = Math.min(value, previousPrevious[j - 2] + 1);
      }
      row.push(value);
      best = Math.min(best, value);
    }
    if (best > max) return max + 1;
    previousPrevious = previous;
    previous = row;
  }
  return previous[b.length];
}

// Distinct accented words of a long text, for the description index.
function distinctWords(text = '') {
  const seen = new Set(cleanAccent(text).match(/[\p{L}\p{N}]+/gu) || []);
  return [...seen].map(word => ({ a: word, w: foldWord(word) }));
}

module.exports = {
  cleanAccent,
  compact,
  distinctWords,
  editDistance,
  fold,
  hasAccents,
  isVietnameseSyllable,
  sameWord,
  tokenize,
  words
};
