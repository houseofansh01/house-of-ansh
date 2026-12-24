#!/usr/bin/env node
/**
 * House of Ansh — Build-Time Static Product Page & Sitemap Generator
 *
 * Reads the `products` collection from Cloud Firestore via the public REST API
 * (no secrets hardcoded; override with env vars if needed), emits clean static
 * HTML pages at `products/<slug>.html` (served as `/products/<slug>` via Vercel
 * `cleanUrls: true`), and regenerates `/sitemap.xml` with all public pages and
 * product URLs.
 *
 * Usage:
 *   node scripts/generate-products.mjs
 *
 * Optional env vars:
 *   FIREBASE_PROJECT_ID   (default: "house-of-ansh")
 *   SITE_ORIGIN           (default: "https://www.houseofansh.in")
 *   FIREBASE_API_KEY      (optional; only needed if project rules require it)
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const PRODUCTS_DIR = path.join(ROOT, 'products');

const PROJECT_ID = process.env.FIREBASE_PROJECT_ID || 'house-of-ansh';
const SITE_ORIGIN = (process.env.SITE_ORIGIN || 'https://www.houseofansh.in').replace(/\/+$/, '');
const API_KEY = process.env.FIREBASE_API_KEY || '';

const GROUP_LABELS = {
  forher: 'For Her',
  forhim: 'For Him',
  virasat: 'Virasat'
};

const TYPE_LABELS = {
  'bangles-bracelets': 'Bangles & Bracelets',
  rings: 'Rings',
  earrings: 'Earrings',
  pendants: 'Pendants',
  'pendant-sets': 'Pendant Sets',
  'necklace-sets': 'Necklace Sets',
  mangalsutra: 'Mangalsutra',
  brooches: 'Brooches',
  anklets: 'Anklets',
  wristlets: 'Wristlets',
  chain: 'Chains',
  necklaces: 'Necklaces',
  cufflinks: 'Cufflinks'
};

const STATIC_SITEMAP_PAGES = [
  { path: '/', changefreq: 'weekly', priority: '1.0' },
  { path: '/forher', changefreq: 'weekly', priority: '0.9' },
  { path: '/forhim', changefreq: 'weekly', priority: '0.9' },
  { path: '/virasat', changefreq: 'weekly', priority: '0.9' },
  { path: '/customdesign', changefreq: 'monthly', priority: '0.8' },
  { path: '/transform', changefreq: 'monthly', priority: '0.8' },
  { path: '/catalogue', changefreq: 'weekly', priority: '0.7' },
  { path: '/shipping-policy', changefreq: 'yearly', priority: '0.4' },
  { path: '/return-policy', changefreq: 'yearly', priority: '0.4' },
  { path: '/privacy-policy', changefreq: 'yearly', priority: '0.3' },
  { path: '/terms', changefreq: 'yearly', priority: '0.3' }
];

function decodeFirestoreValue(val) {
  if (!val || typeof val !== 'object') return null;
  if ('stringValue' in val) return val.stringValue;
  if ('integerValue' in val) return Number(val.integerValue);
  if ('doubleValue' in val) return Number(val.doubleValue);
  if ('booleanValue' in val) return Boolean(val.booleanValue);
  if ('timestampValue' in val) return val.timestampValue;
  if ('nullValue' in val) return null;
  if ('arrayValue' in val) {
    return (val.arrayValue.values || []).map(decodeFirestoreValue);
  }
  if ('mapValue' in val) {
    const out = {};
    for (const [k, v] of Object.entries(val.mapValue.fields || {})) {
      out[k] = decodeFirestoreValue(v);
    }
    return out;
  }
  return null;
}

function decodeDocument(doc) {
  const id = doc.name.split('/').pop();
  const data = { id, _updateTime: doc.updateTime || doc.createTime || null };
  for (const [k, v] of Object.entries(doc.fields || {})) {
    data[k] = decodeFirestoreValue(v);
  }
  return data;
}

async function fetchAllProducts() {
  const products = [];
  let pageToken = '';
  do {
    const params = new URLSearchParams({ pageSize: '200' });
    if (pageToken) params.set('pageToken', pageToken);
    if (API_KEY) params.set('key', API_KEY);
    const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(PROJECT_ID)}/databases/(default)/documents/products?${params.toString()}`;
    const res = await fetch(url);
    if (!res.ok) {
      const body = await res.text();
      throw new Error(`Firestore REST API returned HTTP ${res.status}: ${body.slice(0, 300)}`);
    }
    const json = await res.json();
    for (const doc of json.documents || []) {
      products.push(decodeDocument(doc));
    }
    pageToken = json.nextPageToken || '';
  } while (pageToken);
  return products;
}

function slugify(name, fallbackId) {
  const base = String(name || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 72);
  return base || `piece-${String(fallbackId || 'item').toLowerCase().replace(/[^a-z0-9]+/g, '')}`;
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function normalizeImageUrl(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (/^https?:\/\/(?:www\.)?houseofansh\.in\//i.test(s)) {
    return s.replace(/^https?:\/\/(?:www\.)?houseofansh\.in\//i, `${SITE_ORIGIN}/`);
  }
  if (/^https?:\/\//i.test(s)) return s;
  return `${SITE_ORIGIN}/${s.replace(/^\/+/, '')}`;
}

function toRootRelativeIfLocal(absUrl) {
  if (!absUrl) return '';
  if (absUrl.startsWith(SITE_ORIGIN + '/')) {
    return absUrl.slice(SITE_ORIGIN.length);
  }
  return absUrl;
}

function detectMaterial(p) {
  const text = `${p.material || ''} ${p.description || ''} ${p.name || ''}`;
  if (/999/.test(text)) return '.999 Pure Silver';
  return '.925 Sterling Silver';
}

function mapAvailability(raw) {
  const s = String(raw || 'in-stock').toLowerCase();
  if (s === 'out-of-stock' || s === 'sold-out') {
    return { schema: 'https://schema.org/OutOfStock', label: 'Out of Stock', cls: 'out' };
  }
  if (s === 'made-to-order' || s === 'preorder' || s === 'pre-order') {
    return { schema: 'https://schema.org/PreOrder', label: 'Made to Order', cls: 'mto' };
  }
  return { schema: 'https://schema.org/InStock', label: 'In Stock', cls: 'in' };
}

function formatMetaDescription(p, material, price) {
  const rawDesc = String(p.description || '')
    .replace(/Material:\s*[^\n]+/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
  const base = rawDesc
    ? rawDesc.slice(0, 128).replace(/\s+\S*$/, '')
    : `${p.name} handcrafted in ${material} by House of Ansh`;
  const priceText = price > 0 ? ` ₹${price.toLocaleString('en-IN')}.` : '';
  return `${base}.${priceText} Hallmarked ${material}, shipped Pan India.`.slice(0, 160);
}

function renderProductPage(p, slug) {
  const name = String(p.name).trim();
  const price = Number(p.price) || 0;
  const material = detectMaterial(p);
  const avail = mapAvailability(p.availability);
  const primaryCat = String((Array.isArray(p.categories) && p.categories[0]) || p.category || 'forher').toLowerCase();
  const catLabel = GROUP_LABELS[primaryCat] || 'Collection';
  const catPath = GROUP_LABELS[primaryCat] ? `/${primaryCat}` : '/forher';
  const primaryType = String((Array.isArray(p.productTypes) && p.productTypes[0]) || p.productType || '').toLowerCase();
  const typeLabel = TYPE_LABELS[primaryType] || '';
  const sku = String(p.sku || `HOA-${p.id.slice(0, 8).toUpperCase()}`);
  const weight = p.weight ? String(p.weight).trim() : '';

  const imageList = [];
  const candidates = [...(Array.isArray(p.images) ? p.images : []), p.imageUrl].filter(Boolean);
  for (const c of candidates) {
    const abs = normalizeImageUrl(c);
    if (abs && !imageList.includes(abs)) imageList.push(abs);
  }
  const mainImageAbs = imageList[0] || `${SITE_ORIGIN}/images/logo.png`;
  const canonical = `${SITE_ORIGIN}/products/${slug}`;
  const title = `${name} | ${material} — House of Ansh`;
  const description = formatMetaDescription(p, material, price);
  const shippingFee = price >= 2999 ? 0 : 299;

  const cleanBodyDesc = String(p.description || '')
    .trim()
    .split(/\n{2,}/)
    .map(para => `<p>${escapeHtml(para.trim()).replace(/\n/g, '<br/>')}</p>`)
    .join('\n      ');

  const breadcrumbs = [
    { '@type': 'ListItem', position: 1, name: 'Home', item: `${SITE_ORIGIN}/` },
    { '@type': 'ListItem', position: 2, name: catLabel, item: `${SITE_ORIGIN}${catPath}` }
  ];
  if (typeLabel) {
    breadcrumbs.push({
      '@type': 'ListItem',
      position: 3,
      name: typeLabel,
      item: `${SITE_ORIGIN}${catPath}#${primaryType}`
    });
  }
  breadcrumbs.push({
    '@type': 'ListItem',
    position: breadcrumbs.length + 1,
    name,
    item: canonical
  });

  const jsonLd = {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'Product',
        name,
        image: imageList.length ? imageList : [mainImageAbs],
        description: String(p.description || `${name} — handcrafted ${material} jewellery by House of Ansh.`).replace(/\s+/g, ' ').trim(),
        sku,
        brand: { '@type': 'Brand', name: 'House of Ansh' },
        material,
        category: typeLabel ? `${catLabel} > ${typeLabel}` : catLabel,
        offers: {
          '@type': 'Offer',
          url: canonical,
          priceCurrency: 'INR',
          price: String(price),
          availability: avail.schema,
          itemCondition: 'https://schema.org/NewCondition',
          seller: { '@type': 'Organization', name: 'House of Ansh', url: `${SITE_ORIGIN}/` },
          shippingDetails: {
            '@type': 'OfferShippingDetails',
            shippingRate: {
              '@type': 'MonetaryAmount',
              value: String(shippingFee),
              currency: 'INR'
            },
            shippingDestination: {
              '@type': 'DefinedRegion',
              addressCountry: 'IN'
            },
            deliveryTime: {
              '@type': 'ShippingDeliveryTime',
              handlingTime: { '@type': 'QuantitativeValue', minValue: 1, maxValue: 3, unitCode: 'DAY' },
              transitTime: { '@type': 'QuantitativeValue', minValue: 6, maxValue: 8, unitCode: 'DAY' }
            }
          },
          hasMerchantReturnPolicy: {
            '@type': 'MerchantReturnPolicy',
            applicableCountry: 'IN',
            returnPolicyCategory: 'https://schema.org/MerchantReturnFiniteReturnWindow',
            merchantReturnDays: 7,
            returnMethod: 'https://schema.org/ReturnByMail',
            returnFees: 'https://schema.org/ReturnFeesCustomerResponsibility'
          }
        }
      },
      {
        '@type': 'BreadcrumbList',
        itemListElement: breadcrumbs
      }
    ]
  };

  const jsonLdString = JSON.stringify(jsonLd).replace(/</g, '\\u003c');
  const thumbsHtml = imageList.length > 1
    ? `<div class="thumbs">${imageList.map((abs, i) => {
        const src = escapeHtml(toRootRelativeIfLocal(abs));
        return `<button type="button" class="thumb${i === 0 ? ' active' : ''}" data-src="${src}" aria-label="View image ${i + 1} of ${escapeHtml(name)}"><img src="${src}" alt="${escapeHtml(name)} — view ${i + 1}" loading="lazy" decoding="async"/></button>`;
      }).join('')}</div>`
    : '';

  const checkoutUrl = `/checkout?product=${encodeURIComponent(p.id)}&name=${encodeURIComponent(name)}&price=${encodeURIComponent(String(price))}&img=${encodeURIComponent(mainImageAbs)}`;
  const interactiveUrl = `/product?id=${encodeURIComponent(p.id)}&name=${encodeURIComponent(name)}&cat=${encodeURIComponent(catLabel)}&price=${encodeURIComponent(String(price))}&avail=${encodeURIComponent(p.availability || 'in-stock')}&from=${encodeURIComponent(catPath)}&img=${encodeURIComponent(mainImageAbs)}`;
  const waText = encodeURIComponent(`Hi House of Ansh, I would like to know more about "${name}" (${sku}, ₹${price.toLocaleString('en-IN')}). ${canonical}`);

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1.0"/>
<title>${escapeHtml(title)}</title>
<meta name="description" content="${escapeHtml(description)}"/>
<meta name="robots" content="index, follow"/>
<link rel="canonical" href="${escapeHtml(canonical)}"/>
<link rel="icon" href="/favicon.ico" sizes="any"/>
<link rel="icon" type="image/png" sizes="32x32" href="/images/favicon-32.png"/>
<link rel="apple-touch-icon" sizes="180x180" href="/images/apple-touch-icon.png"/>
<meta property="og:type" content="product"/>
<meta property="og:url" content="${escapeHtml(canonical)}"/>
<meta property="og:title" content="${escapeHtml(title)}"/>
<meta property="og:description" content="${escapeHtml(description)}"/>
<meta property="og:image" content="${escapeHtml(mainImageAbs)}"/>
<meta property="og:site_name" content="House of Ansh"/>
<meta property="product:price:amount" content="${escapeHtml(String(price))}"/>
<meta property="product:price:currency" content="INR"/>
<meta name="twitter:card" content="summary_large_image"/>
<meta name="twitter:title" content="${escapeHtml(title)}"/>
<meta name="twitter:description" content="${escapeHtml(description)}"/>
<meta name="twitter:image" content="${escapeHtml(mainImageAbs)}"/>
<link rel="preconnect" href="https://fonts.googleapis.com"/>
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin/>
<link rel="preload" as="style" href="https://fonts.googleapis.com/css2?family=Cormorant+Garamond:ital,wght@0,300;0,400;0,600;1,300;1,400&family=Cinzel:wght@400;500;600&family=Playfair+Display:ital,wght@0,400;1,400&display=swap" onload="this.onload=null;this.rel='stylesheet'"/>
<noscript><link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Cormorant+Garamond:ital,wght@0,300;0,400;0,600;1,300;1,400&family=Cinzel:wght@400;500;600&family=Playfair+Display:ital,wght@0,400;1,400&display=swap"/></noscript>
<script type="application/ld+json">${jsonLdString}</script>
<style>
:root{--bg:#060606;--surface:#0e0e0e;--border:#1e1e1e;--silver:#c8c8c8;--silver-dim:#8c8c8c;--white:#f4f4f4;--fh:'Cinzel',Georgia,serif;--fp:'Playfair Display',Georgia,serif;--fg:'Cormorant Garamond',Georgia,serif;}
*{box-sizing:border-box;margin:0;padding:0;}
body{background:var(--bg);color:#d8d8d8;font-family:var(--fg);font-size:17px;line-height:1.7;}
a{color:inherit;text-decoration:none;}
header{position:sticky;top:0;z-index:20;background:rgba(6,6,6,.96);border-bottom:1px solid var(--border);backdrop-filter:blur(12px);}
.nav{max-width:1280px;margin:0 auto;padding:15px 24px;display:flex;align-items:center;justify-content:space-between;gap:16px;flex-wrap:wrap;}
.brand{display:inline-flex;align-items:center;gap:10px;color:var(--white);font-family:var(--fh);font-size:11px;letter-spacing:3.5px;text-transform:uppercase;}
.brand img{height:28px;width:auto;}
.nav-links{display:flex;gap:22px;flex-wrap:wrap;font-family:var(--fh);font-size:9px;letter-spacing:2.5px;text-transform:uppercase;color:var(--silver-dim);}
.nav-links a:hover{color:var(--white);}
.wrap{max-width:1200px;margin:0 auto;padding:34px 24px 80px;}
.breadcrumb{font-family:var(--fh);font-size:9px;letter-spacing:2px;text-transform:uppercase;color:var(--silver-dim);margin-bottom:28px;display:flex;flex-wrap:wrap;align-items:center;gap:8px;}
.breadcrumb a:hover{color:var(--white);}
.breadcrumb .sep{opacity:.4;}
.grid{display:grid;grid-template-columns:minmax(0,1.05fr) minmax(0,1fr);gap:48px;align-items:start;}
.gallery-main{background:var(--surface);border:1px solid var(--border);aspect-ratio:1/1;overflow:hidden;display:flex;align-items:center;justify-content:center;}
.gallery-main img{width:100%;height:100%;object-fit:cover;display:block;}
.thumbs{display:flex;gap:10px;margin-top:12px;flex-wrap:wrap;}
.thumb{width:76px;height:76px;padding:0;border:1px solid var(--border);background:var(--surface);cursor:pointer;overflow:hidden;opacity:.65;transition:opacity .2s,border-color .2s;}
.thumb.active,.thumb:hover{opacity:1;border-color:var(--silver);}
.thumb img{width:100%;height:100%;object-fit:cover;display:block;}
.cat-tag{font-family:var(--fh);font-size:9px;letter-spacing:3px;text-transform:uppercase;color:var(--silver-dim);margin-bottom:10px;}
h1{font-family:var(--fp);font-size:clamp(28px,4vw,42px);font-weight:400;line-height:1.2;color:var(--white);margin-bottom:16px;}
.price-row{display:flex;align-items:center;gap:16px;flex-wrap:wrap;margin-bottom:22px;padding-bottom:18px;border-bottom:1px solid var(--border);}
.price{font-family:var(--fg);font-size:30px;font-weight:400;color:var(--white);letter-spacing:.4px;}
.gst{font-size:13px;color:var(--silver-dim);}
.avail{font-family:var(--fh);font-size:8.5px;letter-spacing:2px;text-transform:uppercase;padding:4px 10px;border:1px solid var(--border);}
.avail.in{color:#9ad6b0;border-color:rgba(154,214,176,.35);}
.avail.mto{color:#e6c98b;border-color:rgba(230,201,139,.35);}
.avail.out{color:#e08585;border-color:rgba(224,133,133,.35);}
.desc{font-size:17px;line-height:1.8;color:#c2c2c2;margin-bottom:24px;}
.desc p{margin-bottom:12px;}
.specs{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:12px;margin-bottom:26px;}
.spec{background:var(--surface);border:1px solid var(--border);padding:12px 14px;}
.spec-l{font-family:var(--fh);font-size:8px;letter-spacing:2.2px;text-transform:uppercase;color:var(--silver-dim);margin-bottom:4px;}
.spec-v{font-size:15px;color:var(--white);}
.actions{display:flex;flex-direction:column;gap:10px;margin-bottom:26px;}
.btn{display:inline-flex;align-items:center;justify-content:center;padding:14px 24px;font-family:var(--fh);font-size:10px;letter-spacing:2.5px;text-transform:uppercase;border:1px solid var(--border);background:transparent;color:var(--white);cursor:pointer;transition:background .2s,color .2s,border-color .2s;}
.btn.primary{background:var(--white);color:#060606;border-color:var(--white);}
.btn.primary:hover{background:#dedede;}
.btn:hover{border-color:var(--silver);background:#141414;}
.btn.secondary-row{font-size:9px;color:var(--silver);}
.assurances{border-top:1px solid var(--border);padding-top:18px;display:grid;gap:8px;font-size:14.5px;color:#9d9d9d;}
.assurances a{color:var(--silver);border-bottom:1px solid #333;}
footer{border-top:1px solid var(--border);background:#090909;padding:40px 24px;}
.ft{max-width:1200px;margin:0 auto;display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:28px;}
.ft h3{font-family:var(--fh);font-size:9px;letter-spacing:3px;text-transform:uppercase;color:var(--silver-dim);margin-bottom:12px;font-weight:500;}
.ft ul{list-style:none;}
.ft li{margin-bottom:7px;font-size:15px;color:#9c9c9c;}
.ft a:hover{color:var(--white);}
@media(max-width:860px){.grid{grid-template-columns:1fr;gap:28px;}}
</style>
<link rel="preload" as="style" href="https://fonts.googleapis.com/css2?family=Cormorant+Garamond:ital,wght@0,300;0,400;0,500;0,600;1,300;1,400&family=DM+Sans:ital,opsz,wght@0,9..40,300;0,9..40,400;0,9..40,500;0,9..40,600;1,9..40,400&display=swap" onload="this.onload=null;this.rel='stylesheet'"/>
<noscript><link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Cormorant+Garamond:ital,wght@0,300;0,400;0,500;0,600;1,300;1,400&family=DM+Sans:ital,opsz,wght@0,9..40,300;0,9..40,400;0,9..40,500;0,9..40,600;1,9..40,400&display=swap"/></noscript>
<link rel="stylesheet" href="/sage-theme.css"/>
</head>
<body>
<header>
  <nav class="nav" aria-label="Primary navigation">
    <a href="/" class="brand"><img src="/images/logo.webp" alt="House of Ansh" width="560" height="254" decoding="async"/><span>House of Ansh</span></a>
    <div class="nav-links">
      <a href="/">Home</a>
      <a href="/forher">For Her</a>
      <a href="/forhim">For Him</a>
      <a href="/virasat">Virasat</a>
      <a href="/customdesign">Custom Design</a>
      <a href="/catalogue">Catalogue</a>
    </div>
  </nav>
</header>
<main class="wrap">
  <nav class="breadcrumb" aria-label="Breadcrumb">
    <a href="/">Home</a><span class="sep">/</span>
    <a href="${escapeHtml(catPath)}">${escapeHtml(catLabel)}</a>
    ${typeLabel ? `<span class="sep">/</span><a href="${escapeHtml(catPath)}#${escapeHtml(primaryType)}">${escapeHtml(typeLabel)}</a>` : ''}
    <span class="sep">/</span><span>${escapeHtml(name)}</span>
  </nav>
  <div class="grid">
    <section aria-label="Product gallery">
      <div class="gallery-main">
        <img id="main-photo" src="${escapeHtml(toRootRelativeIfLocal(mainImageAbs))}" alt="${escapeHtml(name)} — ${escapeHtml(material)} by House of Ansh" fetchpriority="high" decoding="async"/>
      </div>
      ${thumbsHtml}
    </section>
    <section aria-label="Product details">
      <div class="cat-tag">${escapeHtml(catLabel)}${typeLabel ? ` &middot; ${escapeHtml(typeLabel)}` : ''}</div>
      <h1>${escapeHtml(name)}</h1>
      <div class="price-row">
        <span class="price">₹${price.toLocaleString('en-IN')}</span>
        <span class="gst">Inclusive of GST</span>
        <span class="avail ${avail.cls}">${escapeHtml(avail.label)}</span>
      </div>
      <div class="desc">
      ${cleanBodyDesc || `<p>Handcrafted in ${escapeHtml(material)} by House of Ansh.</p>`}
      </div>
      <div class="specs">
        <div class="spec"><div class="spec-l">Purity</div><div class="spec-v">${escapeHtml(material)}</div></div>
        ${weight ? `<div class="spec"><div class="spec-l">Weight</div><div class="spec-v">${escapeHtml(weight)} g</div></div>` : ''}
        <div class="spec"><div class="spec-l">SKU</div><div class="spec-v">${escapeHtml(sku)}</div></div>
        <div class="spec"><div class="spec-l">Shipping</div><div class="spec-v">${shippingFee === 0 ? 'Free (Pan India)' : '₹299 (Free ₹2,999+)'}</div></div>
      </div>
      <div class="actions">
        ${avail.cls !== 'out' ? `<a href="${escapeHtml(checkoutUrl)}" class="btn primary">Buy Now</a>` : `<span class="btn" style="opacity:.55;cursor:not-allowed;">Currently Out of Stock</span>`}
        <button type="button" class="btn" id="add-bag-btn">Add to Bag</button>
        <a href="https://wa.me/917439049616?text=${waText}" target="_blank" rel="noopener" class="btn secondary-row">Enquire on WhatsApp</a>
        <a href="${escapeHtml(interactiveUrl)}" class="btn secondary-row">Write a Review / More Options</a>
      </div>
      <div class="assurances">
        <div>&#8226; Free Pan-India shipping on orders ₹2,999 and above. <a href="/shipping-policy">Shipping Policy</a></div>
        <div>&#8226; 2-day reporting window for transit damage with unboxing video; 7-day return eligibility. <a href="/return-policy">Returns Policy</a></div>
        <div>&#8226; Up to 70% Buyback &amp; Exchange Assurance with invoice. <a href="/terms">Terms</a></div>
      </div>
    </section>
  </div>
</main>
<footer>
  <div class="ft">
    <div><h3>House of Ansh</h3><ul><li>Pure .925 &amp; .999 silver jewellery</li><li>Belur, Howrah, WB — 711202</li><li><a href="tel:+917439049616">+91-74390-49616</a></li></ul></div>
    <div><h3>Collections</h3><ul><li><a href="/forher">For Her</a></li><li><a href="/forhim">For Him</a></li><li><a href="/virasat">Virasat</a></li><li><a href="/catalogue">Full Catalogue</a></li></ul></div>
    <div><h3>Policies</h3><ul><li><a href="/terms">Terms of Service</a></li><li><a href="/return-policy">Returns &amp; Exchanges</a></li><li><a href="/privacy-policy">Privacy Policy</a></li><li><a href="/shipping-policy">Shipping &amp; Delivery</a></li></ul></div>
    <div><h3>Connect</h3><ul><li><a href="https://www.instagram.com/houseofansh.in/" target="_blank" rel="noopener">Instagram</a></li><li><a href="https://www.facebook.com/profile.php?id=61588830175777" target="_blank" rel="noopener">Facebook</a></li><li><a href="mailto:house.of.ansh01@gmail.com">Email Us</a></li></ul></div>
  </div>
</footer>
<script>
(function(){
  var main = document.getElementById('main-photo');
  var thumbs = document.querySelectorAll('.thumb');
  thumbs.forEach(function(btn){
    btn.addEventListener('click', function(){
      var src = btn.getAttribute('data-src');
      if (main && src) main.src = src;
      thumbs.forEach(function(t){ t.classList.remove('active'); });
      btn.classList.add('active');
    });
  });
  var addBtn = document.getElementById('add-bag-btn');
  if (addBtn) {
    addBtn.addEventListener('click', function(){
      try {
        var cart = JSON.parse(localStorage.getItem('hoaCart') || '[]');
        var item = {
          id: ${JSON.stringify(p.id)},
          name: ${JSON.stringify(name)},
          price: ${JSON.stringify(price)},
          img: ${JSON.stringify(mainImageAbs)},
          category: ${JSON.stringify(catLabel)},
          qty: 1
        };
        var existing = cart.find(function(c){ return c.id === item.id || c.name === item.name; });
        if (existing) existing.qty = (existing.qty || 1) + 1;
        else cart.push(item);
        localStorage.setItem('hoaCart', JSON.stringify(cart));
        addBtn.textContent = 'Added to Bag';
        setTimeout(function(){ addBtn.textContent = 'Add to Bag'; }, 1800);
      } catch (e) {
        window.location.href = ${JSON.stringify(checkoutUrl)};
      }
    });
  }
})();
</script>
</body>
</html>
`;
}

function buildSitemapXml(productEntries) {
  const today = new Date().toISOString().slice(0, 10);
  const urls = [];
  for (const p of STATIC_SITEMAP_PAGES) {
    urls.push(
      `  <url>\n` +
      `    <loc>${SITE_ORIGIN}${p.path}</loc>\n` +
      `    <lastmod>${today}</lastmod>\n` +
      `    <changefreq>${p.changefreq}</changefreq>\n` +
      `    <priority>${p.priority}</priority>\n` +
      `  </url>`
    );
  }
  for (const item of productEntries) {
    const lastmod = item.updateTime ? String(item.updateTime).slice(0, 10) : today;
    urls.push(
      `  <url>\n` +
      `    <loc>${SITE_ORIGIN}/products/${item.slug}</loc>\n` +
      `    <lastmod>${lastmod}</lastmod>\n` +
      `    <changefreq>weekly</changefreq>\n` +
      `    <priority>0.8</priority>\n` +
      `  </url>`
    );
  }
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>\n`;
}

async function main() {
  console.log(`Fetching products from Firestore project "${PROJECT_ID}"...`);
  const all = await fetchAllProducts();
  const active = all.filter(p => p && p.name && p.active !== false && p.hidden !== true && p.deleted !== true);

  // Clean and recreate products/ dir
  fs.rmSync(PRODUCTS_DIR, { recursive: true, force: true });
  fs.mkdirSync(PRODUCTS_DIR, { recursive: true });

  const usedSlugs = new Set();
  const productEntries = [];
  const slugMap = {};

  for (const p of active) {
    let slug = slugify(p.slug || p.name, p.id);
    if (usedSlugs.has(slug)) {
      slug = `${slug}-${String(p.id).slice(0, 6).toLowerCase()}`;
    }
    usedSlugs.add(slug);
    const html = renderProductPage(p, slug);
    fs.writeFileSync(path.join(PRODUCTS_DIR, `${slug}.html`), html, 'utf8');
    slugMap[p.id] = slug;
    productEntries.push({ id: p.id, slug, name: p.name, updateTime: p._updateTime });
  }

  // Save lightweight slug lookup for runtime linking if needed
  fs.writeFileSync(path.join(PRODUCTS_DIR, 'slug-map.json'), JSON.stringify(slugMap, null, 2), 'utf8');

  // Regenerate sitemap.xml
  const sitemapXml = buildSitemapXml(productEntries);
  fs.writeFileSync(path.join(ROOT, 'sitemap.xml'), sitemapXml, 'utf8');

  console.log(`Generated ${productEntries.length} static product pages in /products/ and updated /sitemap.xml (${STATIC_SITEMAP_PAGES.length + productEntries.length} total URLs).`);
}

main().catch(err => {
  console.error('generate-products failed:', err.message || err);
  process.exit(1);
});
