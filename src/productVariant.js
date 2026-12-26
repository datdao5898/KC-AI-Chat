// A product link with ?variant=<id> names one variant (e.g. "Two set S6-FLM-26", 119.000đ),
// while the catalog row carries the primary variant's SKU, price and stock. Without this the
// reply and the reply judge quoted the primary variant's price for the variant the customer chose.
// Variant ids come from the catalog's variant_data column (catalogSync), so a catalog without
// it changes nothing.

function slugFromUrl(value) {
  try {
    const url = new URL(String(value || '').trim());
    const parts = url.pathname.toLowerCase().replace(/\/+$/, '').split('/').filter(Boolean);
    const index = parts.findIndex(part => /^products?$/.test(part));
    return index >= 0 ? (parts[index + 1] || '') : '';
  } catch {
    return '';
  }
}

// [{ slug, id }] for every product link in the text that names a variant.
function linkedVariants(text = '') {
  const urls = String(text || '').match(/https?:\/\/[^\s<>"')\]]+/gi) || [];
  const links = [];
  for (const raw of urls) {
    try {
      const url = new URL(raw.replace(/[.,;:!?]+$/, ''));
      const id = String(url.searchParams.get('variant') || '').trim();
      const slug = slugFromUrl(url.href);
      if (slug && /^\d+$/.test(id)) links.push({ slug, id });
    } catch {
      // not a URL
    }
  }
  return links;
}

function variantData(product = {}) {
  const raw = product.variant_data;
  if (Array.isArray(raw)) return raw;
  try {
    const parsed = JSON.parse(String(raw || ''));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function variantPriceText(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? String(Math.round(number)) : '';
}

function variantDescription(variant = {}) {
  const price = variantPriceText(variant.price);
  return [
    variant.title,
    variant.sku ? `SKU ${variant.sku}` : '',
    price ? `giá ${Number(price).toLocaleString('vi-VN')}đ` : '',
    variant.available === false ? 'hết hàng' : 'còn hàng'
  ].filter(Boolean).join(' | ');
}

// The variant the text links to for this product, or null.
function linkedVariantFor(product = {}, text = '') {
  const slug = slugFromUrl(product.url || product.link || product.product_url || '');
  if (!slug) return null;
  const link = linkedVariants(text).find(candidate => candidate.slug === slug);
  if (!link) return null;
  const variants = variantData(product);
  if (variants.length < 2) return null; // a single variant is the product itself
  return variants.find(variant => String(variant.id) === link.id) || null;
}

// The product as the linked variant: its name, SKU, price and stock. Unchanged when the
// text links no variant of it.
function applyLinkedVariant(product = {}, text = '') {
  const variant = linkedVariantFor(product, text);
  return variant ? productAsVariant(product, variant) : product;
}

function productAsVariant(product = {}, variant = {}) {
  const baseName = product.name || product.title || '';
  const title = String(variant.title || '').trim();
  const name = title && !baseName.toLowerCase().includes(title.toLowerCase())
    ? `${baseName} - ${title}`
    : baseName;
  const price = variantPriceText(variant.price) || product.price || '';
  const copy = {
    ...product,
    name,
    title: name,
    // Without a variant SKU the primary SKU would report the primary variant's stock.
    sku: variant.sku || '',
    price,
    gia: price,
    compare_at_price: variantPriceText(variant.compare_at_price),
    availability: variant.available === false ? 'out_of_stock' : 'in_stock',
    inventory_quantity: '',
    stock: '',
    stock_total: '',
    stock_hcm: '',
    stock_hn: '',
    variants: variantDescription(variant),
    selected_variant: title,
    // The other variants stay quotable ("if you only need one set, One set is 99.000đ").
    all_variants: product.variants || '',
    base_product_name: baseName,
    base_product_sku: product.sku || ''
  };
  if (copy._price !== undefined) copy._price = Number(price) || 0;
  return copy;
}

function applyLinkedVariants(products = [], text = '') {
  if (!linkedVariants(text).length) return products;
  return (products || []).map(product => applyLinkedVariant(product, text));
}

// One line for the reply prompt naming the variant the customer chose.
function linkedVariantNote(products = []) {
  const chosen = (products || []).filter(product => product?.selected_variant);
  if (!chosen.length) return '';
  return chosen.map(product => (
    `Khach gui link dung bien the "${product.selected_variant}" cua ${product.base_product_name || product.name}: ${product.variants}. `
    + 'Bao gia, SKU va tinh trang hang theo dung bien the nay, khong dung gia bien the khac.'
  )).join('\n');
}

// One page often sells several models (OBSBOT Meet 2 in three colours plus Meet Flip; Smooth Q5
// and its Ultra Combo). The catalog row carries the first variant in stock, so a sold-out Meet 2
// was quoted with Meet Flip's price and stock. The variants are narrowed to the model the
// customer names, else to the model the page is named after, then to a colour if one is named.
const COLOURS = [
  [/(?<!\p{L})(đen|black)(?!\p{L})|màu den(?!\p{L})/giu, 'black'],
  [/(?<!\p{L})(trắng|white)(?!\p{L})|màu trang(?!\p{L})/giu, 'white'],
  [/(?<!\p{L})(xám|grey|gray)(?!\p{L})|màu xam(?!\p{L})/giu, 'grey'],
  [/(?<!\p{L})(hồng|pink)(?!\p{L})|màu hong(?!\p{L})/giu, 'pink'],
  [/(?<!\p{L})(xanh lá|green)(?!\p{L})/giu, 'green'],
  [/(?<!\p{L})(xanh dương|xanh biển|blue)(?!\p{L})/giu, 'blue'],
  [/(?<!\p{L})(đỏ|red)(?!\p{L})/giu, 'red'],
  [/(?<!\p{L})(bạc|silver)(?!\p{L})/giu, 'silver']
];
const COLOUR_WORDS = new Set(COLOURS.map(([, word]) => word));
const VARIANT_STOP_WORDS = new Set('cho for va and with the ban bo mau loai kem cai con hang khong cua minh shop gia nhieu bao nay do nao la co may chiec'.split(' '));
const QUANTITY = /(^|[^\p{L}\p{N}.])\d{1,3}\s*(cái|cai|chiếc|chiec|con|bộ|bo|sp|pcs|cặp|cap|cây|cay|c)(?![\p{L}\p{N}])/giu;

// Words of a title or message. A number or single letter only means something with the word
// before it ("Meet 2", "Action 6/5/4", "ngàm E"), so it is joined to that word.
function variantWords(text = '', { customer = false } = {}) {
  let value = String(text || '').normalize('NFC').replace(/https?:\/\/\S+/gi, ' ');
  if (customer) value = value.replace(QUANTITY, '$1 ');
  for (const [pattern, word] of COLOURS) value = value.replace(pattern, ` ${word} `);
  const parts = value.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd')
    .replace(/pro max/g, 'promax')
    .replace(/(\d)[.,](\d)/g, '$1_$2')
    .split(/[^a-z0-9_]+/).filter(Boolean);
  const words = new Set();
  let previous = '';
  for (const part of parts) {
    if (/^(\d[\d_]*|[a-z])$/.test(part)) {
      if (previous) words.add(previous + part);
    } else {
      if (!VARIANT_STOP_WORDS.has(part)) words.add(part);
      if (/[a-z]/.test(part)) previous = part;
    }
  }
  return words;
}

const isBundle = variant => /\+|\bcombo\b/i.test(String(variant.title || ''));

// Words for the kind of product say nothing about which variant is meant.
const GENERIC_WORDS = new Set('lens camera light led den mic micro microphone filter webcam gimbal tripod'.split(' '));
// Extras sold on the product's page; only meant when the customer says so.
const ADDON_WORDS = ['cap', 'case', 'box', 'cable', 'adapter', 'battery', 'powerpack', 'softbox', 'pin', 'sac', 'remote', 'holder', 'bag', 'stand', 'lightstand', 'diffusion', 'attachment'];
const titleWords = variant => new Set([...variantWords(variant.title)].filter(word => !COLOUR_WORDS.has(word) && !GENERIC_WORDS.has(word)));
const isUnaskedAddon = (variant, words) => {
  const title = variantWords(variant.title);
  return ADDON_WORDS.some(word => title.has(word) && !words.has(word));
};
const within = (small, big) => [...small].every(word => big.has(word));

// Of the matches, the plain model: "DC-550" over "DC-550 Pro", "XM6-K1" over "XM6-K1 Box".
// `asked` words ("Crane 4 Combo" in the page name) do not make a version an extra.
function plainest(items, asked = new Set()) {
  return items.filter(item => !items.some(other => other.title.size && other.title.size < item.title.size
    && within(other.title, item.title)
    && ![...item.title].every(word => other.title.has(word) || asked.has(word))));
}

// The variants the customer's words name; [] when they name none.
function namedVariants(variants, words, brand = new Set()) {
  const main = variants.filter(variant => !isUnaskedAddon(variant, words));
  const items = (main.length ? main : variants).map(variant => ({ variant, title: titleWords(variant) }));
  for (const item of items) {
    item.score = [...item.title].filter(word => words.has(word) && !brand.has(word) && !items.every(other => other.title.has(word))).length;
  }
  const best = Math.max(...items.map(item => item.score));
  if (best) {
    let chosen = items.filter(item => item.score === best);
    // "Tiny 3" also matches "Tiny 3 + Vox SE": a bundle the customer did not ask for is dropped.
    const single = chosen.filter(item => !isBundle(item.variant));
    if (single.length && !words.has('combo')) chosen = single;
    return plainest(chosen).map(item => item.variant);
  }
  // "smooth q5" names SMOOTH Q5 in full, though SMOOTH Q5 ULTRA COMBO has the same words.
  const full = items.filter(item => item.title.size && within(item.title, words));
  return full.length ? plainest(full).map(item => item.variant) : [];
}

// A model code in a page name: meet2, tt52, dc550. Not a size, resolution, power or the phone
// it fits, which add-ons on the page (a lens cap "for 85mm") share with the product.
const isModelCode = word => /[a-z]/.test(word) && /\d/.test(word)
  && !/^\d[\d_]*(mm|cm|m|w|k|p|x|g|kg|mah|ah|hz|ghz|khz|bit|in|inch|mp|fps|s|h)$/.test(word)
  && !/^(iphone|ios|action|pocket|series|type|usb|bluetooth|t|f|ip)\d/.test(word)
  && !VARIANT_STOP_WORDS.has(word.replace(/\d.*$/, ''));

// The variants that are the model the page is named after; [] when the name does not tell.
function pageModelVariants(variants, name) {
  const words = variantWords(name);
  const codes = [...words].filter(isModelCode);
  const items = variants.map(variant => ({ variant, title: titleWords(variant) }));
  const matched = items.filter(item => codes.some(code => item.title.has(code)));
  if (!matched.length) return [];
  const plain = plainest(matched, words);
  // A variant called only by its colour is the page's model too.
  return items.filter(item => !item.title.size || plain.includes(item)).map(item => item.variant);
}

// The variants of this page the message is about; null when the whole page applies.
function askedVariants(product = {}, text = '') {
  const variants = variantData(product);
  if (variants.length < 2) return null;
  const words = variantWords(text, { customer: true });
  // "2c" is a quantity, but "miro 60c" is a model when a variant is called that.
  for (const word of variantWords(text)) {
    if (/^\d+c$/.test(word)) words.add(word);
  }
  let chosen = namedVariants(variants, words, variantWords(product.vendor || product.brand || ''));
  // "Meet 2 với Meet Flip" names every model of the Meet 2 page: there it means the page's own.
  const named = chosen.length > 0 && chosen.length < variants.length;
  if (!named) chosen = pageModelVariants(variants, product.base_product_name || product.name || product.title || '');
  if (!chosen.length) chosen = variants;
  const colours = [...words].filter(word => COLOUR_WORDS.has(word));
  const inColour = colours.length
    ? chosen.filter(variant => colours.some(colour => variantWords(variant.title).has(colour)))
    : [];
  if (inColour.length) chosen = inColour;
  return chosen.length < variants.length
    ? { chosen, named: named || inColour.length > 0 }
    : null;
}

// True when the words (not a link) name one of this page's variants.
function namesVariant(product = {}, text = '') {
  return Boolean(askedVariants(product, text)?.named);
}

function applyAskedVariant(product = {}, text = '') {
  const linked = linkedVariantFor(product, text);
  if (linked) return applyLinkedVariant(product, text);
  if (product.selected_variant || product.asked_variants) return product;
  const asked = askedVariants(product, text);
  if (!asked) return product;
  const { chosen, named } = asked;
  const primary = chosen.find(variant => variant.sku && variant.sku === product.sku)
    || chosen.find(variant => variant.available !== false && variantPriceText(variant.price))
    || chosen.find(variant => variantPriceText(variant.price))
    || chosen[0];
  const baseName = product.name || product.title || '';
  const title = String(primary.title || '').trim();
  const name = named && chosen.length === 1 && !baseName.toLowerCase().includes(title.toLowerCase())
    ? `${baseName} - ${title}`
    : baseName;
  const price = variantPriceText(primary.price);
  const ids = new Set(chosen.map(variant => String(variant.id)));
  const copy = {
    ...product,
    name,
    title: name,
    sku: primary.sku || '',
    price,
    gia: price,
    compare_at_price: variantPriceText(primary.compare_at_price),
    availability: chosen.some(variant => variant.available !== false) ? 'in_stock' : 'out_of_stock',
    inventory_quantity: '',
    stock: '',
    stock_total: '',
    stock_hcm: '',
    stock_hn: '',
    variants: chosen.map(variantDescription).join(' ; '),
    asked_variants: chosen.map(variant => String(variant.title || '').trim()).join(', '),
    other_variants: variantData(product).filter(variant => !ids.has(String(variant.id))),
    all_variants: product.variants || '',
    base_product_name: baseName,
    base_product_sku: product.sku || ''
  };
  if (copy._price !== undefined) copy._price = Number(price) || 0;
  return copy;
}

module.exports = {
  slugFromUrl,
  productAsVariant,
  namesVariant,
  isUnaskedAddon,
  variantPriceText,
  applyAskedVariant,
  linkedVariants,
  variantData,
  linkedVariantFor,
  applyLinkedVariant,
  applyLinkedVariants,
  linkedVariantNote,
  variantDescription
};
