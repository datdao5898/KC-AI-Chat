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
  if (!variant) return product;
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

module.exports = {
  linkedVariants,
  variantData,
  linkedVariantFor,
  applyLinkedVariant,
  applyLinkedVariants,
  linkedVariantNote,
  variantDescription
};
