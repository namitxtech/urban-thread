'use strict';
/* Urban Threads storefront.
   Live data comes from Supabase REST using the browser-safe anon key served
   by GET /api/config. Orders go through POST /api/orders (server re-prices
   and decrements stock). While live data loads we show skeleton cards (or
   the last live catalogue from localStorage on repeat visits) — never the
   bundled sample catalogue, which is only a last-resort preview fallback
   with ordering disabled when live data is unavailable and no cache exists. */
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = (paise) => '₹' + (Number(paise || 0) / 100).toLocaleString('en-IN', { maximumFractionDigits: Number(paise) % 100 ? 2 : 0 });

/* Product imagery: no long-press save/share menu, no drag-out.
   Scoped to customer-facing product images; admin has no <img> editing. */
const PROTECTED_IMG = '.flip-wrap img, .pdp-main, .pdp-thumb img, .pdp-sticky img, .bag-line img, .motion-stage img, .motion-strip img';
document.addEventListener('contextmenu', (e) => {
  if (e.target.closest && e.target.closest(PROTECTED_IMG)) e.preventDefault();
});
document.addEventListener('dragstart', (e) => {
  if (e.target.closest && e.target.closest(PROTECTED_IMG)) e.preventDefault();
});
/* A long press flips the card to the back; releasing it should not also
   navigate. Normal taps (under 600ms) still open the product. */
let protectedPressAt = 0;
document.addEventListener('pointerdown', (e) => {
  if (e.target.closest && e.target.closest('.flip-wrap, .pdp-thumb')) protectedPressAt = Date.now();
}, true);
document.addEventListener('click', (e) => {
  const held = protectedPressAt && (Date.now() - protectedPressAt > 600);
  protectedPressAt = 0;
  if (held && e.target.closest && e.target.closest('.flip-wrap, .pdp-thumb')) {
    e.preventDefault(); e.stopPropagation();
  }
}, true);

const SAMPLE = [
  ['Ivory Zip Hoodie', 'Hoodies', 149900], ['Mono Raglan', 'Long sleeves', 99900],
  ['Sky Zip Hoodie', 'Hoodies', 149900], ['Burgundy Zip Hoodie', 'Hoodies', 149900],
  ['Washed Black Hoodie', 'Hoodies', 149900], ['Onyx Long Sleeve', 'Long sleeves', 99900],
  ['Ivory Long Sleeve', 'Long sleeves', 99900], ['Crimson Raglan', 'Long sleeves', 99900],
].map(([name, category, pricePaise], i) => ({
  id: 'sample-' + (i + 1), name, category, pricePaise, compareAtPaise: null,
  description: 'Sample listing.', badge: '',
  image: 'https://fgfhkeczgkvwykiolors.supabase.co/storage/v1/object/public/product-images/look-' + (i + 1) + '.webp',
  images: ['https://fgfhkeczgkvwykiolors.supabase.co/storage/v1/object/public/product-images/look-' + (i + 1) + '.webp'], isActive: true,
  variants: ['S', 'M', 'L', 'XL'].map((size) => ({ id: 'sample-' + (i + 1) + '-' + size, size, stock: 10 })),
}));

let config = null;          // { supabaseUrl, supabaseAnonKey, razorpayEnabled }
let products = [];
let settings = null;
let live = false; // true only once FRESH live data has loaded this visit
let catalogueFromCache = false;
let page = 'shop';
let bag = load('ut-bag', []); // [{variantId, productId, size, quantity}]
if (!Array.isArray(bag)) bag = [];
let session = loadSession();
let adminProducts = [];
let adminOrders = [];
let editId = null;
let lastOrder = null;
let recoveryToken = null;
let customer = loadCustomer(); // {access_token, refresh_token, expires_at, user:{id,email,name}}
let customerOrders = null;     // null = not loaded yet
let authMode = 'login';        // 'login' | 'signup'
let adminCustomers = null;
let adminLeads = null;     // null = not loaded / migration not run
let currentProductId = null;
let selectedVariantId = null;
let galleryIndex = 0;
let checkoutMobile = localStorage.getItem('ut-checkout-mobile') || '';
let checkoutMobileConfirmed = false;

function load(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } }
function loadSession() { try { return JSON.parse(sessionStorage.getItem('ut-admin-session')); } catch { return null; } }
function loadCustomer() {
  try {
    const c = JSON.parse(localStorage.getItem('ut-customer-session'));
    return c && c.access_token && c.user ? c : null;
  } catch { return null; }
}
function safeDecode(s) { try { return decodeURIComponent(s); } catch { return s; } }
function normalizePhone(raw) {
  let d = String(raw || '').replace(/\D/g, '');
  if (d.length === 12 && d.startsWith('91')) d = d.slice(2);
  else if (d.length === 11 && d.startsWith('0')) d = d.slice(1);
  return d;
}
function saveCustomer() {
  if (customer) localStorage.setItem('ut-customer-session', JSON.stringify(customer));
  else localStorage.removeItem('ut-customer-session');
  renderAccountNav();
}
function renderAccountNav() {
  const btn = $('account-btn');
  if (!btn) return;
  btn.textContent = customer ? 'Account' : 'Login';
  btn.title = customer ? 'Signed in as ' + (customer.user.email || '') : 'Log in or create an account';
}
function saveBag() { localStorage.setItem('ut-bag', JSON.stringify(bag)); $('count').textContent = bag.reduce((s, i) => s + i.quantity, 0); }

/* Network guard: a slow/hung request must never leave the shop stuck on
   "Loading the catalogue…". Reads time out in 8s, writes get 20s, and the
   order POST (direct fetch in checkout) is deliberately left untimed. */
let catalogueLoading = true;
let initInFlight = false;
async function fetchWithTimeout(url, options = {}, timeoutMs = 8000) {
  if (typeof AbortController === 'undefined') return fetch(url, options);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}
function retryInit() {
  if (initInFlight) return;
  init();
}

/* Last-live-catalogue cache: repeat visits paint real products instantly
   while fresh data loads in the background. Versioned key, size-guarded,
   shape-validated; anything malformed is ignored (skeleton shows instead).
   Only render fields are stored — no promo code. Bag sanitisation below
   still runs only against fresh live data, never against this cache. */
const CATALOGUE_CACHE_KEY = 'ut-catalogue-cache-v2'; // v2: sweatpants waist sizes
function readCatalogueCache() {
  try {
    const raw = localStorage.getItem(CATALOGUE_CACHE_KEY);
    if (!raw || raw.length > 500000) return null;
    const data = JSON.parse(raw);
    if (!data || data.v !== 1 || !Array.isArray(data.products)) return null;
    if (!data.products.length || data.products.length > 200) return null;
    const ok = data.products.every((x) => x && typeof x.id === 'string' && typeof x.name === 'string'
      && Number.isFinite(Number(x.pricePaise)) && Array.isArray(x.variants)
      && x.variants.every((v) => v && typeof v.id === 'string' && typeof v.size === 'string'));
    if (!ok) return null;
    return {
      products: data.products,
      settings: data.settings && typeof data.settings === 'object' ? data.settings : null,
    };
  } catch { return null; }
}
function saveCatalogueCache() {
  try {
    const payload = JSON.stringify({
      v: 1,
      savedAt: Date.now(),
      products: products.map((x) => ({
        id: x.id, slug: x.slug, name: x.name, category: x.category,
        description: x.description, pricePaise: x.pricePaise,
        compareAtPaise: x.compareAtPaise, badge: x.badge, images: x.images,
        cardFront: x.cardFront, cardBack: x.cardBack, image: x.image,
        isActive: x.isActive, sortOrder: x.sortOrder,
        variants: x.variants.map((v) => ({ id: v.id, size: v.size, stock: v.stock })),
      })),
      settings: settings ? {
        ticker_text: settings.ticker_text || null,
        free_shipping_threshold_paise: settings.free_shipping_threshold_paise ?? null,
        shipping_fee_paise: settings.shipping_fee_paise ?? null,
      } : null,
    });
    if (payload.length <= 500000) localStorage.setItem(CATALOGUE_CACHE_KEY, payload);
  } catch { /* storage full/blocked: cache is best-effort only */ }
}

async function init() {
  if (initInFlight) return;
  initInFlight = true;
  window.__utBooted = true;
  try {
    await initInner();
  } finally {
    initInFlight = false;
    catalogueLoading = false;
  }
}

async function initInner() {
  if (location.hash === '#admin') page = 'admin';
  else if (location.hash === '#cart') page = 'cart';
  else if (location.hash === '#account') page = 'account';
  else if (location.hash.startsWith('#product/')) { page = 'product'; currentProductId = safeDecode(location.hash.slice(9)); }
  history.replaceState({ page, productId: currentProductId }, '', location.pathname + location.hash);
  const hash = new URLSearchParams(location.hash.slice(1));
  if (hash.get('access_token') && hash.get('type') === 'invite') {
    recoveryToken = hash.get('access_token');
    page = 'admin';
    history.replaceState({ page }, '', location.pathname + '#admin');
  } else if (hash.get('access_token') && hash.get('type') === 'recovery') {
    // Password-reset link (customer or admin): set a new password first.
    recoveryToken = hash.get('access_token');
    page = 'account';
    history.replaceState({ page }, '', location.pathname + '#account');
  } else if (hash.get('access_token') && ['signup', 'magiclink'].includes(hash.get('type'))) {
    // Email-confirmation link: sign the customer straight in.
    customer = {
      access_token: hash.get('access_token'),
      refresh_token: hash.get('refresh_token'),
      expires_at: Date.now() + (Number(hash.get('expires_in')) || 3600) * 1000,
      user: { id: null, email: '', name: '' },
    };
    page = 'account';
    history.replaceState({ page }, '', location.pathname + '#account');
  }
  // Paint the shop shell straight away so a slow network never leaves a
  // dead "Loading…" screen: cached real products on repeat visits, grey
  // skeleton cards on first visit. Sample products are NEVER shown while
  // loading; the fresh catalogue re-renders in place when it arrives.
  if (!live) {
    const cached = readCatalogueCache();
    if (cached) {
      products = cached.products;
      if (cached.settings) settings = cached.settings;
      catalogueFromCache = true;
    }
  }
  catalogueLoading = true;
  renderAccountNav();
  render();
  try {
    const r = await fetchWithTimeout('/api/config', {}, 8000);
    if (r.ok) config = await r.json();
  } catch { /* preview / static hosting without the worker */ }
  if (config && config.supabaseUrl && config.supabaseAnonKey) {
    const [prodsRes, setsRes] = await Promise.allSettled([
      sbGet('/rest/v1/products?select=*,product_variants(*)&is_active=eq.true&order=sort_order.asc'),
      sbGet('/rest/v1/store_settings?select=*&id=eq.1'),
    ]);
    if (setsRes.status === 'fulfilled') {
      settings = Array.isArray(setsRes.value) ? setsRes.value[0] : null;
    }
    if (prodsRes.status === 'fulfilled' && Array.isArray(prodsRes.value) && prodsRes.value.length) {
      products = prodsRes.value.map(normalize);
      live = true;
      catalogueFromCache = false;
      saveCatalogueCache();
    }
    // On failure/timeout: keep the cached catalogue if we have one,
    // otherwise fall through to the sample catalogue + Retry below.
  }
  if (!live && !catalogueFromCache) products = SAMPLE;
  catalogueLoading = false;
  // Session refresh must not block the catalogue: run it in the background
  // (its own requests are timed) and refresh the nav/account when done.
  if (customer && config) {
    refreshCustomer()
      .then(() => { renderAccountNav(); if (page === 'account') render(); })
      .catch(() => { /* refreshCustomer already handles its own errors */ });
  }
  renderAccountNav();
  // Drop bag lines that no longer exist, and sanitise quantities
  // (localStorage could hold stale, duplicate or non-numeric values).
  const cleanBag = new Map();
  for (const i of Array.isArray(bag) ? bag : []) {
    const found = i && findVariant(i.variantId);
    if (!found) continue;
    const qty = Math.floor(Number(i.quantity));
    if (!Number.isFinite(qty) || qty < 1) continue;
    const prev = cleanBag.get(i.variantId);
    cleanBag.set(i.variantId, {
      variantId: i.variantId, productId: found.product.id, size: found.variant.size,
      quantity: Math.min(found.variant.stock, (prev ? prev.quantity : 0) + qty),
    });
  }
  if (live) {
    bag = [...cleanBag.values()].filter((i) => i.quantity > 0);
    saveBag();
  } else {
    // Catalogue failed to load: keep the stored bag untouched for next visit.
    bag = bag.filter((i) => i && i.variantId && Number.isFinite(Number(i.quantity)))
      .map((i) => ({ ...i, quantity: Math.max(1, Math.floor(Number(i.quantity))) }));
    $('count').textContent = bag.reduce((s, i) => s + i.quantity, 0);
  }
  render();
  maybeShowSignupPopup();
}

function sbHeaders(jwt) {
  return {
    apikey: config.supabaseAnonKey,
    Authorization: 'Bearer ' + (jwt || config.supabaseAnonKey),
    'Content-Type': 'application/json',
  };
}
async function sbGet(path, jwt) {
  const r = await fetchWithTimeout(config.supabaseUrl + path, { headers: sbHeaders(jwt) }, 8000);
  if (!r.ok) throw new Error('Supabase request failed (' + r.status + ')');
  return r.json();
}
async function sbSend(method, path, body, jwt, extraHeaders) {
  const r = await fetchWithTimeout(config.supabaseUrl + path, {
    method,
    headers: { ...sbHeaders(jwt), Prefer: 'return=representation', ...(extraHeaders || {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  }, 20000);
  const text = await r.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { /* keep null */ }
  if (!r.ok) throw new Error((data && (data.message || data.hint || data.error)) || ('Request failed (' + r.status + ')'));
  return data;
}

function sizeRank(size) {
  const order = ['XS', 'S', 'M', 'L', 'XL', 'XXL', 'XXXL'];
  const i = order.indexOf(size);
  if (i !== -1) return i;
  const n = Number(size); // waist sizes for lowers: 26, 28, 30…
  return Number.isFinite(n) ? 100 + n : 999;
}
function normalize(p, i) {
  const variants = (p.product_variants || [])
    .map((v) => ({ id: v.id, size: v.size, stock: v.stock }))
    .sort((a, b) => sizeRank(a.size) - sizeRank(b.size));
  return {
    id: p.id, slug: p.slug, name: p.name, category: p.category || 'Collection',
    description: p.description || '', pricePaise: p.price_paise,
    compareAtPaise: p.compare_at_paise, badge: p.badge || '',
    images: [...new Set([p.image_url, ...(p.images || [])].filter(Boolean))],
    // Gallery order: flat mockup, model front, model back, rotation, highlights.
    // image_url = slide 1, images[] = slides 2+, so cards flip model front -> back.
    cardFront: (p.images && p.images[0]) || p.image_url,
    cardBack: (p.images && p.images[1]) || null,
    image: p.image_url || (p.images && p.images[0]) || ('https://fgfhkeczgkvwykiolors.supabase.co/storage/v1/object/public/product-images/look-' + (((p.sort_order || i + 1) - 1) % 8 + 1) + '.webp'),
    isActive: p.is_active, sortOrder: p.sort_order || 0, variants,
  };
}
function findVariant(variantId) {
  for (const p of products) {
    const v = p.variants.find((x) => x.id === variantId);
    if (v) return { product: p, variant: v };
  }
  return null;
}

function show(p) {
  closeMenu();
  closeCartDrawer();
  if (p !== 'cart') lastOrder = null;
  if (p !== page) history.pushState({ page: p }, '', p === 'admin' ? '#admin' : '#' + p);
  page = p; render(); window.scrollTo(0, 0);
  if (p === 'shop') maybeShowSignupPopup();
}
function showProduct(productId) {
  closeMenu();
  closeCartDrawer();
  const prevProductId = currentProductId;
  currentProductId = productId;
  const prod = products.find((x) => x.id === productId);
  const dv = prod && defaultVariant(prod);
  selectedVariantId = dv && dv.id;
  galleryIndex = 0;
  pdpQty = 1;
  pdpTab = 'description';
  if (page !== 'product' || prevProductId !== productId) {
    history.pushState({ page: 'product', productId }, '', '#product/' + encodeURIComponent(productId));
  }
  page = 'product'; render(); window.scrollTo(0, 0);
}
window.addEventListener('popstate', (e) => {
  page = (e.state && e.state.page) || (location.hash === '#admin' ? 'admin' : location.hash === '#cart' ? 'cart' : location.hash === '#account' ? 'account' : location.hash.startsWith('#product/') ? 'product' : 'shop');
  if (page === 'product') {
    currentProductId = (e.state && e.state.productId) || safeDecode(location.hash.slice(9));
    const prod = products.find((x) => x.id === currentProductId);
    const dv = prod && defaultVariant(prod);
    selectedVariantId = dv && dv.id;
    galleryIndex = 0;
  }
  closeCartDrawer();
  render(); window.scrollTo(0, 0);
});
function render() {
  if (page !== 'product') removeStickyBar();
  $('count').textContent = bag.reduce((s, i) => s + i.quantity, 0);
  if (page === 'shop') renderShop();
  else if (page === 'cart') renderBag();
  else if (page === 'account') renderAccount();
  else if (page === 'product') renderProduct();
  else renderAdmin();
}

let toastTimer;
function toast(msg) {
  let t = $('toast');
  if (!t) { t = document.createElement('div'); t.id = 'toast'; t.className = 'toast'; t.setAttribute('role', 'status'); document.body.append(t); }
  t.textContent = msg; t.classList.remove('hidden');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.add('hidden'), 2400);
}

/* ── Shop ─────────────────────────────────────────────────────────────── */

/* Shop sort/filter state — survives re-renders, shared by toolbar + side menu */
const shopState = { q: '', category: '', sort: 'featured', price: '', size: '' };
const PRICE_RANGES = [
  ['', 'All prices'],
  ['under-1200', 'Under \u20B91,200'],
  ['1200-1500', '\u20B91,200 \u2013 \u20B91,500'],
  ['1500-2000', '\u20B91,500 \u2013 \u20B92,000'],
  ['above-2000', 'Above \u20B92,000'],
];
function priceInRange(paise, range) {
  if (!range) return true;
  if (range === 'under-1200') return paise < 120000;
  if (range === '1200-1500') return paise >= 120000 && paise <= 150000;
  if (range === '1500-2000') return paise > 150000 && paise <= 200000;
  if (range === 'above-2000') return paise > 200000;
  return true;
}
const SIZE_ORDER = ['XS', 'S', 'M', 'L', 'XL', 'XXL', 'XXXL'];
function availableSizes() {
  const have = new Set();
  for (const p of products) for (const v of p.variants) if (v.stock > 0) have.add(v.size);
  return [...have].sort((a, b) => sizeRank(a) - sizeRank(b) || a.localeCompare(b));
}
function shopCategories() {
  const counts = new Map();
  for (const p of products) if (p.category) counts.set(p.category, (counts.get(p.category) || 0) + 1);
  return [...counts.entries()];
}
function visibleProducts() {
  const q = shopState.q.trim().toLowerCase();
  const list = products.filter((p) =>
    (!q || (p.name + ' ' + p.category + ' ' + p.badge + ' ' + p.description).toLowerCase().includes(q))
    && (!shopState.category || p.category === shopState.category)
    && priceInRange(p.pricePaise, shopState.price)
    && (!shopState.size || p.variants.some((v) => v.size === shopState.size && v.stock > 0)));
  if (shopState.sort === 'price-low') list.sort((a, b) => a.pricePaise - b.pricePaise);
  else if (shopState.sort === 'price-high') list.sort((a, b) => b.pricePaise - a.pricePaise);
  else if (shopState.sort === 'name') list.sort((a, b) => a.name.localeCompare(b.name));
  return list;
}
function filtersActive() {
  return !!(shopState.q || shopState.category || shopState.price || shopState.size || shopState.sort !== 'featured');
}
function setShopSearch(v) { shopState.q = v; catalog(); }
function setShopCategory(v) { shopState.category = v; catalog(); }
function setShopSort(v) { shopState.sort = v; catalog(); }
function setShopPrice(v) { shopState.price = v; catalog(); }
function setShopSize(v) { shopState.size = v; catalog(); }
function clearShopFilters() {
  shopState.q = ''; shopState.category = ''; shopState.sort = 'featured';
  shopState.price = ''; shopState.size = '';
  if (page === 'shop') renderShop();
}

/* ── Side menu (hamburger drawer) ─────────────────────────────────────── */
function openMenu() {
  closeCartDrawer();
  let wrap = $('menu-drawer-wrap');
  if (!wrap) {
    wrap = document.createElement('div');
    wrap.id = 'menu-drawer-wrap';
    document.body.append(wrap);
  }
  const bagCount = bag.reduce((s, i) => s + i.quantity, 0);
  const cats = shopCategories();
  wrap.innerHTML = `<div class="drawer-backdrop" onclick="closeMenu()"></div>
  <aside class="menu-drawer" role="dialog" aria-modal="true" aria-label="Menu">
    <div class="drawer-head"><strong>URBAN<span class="menu-star">\u2733</span>THREADS</strong>
      <button class="secondary" aria-label="Close menu" onclick="closeMenu()">\u2715</button></div>
    <nav class="menu-nav" aria-label="Menu">
      <button type="button" class="menu-link ${!shopState.category ? 'active' : ''}" onclick="menuGoCategory('')">Shop All <span>${products.length}</span></button>
      <p class="menu-heading">Collections</p>
      ${cats.map(([c, n]) => `<button type="button" class="menu-link ${shopState.category === c ? 'active' : ''}" onclick="menuGoCategory('${esc(c)}')">${esc(c)} <span>${n}</span></button>`).join('')}
      <p class="menu-heading">More</p>
      <button type="button" class="menu-link" onclick="menuGoOffers()">Offers</button>
      <button type="button" class="menu-link" onclick="menuGoSearch()">Search</button>
      <button type="button" class="menu-link" onclick="closeMenu();openCartDrawer()">Bag <span>${bagCount}</span></button>
      <button type="button" class="menu-link" onclick="closeMenu();show('account')">${customer ? 'Account' : 'Login'}</button>
    </nav>
    <p class="menu-foot">Cash on Delivery available</p>
  </aside>`;
  document.body.classList.add('drawer-open');
  const closeBtn = wrap.querySelector('.drawer-head button');
  if (closeBtn) closeBtn.focus();
}
function closeMenu() {
  const wrap = $('menu-drawer-wrap');
  if (wrap) wrap.remove();
  if (!$('cart-drawer-wrap')) document.body.classList.remove('drawer-open');
}
function menuGoCategory(c) {
  shopState.category = c;
  closeMenu();
  if (page !== 'shop') show('shop');
  else renderShop();
  const drop = $('drop');
  if (drop) drop.scrollIntoView({ behavior: 'smooth' });
}
function menuGoOffers() {
  closeMenu();
  if (page !== 'shop') show('shop');
  const el = $('offers');
  if (el) el.scrollIntoView({ behavior: 'smooth' });
}
function menuGoSearch() {
  closeMenu();
  if (page !== 'shop') show('shop');
  const input = $('search');
  if (input) { input.scrollIntoView({ behavior: 'smooth', block: 'center' }); input.focus({ preventScroll: true }); }
}
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { closeMenu(); closeCartDrawer(); }
});

function renderShop() {
  const noticeHtml = live || catalogueLoading ? ''
    : catalogueFromCache
      ? '<div class="notice">Showing the saved catalogue — live products could not be refreshed right now, so ordering is paused. <button type="button" class="secondary" onclick="retryInit()">Retry</button></div>'
      : '<div class="notice">Preview catalogue — live products could not be loaded right now, so ordering is paused. <button type="button" class="secondary" onclick="retryInit()">Retry</button></div>';
  const looks = [1, 2, 3, 4, 5, 6, 7, 8];
  const ticker = settings && settings.ticker_text && !/VOID/i.test(settings.ticker_text)
    ? settings.ticker_text
    : 'NEW COLLECTION / EVERYDAY ESSENTIALS / CASH ON DELIVERY / DISCOVER YOUR STYLE /';
  $('app').innerHTML = `
  <div class="hero">
    <div class="motion-stage" aria-hidden="true">${looks.map((n, i) => `<img draggable="false" ${i ? 'loading="lazy"' : ''} src="https://fgfhkeczgkvwykiolors.supabase.co/storage/v1/object/public/product-images/look-${n}.webp" alt="" style="--i:${i}">`).join('')}</div>
    <div class="hero-copy"><small>THE COLLECTION / 001</small><h1>The <em>catalogue.</em></h1>
    <p>Everyday essentials. Considered silhouettes. Discover your next favourite fit.</p>
    <button onclick="document.getElementById('drop').scrollIntoView({behavior:'smooth'})">Explore the drop ↗</button></div>
  </div>
  <div class="ticker"><span>${esc(ticker)} ${esc(ticker)}</span></div>
  <div class="motion-strip" aria-hidden="true"><div class="motion-track">${[...looks, ...looks].map((n) => `<img draggable="false" loading="lazy" src="https://fgfhkeczgkvwykiolors.supabase.co/storage/v1/object/public/product-images/look-${n}.webp" alt="">`).join('')}</div></div>
  ${noticeHtml}
  <div class="section-head" id="drop"><h2>Shop all</h2><small>EXPLORE THE COLLECTION</small></div>
  <div class="toolbar">
    <input id="search" type="search" aria-label="Search products" placeholder="Search the catalogue" value="${esc(shopState.q)}" oninput="setShopSearch(this.value)">
    <label class="toolbar-field"><span>Collection</span>
      <select id="filter" aria-label="Filter by collection" onchange="setShopCategory(this.value)">
        <option value="" ${!shopState.category ? 'selected' : ''}>All collections</option>
        ${shopCategories().map(([c]) => `<option value="${esc(c)}" ${shopState.category === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}
      </select></label>
    <label class="toolbar-field"><span>Sort by</span>
      <select id="sort" aria-label="Sort products" onchange="setShopSort(this.value)">
        <option value="featured" ${shopState.sort === 'featured' ? 'selected' : ''}>Featured</option>
        <option value="price-low" ${shopState.sort === 'price-low' ? 'selected' : ''}>Price: Low to High</option>
        <option value="price-high" ${shopState.sort === 'price-high' ? 'selected' : ''}>Price: High to Low</option>
        <option value="name" ${shopState.sort === 'name' ? 'selected' : ''}>Name A\u2013Z</option>
      </select></label>
    <label class="toolbar-field"><span>Price</span>
      <select id="price-filter" aria-label="Filter by price" onchange="setShopPrice(this.value)">
        ${PRICE_RANGES.map(([v, label]) => `<option value="${v}" ${shopState.price === v ? 'selected' : ''}>${label}</option>`).join('')}
      </select></label>
    <label class="toolbar-field"><span>Size</span>
      <select id="size-filter" aria-label="Filter by size available" onchange="setShopSize(this.value)">
        <option value="" ${!shopState.size ? 'selected' : ''}>All sizes</option>
        ${availableSizes().map((s) => `<option value="${esc(s)}" ${shopState.size === s ? 'selected' : ''}>${/^\d+$/.test(s) ? 'Waist ' + esc(s) : esc(s)}</option>`).join('')}
      </select></label>
  </div>
  <div class="filter-meta"><span id="result-count" role="status"></span>
    <button type="button" class="secondary clear-filters ${filtersActive() ? '' : 'hidden'}" id="clear-filters" onclick="clearShopFilters()">Clear all filters</button></div>
  <div class="grid" id="catalog"${catalogueLoading && !products.length ? ' aria-busy="true" aria-label="Loading products"' : ''}></div>
  <div id="offers">${offersCardsHtml()}</div>`;
  catalog();
}


/* Display compare-at: real compare_at_paise when set; otherwise a derived
   ~35%-higher x99 figure for display only (never sent to the server). */
function compareAtDisplay(prod) {
  if (prod.compareAtPaise && prod.compareAtPaise > prod.pricePaise) return prod.compareAtPaise;
  const rupees = prod.pricePaise / 100;
  return (Math.ceil((rupees * 1.35) / 100) * 100 - 1) * 100;
}
const money2 = (paise) => '₹ ' + (Number(paise || 0) / 100).toLocaleString('en-IN', { minimumFractionDigits: Number(paise) % 100 ? 2 : 0, maximumFractionDigits: 2 });
let cardSize = {}; // productId -> selected variantId on shop grid
function defaultVariant(prod) {
  return prod.variants.find((v) => (v.size === 'M' || v.size === '30') && v.stock > 0)
    || prod.variants.find((v) => v.stock > 0) || prod.variants[0];
}
function selectCardSize(productId, variantId, el) {
  cardSize[productId] = variantId;
  const row = el.closest('.card-sizes');
  if (row) row.querySelectorAll('.size-pill').forEach((b) => b.classList.toggle('active', b.dataset.variant === variantId));
}

function productCardHtml(p) {
  const anyStock = p.variants.some((v) => v.stock > 0);
  const compare = compareAtDisplay(p);
  const savePct = compare > p.pricePaise ? Math.round((1 - p.pricePaise / compare) * 100) : 0;
  const sel = p.variants.find((v) => v.id === cardSize[p.id] && v.stock > 0) || defaultVariant(p);
  if (sel) cardSize[p.id] = sel.id;
  return `<article class="product">
  <div class="flip-wrap" onclick="showProduct('${esc(p.id)}')" title="View ${esc(p.name)}">
    <img draggable="false" class="flip-front" src="${esc(p.cardFront || p.image)}" alt="${esc(p.name)}" loading="lazy">
    ${p.cardBack ? `<img draggable="false" class="flip-back" src="${esc(p.cardBack)}" alt="${esc(p.name)} — back view" loading="lazy">` : ''}
    ${p.badge ? `<span class="card-badge">${esc(p.badge)}</span>` : ''}
    ${savePct ? `<span class="card-save">Save ${savePct}%</span>` : ''}
  </div>
  <h3 class="card-name"><button type="button" class="card-name-btn" onclick="showProduct('${esc(p.id)}')">${esc(p.name)}</button></h3>
  <div class="card-price"><strong>${money2(p.pricePaise)}</strong><span class="compare">${money2(compare)}</span></div>
  <div class="card-sizes">
    ${p.variants.map((v) => `<button type="button" data-variant="${esc(v.id)}"
      class="size-pill ${sel && v.id === sel.id ? 'active' : ''} ${v.stock <= 0 ? 'soldout' : ''}"
      ${v.stock <= 0 ? 'disabled' : ''} aria-label="Size ${esc(v.size)}${v.stock <= 0 ? ' sold out' : ''}"
      onclick="selectCardSize('${esc(p.id)}','${esc(v.id)}',this)">${esc(v.size)}</button>`).join('')}
    <button type="button" class="card-add" ${anyStock ? '' : 'disabled'}
      aria-label="Add ${esc(p.name)} to bag" onclick="addToBag('${esc(p.id)}')">+</button>
  </div></article>`;
}
function skeletonCardsHtml() {
  return Array.from({ length: 8 }, () => `<article class="product skeleton-card" aria-hidden="true">
    <div class="skeleton-block skeleton-img"></div>
    <div class="skeleton-block skeleton-line"></div>
    <div class="skeleton-block skeleton-line short"></div>
  </article>`).join('');
}
function catalog() {
  const grid = $('catalog');
  if (!grid) return;
  if (catalogueLoading && !products.length) {
    const countEl = $('result-count');
    if (countEl) countEl.textContent = 'Loading products…';
    grid.innerHTML = skeletonCardsHtml();
    return;
  }
  const list = visibleProducts();
  const count = $('result-count');
  if (count) count.textContent = list.length === products.length
    ? products.length + ' products'
    : 'Showing ' + list.length + ' of ' + products.length + ' products';
  const clear = $('clear-filters');
  if (clear) clear.classList.toggle('hidden', !filtersActive());
  grid.innerHTML = list.map(productCardHtml).join('')
    || `<div class="empty-state"><p>No products match your filters.</p>
        <button type="button" onclick="clearShopFilters()">Clear all filters</button></div>`;
}
function addToBag(productId) {
  lastOrder = null;
  const prod = products.find((x) => x.id === productId);
  const variantId = cardSize[productId] || (prod && defaultVariant(prod) && defaultVariant(prod).id);
  const qty = 1;
  const found = findVariant(variantId);
  if (!found) return;
  const line = bag.find((i) => i.variantId === variantId);
  const next = (line ? line.quantity : 0) + qty;
  if (next > found.variant.stock) { toast('Only ' + found.variant.stock + ' left in size ' + found.variant.size); return; }
  if (line) line.quantity = next;
  else bag.push({ variantId, productId, size: found.variant.size, quantity: qty });
  saveBag();
  toast('Added to your bag ✳');
  openCartDrawer();
}


/* ── Signup popup (name + mobile lead capture, once per visitor) ─────── */
function maybeShowSignupPopup() {
  if (page !== 'shop' || customer) return;
  if (localStorage.getItem('ut-signup-popup-seen')) return;
  setTimeout(() => {
    if (page !== 'shop' || $('signup-modal')) return;
    const wrap = document.createElement('div');
    wrap.id = 'signup-modal';
    wrap.className = 'modal-backdrop';
    wrap.onclick = (e) => { if (e.target === wrap) closeSignupPopup(); };
    wrap.innerHTML = `<div class="modal-card" role="dialog" aria-modal="true" aria-label="Sign up for offers">
      <button class="modal-close secondary" aria-label="Close" onclick="closeSignupPopup()">✕</button>
      <p class="modal-brand">URBAN✳THREADS</p>
      <h2>ENTER YOUR DETAILS</h2>
      <form onsubmit="submitSignupPopup(event)">
        <input name="name" required maxlength="120" placeholder="Enter Your Name" autocomplete="name" aria-label="Your name">
        <div class="phone-row"><span>IN +91</span>
          <input name="phone" required inputmode="numeric" placeholder="Enter Your Number" autocomplete="tel" aria-label="Mobile number"></div>
        <p class="error hidden" id="signup-error"></p>
        <button>SIGN UP</button>
      </form>
      <p class="modal-offers">GET EXCLUSIVE ACCESS TO SPECIAL OFFERS, LAUNCHES &amp; MORE.</p>
      <p class="muted">Offer valid for a limited time, T&amp;C applied*</p>
    </div>`;
    document.body.append(wrap);
  }, 900);
}
function closeSignupPopup() {
  localStorage.setItem('ut-signup-popup-seen', '1');
  const el = $('signup-modal');
  if (el) el.remove();
}
async function submitSignupPopup(e) {
  e.preventDefault();
  if (e.target.dataset.busy) return; e.target.dataset.busy = '1';
  const f = new FormData(e.target);
  const name = String(f.get('name') || '').trim();
  const phone = normalizePhone(f.get('phone'));
  const err = $('signup-error');
  if (!name || !/^[6-9]\d{9}$/.test(phone)) {
    err.textContent = 'Enter your name and a valid 10-digit mobile number.';
    err.classList.remove('hidden');
    delete e.target.dataset.busy;
    return;
  }
  const lead = { name, phone, source: 'signup_popup', at: new Date().toISOString() };
  localStorage.setItem('ut-lead', JSON.stringify(lead));
  localStorage.setItem('ut-checkout-mobile', phone);
  checkoutMobile = phone;
  // Save to the leads table when the migration has been run; never block
  // the visitor if the table is not there yet.
  if (config && config.supabaseUrl && config.supabaseAnonKey) {
    try {
      const leadRes = await fetch(config.supabaseUrl + '/rest/v1/leads', {
        method: 'POST',
        headers: { ...sbHeaders(), Prefer: 'return=minimal' },
        body: JSON.stringify({ name, phone, source: 'signup_popup' }),
      });
      if (!leadRes.ok) console.warn('Lead save failed', leadRes.status);
    } catch { /* lead is kept in localStorage */ }
  }
  closeSignupPopup();
  toast('You are in ✳ Offers unlocked');
}

/* ── Product detail page ──────────────────────────────────────────────── */
function productImages(prod) {
  const imgs = (prod.images && prod.images.length ? prod.images : [prod.image]).filter(Boolean);
  return imgs.length ? imgs : [prod.image];
}
function offersCardsHtml() {
  return `<h3 class="offers-title">AVAILABLE OFFERS</h3><div class="offers-row">${TIER_OFFERS.map((t) => `
    <div class="offer-card"><strong>FLAT ${money(t.offPaise)} OFF</strong>
    <span>on orders of ${money(t.thresholdPaise)} or more</span>
    <span><span class="offer-code">${esc(t.code)}</span> ⚡ Auto Applied</span></div>`).join('')}
  </div>`;
}
let pdpTab = 'description';
let pdpQty = 1;
let galleryTouchX = null;
function gallerySwipe(endX){
  if (galleryTouchX === null) return;
  const dx = endX - galleryTouchX;
  galleryTouchX = null;
  if (Math.abs(dx) > 40) galleryMove(dx < 0 ? 1 : -1);
}
/* Supplier (Unitee) garment measurements in inches, per article type.
   Cross-checked 2026-12-22 against two resellers of the same articles
   publishing identical charts (zipper hoodie incl. "XS in Black only",
   distressed hoodie, raglan waffle); sweatpants waist chart from the
   same-article listing. Rows are filtered to the product's actual sizes. */
const SIZE_CHARTS = {
  zipHoodie: { cols: ['Size', 'Chest', 'Length', 'Shoulder'], rows: [
    ['XS', 50, 24.5, 23], ['S', 52, 25.5, 24], ['M', 54, 26.5, 25],
    ['L', 56, 27.5, 26], ['XL', 58, 28, 27]] },
  distressedHoodie: { cols: ['Size', 'Chest', 'Length', 'Shoulder'], rows: [
    ['S', 45, 24, 23], ['M', 47, 25, 24], ['L', 49, 26, 25], ['XL', 51, 27, 26]] },
  waffle: { cols: ['Size', 'Chest', 'Length', 'Shoulder'], rows: [
    ['S', 44, 23.5, 23], ['M', 46, 24.5, 24], ['L', 48, 25.5, 25], ['XL', 50, 26.5, 26]] },
  raglanTee: { cols: ['Size', 'Chest', 'Length'], rows: [
    ['S', 44, 23.5], ['M', 46, 24.5], ['L', 48, 25.5], ['XL', 50, 26.5]] },
  sweatpants: { cols: ['Waist', 'Length', 'Bottom', 'Thigh'], rows: [
    ['26', 40, 11, 26], ['28', 40.5, 11.5, 27], ['30', 41, 12, 28],
    ['32', 41.5, 12.5, 29], ['34', 42, 13, 30], ['36', 42.5, 13.5, 31]] },
};
function sizeChartFor(prod) {
  const cat = ((prod && prod.category) || '').toLowerCase();
  const name = ((prod && prod.name) || '').toLowerCase();
  if (cat.includes('bottom') || cat.includes('pant') || cat.includes('jogger') || cat.includes('sweatpant')) return SIZE_CHARTS.sweatpants;
  if (cat.includes('hood')) return name.includes('distressed') ? SIZE_CHARTS.distressedHoodie : SIZE_CHARTS.zipHoodie;
  if (cat.includes('waffle')) return SIZE_CHARTS.waffle;
  if (cat.includes('raglan')) return SIZE_CHARTS.raglanTee;
  return null; // e.g. baby tees: no verified chart, guidance only
}
function sizingModalHtml(prod) {
  const have = new Set(((prod && prod.variants) || []).map((v) => v.size));
  const chart = sizeChartFor(prod);
  const rows = chart ? chart.rows.filter(([sz]) => have.has(sz)) : [];
  const isBottom = chart === SIZE_CHARTS.sweatpants;
  const guidance = !rows.length
    ? 'Fitted, cropped fit. Pick your usual size, or size up for a less fitted look.'
    : '';
  return `<div id="sizing-modal" class="modal-backdrop hidden" onclick="if(event.target===this)closeSizingChart()">
    <div class="modal-card sizing-card" role="dialog" aria-modal="true" aria-label="Sizing chart">
      <button type="button" class="modal-close secondary" aria-label="Close sizing chart" onclick="closeSizingChart()">✕</button>
      <h2>Sizing chart</h2>
      ${guidance ? `<p>${guidance}</p><p class="muted">Sizes available: ${[...have].sort((a, b) => sizeRank(a) - sizeRank(b)).join(', ')}.</p>`
        : `<p class="muted">${isBottom
            ? 'Waist sizes in inches. Elastic waistband with drawstring — pick your usual waist size; between sizes, size up for a more relaxed fit.'
            : 'Garment measurements in inches. Boxy fit — between sizes? Size up for a relaxed fit.'} Size may vary by ±1 inch.</p>
      <table class="size-table"><tr>${chart.cols.map((c) => `<th>${c}</th>`).join('')}</tr>
      ${rows.map((r) => `<tr>${r.map((cell) => `<td>${cell}</td>`).join('')}</tr>`).join('')}
      </table>`}
      </div></div>`;
}
function openSizingChart(){ const m=$('sizing-modal'); if(m){ m.classList.remove('hidden'); document.body.style.overflow='hidden'; } }
function closeSizingChart(){ const m=$('sizing-modal'); if(m) m.classList.add('hidden'); document.body.style.overflow=''; }
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  closeSizingChart();
  if ($('signup-modal')) closeSignupPopup();
  closeCartDrawer();
});
function galleryMove(dir){
  const prod = products.find((x) => x.id === currentProductId); if(!prod) return;
  const n = productImages(prod).length;
  galleryIndex = (galleryIndex + dir + n) % n; renderProduct();
}
function categoryDetails(prod){
  const c = (prod.category||'').toLowerCase();
  const gsm = ((prod.description||'').match(/(\d+)\s*GSM/i) || [])[1];
  const weight = gsm ? gsm + ' GSM' : '';
  if (c.includes('hood')) return ['Boxy, relaxed fit','Heavyweight fleece, brushed inside',weight];
  if (c.includes('baby')) return ['Fitted, cropped fit','Cotton jersey',weight];
  if (c.includes('waffle')) return ['Relaxed fit','Textured waffle knit',weight];
  if (c.includes('tee')||c.includes('t-shirt')||c.includes('raglan')) return ['Relaxed streetwear fit','Premium cotton',weight];
  if (c.includes('jacket')||c.includes('windbreaker')) return ['Relaxed layered fit','Durable outer shell with lining',weight];
  if (c.includes('bottom')||c.includes('pant')||c.includes('jogger')||c.includes('cargo')||c.includes('sweatpant')) return ['Relaxed baggy fit','Heavyweight fleece',weight];
  return ['Relaxed everyday fit','Premium blended fabric',weight];
}
function pdpTabsHtml(prod){
  const tabs=[['description','Description'],['details','Details'],['exchange','Exchange Policy']];
  let body='';
  if(pdpTab==='description') body=`<p>${esc(prod.description||'An everyday essential with a considered silhouette, made to be worn on repeat.')}</p>`;
  else if(pdpTab==='details'){ const d=categoryDetails(prod);
    body=`<ul class="pdp-detail-list"><li><strong>Fit:</strong> ${esc(d[0])}</li><li><strong>Fabric:</strong> ${esc(d[1])}</li>${d[2] ? `<li><strong>Weight:</strong> ${esc(d[2])}</li>` : ''}<li><strong>Care:</strong> Machine wash cold, inside out. Do not iron on print.</li></ul>`; }
  else body=`<p>Size not right? We offer a 7-day size exchange from delivery, subject to the item being unused, unwashed and with tags intact. Message us with your order number and the size you need, and we will arrange the swap. Exchanges are for size only; sale items may be excluded.</p>`;
  return `<div class="pdp-tabs" role="tablist">${tabs.map(([id,label])=>`<button type="button" role="tab" aria-selected="${pdpTab===id}" class="pdp-tab ${pdpTab===id?'active':''}" onclick="pdpTab='${id}';renderProduct()">${label}</button>`).join('')}</div><div class="pdp-tab-body">${body}</div>`;
}
function stickyBarHtml(prod, anyStock){
  return `<div id="pdp-sticky" class="pdp-sticky hidden">
    <img draggable="false" src="${esc(prod.image)}" alt="">
    <div class="pdp-sticky-info"><strong>${esc(prod.name)}</strong><span>${money2(prod.pricePaise)}</span></div>
    <select aria-label="Size" onchange="selectedVariantId=this.value;renderProduct()">
      ${prod.variants.map((v)=>`<option value="${esc(v.id)}" ${v.id===selectedVariantId?'selected':''} ${v.stock<=0?'disabled':''}>${esc(v.size)}${v.stock<=0?' (sold out)':''}</option>`).join('')}
    </select>
    <button ${anyStock?'':'disabled'} onclick="addFromPdp(false)">${anyStock?'Add to cart':'Sold out'}</button>
  </div>`;
}
function removeStickyBar(){ const b=$('pdp-sticky'); if(b) b.remove(); if(window.__pdpScroll){removeEventListener('scroll',window.__pdpScroll);window.__pdpScroll=null;} }
function watchStickyBar(){
  if(window.__pdpScroll) removeEventListener('scroll',window.__pdpScroll);
  window.__pdpScroll=null;
  window.__pdpScroll=()=>{
    const bar=$('pdp-sticky'), box=$('pdp-buybox');
    if(!bar||!box||page!=='product'){ if(bar) bar.classList.add('hidden'); return; }
    bar.classList.toggle('hidden', box.getBoundingClientRect().bottom > 0);
  };
  addEventListener('scroll',window.__pdpScroll,{passive:true});
  window.__pdpScroll();
}
function renderProduct() {
  const prod = products.find((x) => x.id === currentProductId);
  if (!prod) {
    $('app').innerHTML = catalogueLoading
      ? `<button class="secondary" onclick="show('shop')">← Back</button>
        <div class="pdp" aria-busy="true" aria-label="Loading product">
          <div class="skeleton-block skeleton-pdp-img" aria-hidden="true"></div>
          <div aria-hidden="true">
            <div class="skeleton-block skeleton-line"></div>
            <div class="skeleton-block skeleton-line short"></div>
            <div class="skeleton-block skeleton-line"></div>
          </div>
        </div>`
      : '<h1>Product not found</h1><button onclick="show(\'shop\')">Back to shop</button>';
    return;
  }
  if (!selectedVariantId || !prod.variants.some((v) => v.id === selectedVariantId)) {
    const dv = defaultVariant(prod); selectedVariantId = dv && dv.id;
  }
  const imgs = productImages(prod);
  if (galleryIndex >= imgs.length) galleryIndex = 0;
  const compare = compareAtDisplay(prod);
  const savePct = compare > prod.pricePaise ? Math.round((1 - prod.pricePaise / compare) * 100) : 0;
  const anyStock = prod.variants.some((v) => v.stock > 0);
  const selVar = prod.variants.find((v) => v.id === selectedVariantId);
  const related = products.filter((p) => p.id !== prod.id)
    .sort((a,b)=>((b.category===prod.category)-(a.category===prod.category))).slice(0,4);
  $('app').innerHTML = `<button class="secondary" onclick="show('shop')">← Back</button>
  <div class="pdp">
    <div class="pdp-gallery">
      <div class="pdp-stage" ontouchstart="galleryTouchX=event.changedTouches[0].clientX" ontouchend="gallerySwipe(event.changedTouches[0].clientX)">
        <img draggable="false" class="pdp-main" src="${esc(imgs[galleryIndex])}" alt="${esc(prod.name)} — view ${galleryIndex + 1} of ${imgs.length}">
        ${imgs.length>1?`<button type="button" class="gallery-arrow prev" aria-label="Previous image" onclick="galleryMove(-1)">‹</button>
        <button type="button" class="gallery-arrow next" aria-label="Next image" onclick="galleryMove(1)">›</button>`:''}
      </div>
      <div class="pdp-thumbs">${imgs.map((src, i) => `
        <button type="button" class="pdp-thumb ${i === galleryIndex ? 'active' : ''}" onclick="galleryIndex=${i};renderProduct()" aria-label="View image ${i + 1}">
          <img draggable="false" loading="lazy" src="${esc(src)}" alt=""></button>`).join('')}
      </div>
      ${imgs.length === 1 ? '<p class="muted">More angles coming soon.</p>' : ''}
    </div>
    <div class="pdp-info" id="pdp-buybox">
      <small class="muted">${esc(prod.category)}${prod.badge ? ' · ' + esc(prod.badge) : ''}</small>
      <h1>${esc(prod.name)}</h1>
      <p class="pdp-price"><strong>${money2(prod.pricePaise)}</strong>
        <span class="compare">${money2(compare)}</span>
        ${savePct ? `<span class="save-badge">Save ${savePct}%</span>` : ''}</p>
      <p class="muted pdp-tax">Inclusive of all taxes</p>
      ${offersCardsHtml()}
      <div class="size-head"><h3>${selVar && /^\d+$/.test(selVar.size) ? 'Waist - ' + esc(selVar.size) + '"' : 'Size - ' + esc(selVar ? selVar.size : '')}</h3>
        <button type="button" class="sizing-btn" onclick="openSizingChart()">📏 Sizing chart</button></div>
      ${/baby|bottom|pant|jogger|sweatpant/i.test(prod.category) ? '' : '<p class="muted">Model is 5\'8" (172 cm), 70 kg, wearing M size.</p>'}
      <div class="size-row">${prod.variants.map((v) => `
        <button type="button" class="size-pill pdp-size ${v.id === selectedVariantId ? 'active' : ''} ${v.stock <= 0 ? 'soldout' : ''}" aria-pressed="${v.id === selectedVariantId}"
          ${v.stock <= 0 ? 'disabled' : ''} onclick="selectedVariantId='${esc(v.id)}';renderProduct()">${esc(v.size)}</button>`).join('')}
      </div>
      <p class="stock-note">${selVar && selVar.stock > 0 && selVar.stock <= 5 ? 'Only ' + selVar.stock + ' left in this size' : ''}</p>
      <label class="pdp-qty-row">Quantity <input class="qty" id="pdp-qty" type="number" min="1" max="20" value="${pdpQty}" onchange="pdpQty=Math.max(1,Math.min(20,Number(this.value)||1))"></label>
      <div class="pdp-actions">
        <button class="pdp-add" ${anyStock ? '' : 'disabled'} onclick="addFromPdp(false)">${anyStock ? 'ADD TO CART' : 'SOLD OUT'}</button>
        <button class="secondary" ${anyStock ? '' : 'disabled'} onclick="addFromPdp(true)">BUY NOW</button>
      </div>
      <p class="muted">Cash on delivery available${razorpayEnabled() ? ' · Pay Online (UPI / cards)' : ''}.</p>
      ${pdpTabsHtml(prod)}
    </div>
  </div>
  ${related.length?`<section class="related"><h2>You may also like</h2><div class="grid related-grid">${related.map(productCardHtml).join('')}</div></section>`:''}
  ${sizingModalHtml(prod)}
  ${stickyBarHtml(prod, anyStock)}`;
  watchStickyBar();
}
function addFromPdp(buyNow) {
  const found = findVariant(selectedVariantId);
  if (!found || found.variant.stock <= 0) { toast('Pick an in-stock size'); return; }
  const qty = Math.max(1, Math.min(20, found.variant.stock, Math.floor(Number(($('pdp-qty') || {}).value)) || 1));
  lastOrder = null;
  const line = bag.find((i) => i.variantId === selectedVariantId);
  const next = (line ? line.quantity : 0) + qty;
  if (next > found.variant.stock) { toast('Only ' + found.variant.stock + ' left in size ' + found.variant.size); return; }
  if (line) line.quantity = next;
  else bag.push({ variantId: selectedVariantId, productId: found.product.id, size: found.variant.size, quantity: qty });
  saveBag();
  if (buyNow) show('cart');
  else { toast('Added to your bag ✳'); openCartDrawer(); }
}

/* ── Cart drawer ──────────────────────────────────────────────────────── */
function tierProgressHtml(t) {
  if (!t.subtotal) return '';
  const maxThreshold = TIER_OFFERS[TIER_OFFERS.length - 1].thresholdPaise;
  const pct = Math.min(100, Math.round(t.subtotal / maxThreshold * 100));
  const headline = t.tier.next
    ? (t.tier.applied
      ? `FLAT ${money(t.tier.applied.offPaise)} OFF unlocked · ${money(t.tier.awayPaise)} away from FLAT ${money(t.tier.next.offPaise)} OFF!`
      : `You're ${money(t.tier.awayPaise)} away from FLAT ${money(t.tier.next.offPaise)} OFF!`)
    : `🎉 FLAT ${money(t.tier.applied.offPaise)} OFF unlocked!`;
  return `<div class="tier-progress"><strong>${headline}</strong>
    <div class="tier-bar"><div class="tier-fill" style="width:${pct}%"></div>
      ${TIER_OFFERS.map((tier) => `<span class="tier-dot ${t.subtotal >= tier.thresholdPaise ? 'hit' : ''}" style="left:${Math.round(tier.thresholdPaise / maxThreshold * 100)}%"></span>`).join('')}
    </div>
    <div class="tier-labels">${TIER_OFFERS.map((tier) => `<span>${money(tier.offPaise)} OFF<br><small>${money(tier.thresholdPaise)}+</small></span>`).join('')}</div>
  </div>`;
}
function openCartDrawer() {
  let wrap = $('cart-drawer-wrap');
  if (!wrap) {
    wrap = document.createElement('div');
    wrap.id = 'cart-drawer-wrap';
    document.body.append(wrap);
  }
  const lines = bagLines();
  const t = totals(localStorage.getItem('ut-promo') || '');
  const savings = lines.reduce((s, i) => s + Math.max(0, (i.product.compareAtPaise || i.product.pricePaise) - i.product.pricePaise) * i.quantity, 0);
  wrap.innerHTML = `<div class="drawer-backdrop" onclick="closeCartDrawer()"></div>
  <aside class="cart-drawer" role="dialog" aria-label="Your cart">
    <div class="drawer-head"><strong>Cart · ${lines.reduce((s, i) => s + i.quantity, 0)} items</strong>
      <button class="secondary" aria-label="Close cart" onclick="closeCartDrawer()">✕</button></div>
    ${tierProgressHtml(t)}
    <div class="drawer-lines">${lines.map((i) => `<div class="bag-line"><img draggable="false" src="${esc(i.product.image)}" alt="">
      <div class="grow"><strong>${esc(i.product.name)}</strong>
        <div class="muted">Size ${esc(i.variant.size)} · ${money(i.product.pricePaise)} each</div>
        <div><button class="secondary qtybtn" aria-label="Decrease quantity" onclick="drawerQty('${esc(i.variantId)}',-1)">−</button>
        <span>${i.quantity}</span>
        <button class="secondary qtybtn" aria-label="Increase quantity" onclick="drawerQty('${esc(i.variantId)}',1)">+</button></div></div>
      <div><strong>${money(i.product.pricePaise * i.quantity)}</strong>
        ${i.product.compareAtPaise ? `<div class="compare">${money(i.product.compareAtPaise * i.quantity)}</div>` : ''}
        <button class="secondary" onclick="drawerRemove('${esc(i.variantId)}')">REMOVE</button></div>
    </div>`).join('') || '<p>Your bag is empty.</p>'}</div>
    ${lines.length ? `<div class="totals">
      ${savings ? `<div><span>Savings</span><span>−${money(savings)}</span></div>` : ''}
      ${t.tierDiscount ? `<div><span>Discounts: ${esc(t.tier.applied.code)} auto-applied</span><span>−${money(t.tierDiscount)}</span></div>` : ''}
    ${t.discount ? `<div><span>Promo discount</span><span>−${money(t.discount)}</span></div>` : ''}
      <div><span>Shipping</span><span>${t.shipping ? money(t.shipping) : 'Free'}</span></div>
      <div class="grand"><span>Total</span><span>${money(t.total)}</span></div>
    </div>
    <button class="drawer-buy" onclick="show('cart')">BUY NOW &gt;</button>
    <button class="secondary drawer-buy" onclick="closeCartDrawer()">Continue shopping</button>` : ''}
  </aside>`;
  document.body.classList.add('drawer-open');
}
function closeCartDrawer() {
  const wrap = $('cart-drawer-wrap');
  if (wrap) wrap.remove();
  document.body.classList.remove('drawer-open');
}
function drawerQty(variantId, delta) { changeQty(variantId, delta); openCartDrawer(); if (page === 'cart') renderBag(); }
function drawerRemove(variantId) { removeLine(variantId); openCartDrawer(); if (page === 'cart') renderBag(); }

/* ── Bag + checkout (COD, plus Pay Online when the server enables it) ─── */
function razorpayEnabled() {
  return live && !!config && config.razorpayEnabled === true;
}
function bagLines() {
  return bag.map((i) => ({ ...i, ...findVariant(i.variantId) })).filter((i) => i.product);
}
// Tier offers, auto-applied (also honoured server-side in create_order —
// see supabase/migrations/20261220_storefront_offers.sql).
const TIER_OFFERS = [
  { thresholdPaise: 259900, offPaise: 15000, code: 'LEVEL1' },
  { thresholdPaise: 359900, offPaise: 30000, code: 'LEVEL2' },
  { thresholdPaise: 459900, offPaise: 55000, code: 'LEVEL3' },
];
function tierOffer(subtotal) {
  let best = null;
  for (const tier of TIER_OFFERS) if (subtotal >= tier.thresholdPaise) best = tier;
  const next = TIER_OFFERS.find((tier) => subtotal < tier.thresholdPaise) || null;
  return { applied: best, next, awayPaise: next ? next.thresholdPaise - subtotal : 0 };
}
function totals(promoCode) {
  const subtotal = bagLines().reduce((s, i) => s + i.product.pricePaise * i.quantity, 0);
  const tier = tierOffer(subtotal);
  const tierDiscount = tier.applied ? Math.min(tier.applied.offPaise, subtotal) : 0;
  let discount = 0;
  const code = promoCode ? promoCode.trim().toUpperCase() : '';
  // Spin codes are unique single-use codes issued by the server; their
  // value is previewed from the server validation cached in ut-promo-meta
  // (see validatePromoCode). No usable promo code lives in this file.
  const meta = load('ut-promo-meta', null);
  const metaOk = !!(code && meta && meta.code === code && meta.valid);
  const freeShipping = metaOk && meta.free_shipping === true;
  if (metaOk && meta.percent) {
    discount = Math.floor(subtotal * meta.percent / 100);
  } else if (settings && code && code === String(settings.promo_code || '').toUpperCase()) {
    discount = Math.floor(subtotal * (settings.promo_percent || 0) / 100);
  }
  const threshold = (settings && settings.free_shipping_threshold_paise) ?? 199900;
  const fee = (settings && settings.shipping_fee_paise) ?? 9900;
  const shipping = subtotal === 0 || freeShipping || subtotal - discount - tierDiscount >= threshold ? 0 : fee;
  const cappedDiscount = Math.min(discount, Math.max(0, subtotal - tierDiscount));
  const promoApplied = cappedDiscount > 0 || freeShipping;
  return { subtotal, discount: cappedDiscount, tierDiscount, tier, shipping,
    promoCode: code, promoApplied,
    promoInvalid: !!code && !promoApplied && !!(meta && meta.code === code && meta.valid === false),
    total: subtotal - cappedDiscount - tierDiscount + shipping };
}

function renderBag() {
  if (lastOrder) {
    const paidOnline = lastOrder.payment_method === 'razorpay' && lastOrder.payment_status === 'paid';
    $('app').innerHTML = `<div class="success"><h2>${paidOnline ? 'Payment successful ✳' : 'Order placed ✳'}</h2>
      <p>Your order number is <strong>${esc(lastOrder.order_number)}</strong>.</p>
      <p>${paidOnline ? 'Total paid online' : 'Total to pay on delivery'}: <strong>${money(lastOrder.total_paise)}</strong></p>
      ${(lastOrder.items || []).length ? `<p class="muted">${lastOrder.items.map((i) => esc(i.name) + ' (' + esc(i.size) + ') × ' + i.quantity).join(', ')}</p>` : ''}
      ${lastOrder.promoNotApplied ? '<p class="error">Note: your promo code was not applied to this order.</p>' : ''}
      <p class="muted">Keep your phone handy — we may call to confirm before dispatch.</p>
      <button onclick="lastOrder=null;show('shop')">Continue shopping</button></div>`;
    return;
  }
  const lines = bagLines();
  const t = totals($('promo') ? $('promo').value : (localStorage.getItem('ut-promo') || ''));
  $('app').innerHTML = `<h1>Your bag</h1>
  ${lines.length ? tierProgressHtml(t) : ''}
  ${lines.map((i) => `<div class="bag-line"><img draggable="false" src="${esc(i.product.image)}" alt="">
    <div class="grow"><strong>${esc(i.product.name)}</strong><div class="muted">Size ${esc(i.variant.size)} · ${money(i.product.pricePaise)} each</div></div>
    <button class="secondary qtybtn" aria-label="Decrease quantity" onclick="changeQty('${esc(i.variantId)}',-1)">−</button>
    <span>${i.quantity}</span>
    <button class="secondary qtybtn" aria-label="Increase quantity" onclick="changeQty('${esc(i.variantId)}',1)">+</button>
    <strong>${money(i.product.pricePaise * i.quantity)}</strong>
    <button class="secondary" onclick="removeLine('${esc(i.variantId)}')">Remove</button></div>`).join('') || '<p>Your bag is empty.</p>'}
  ${lines.length ? `
  <div class="totals">
    <div><span>Subtotal</span><span>${money(t.subtotal)}</span></div>
    ${t.tierDiscount ? `<div><span>Offer ${esc(t.tier.applied.code)} auto-applied</span><span>−${money(t.tierDiscount)}</span></div>` : ''}
    ${t.discount ? `<div><span>Promo discount</span><span>−${money(t.discount)}</span></div>` : ''}
    <div><span>Shipping</span><span>${t.shipping ? money(t.shipping) : 'Free'}</span></div>
    <div class="grand"><span>${razorpayEnabled() ? 'Total' : 'Pay on delivery'}</span><span>${money(t.total)}</span></div>
    <p class="muted">Final total is confirmed by the store when you place the order.</p>
  </div>
  ${checkoutMobileConfirmed ? '' : `
  <form id="mobile-step" onsubmit="confirmCheckoutMobile(event)">
    <h2 style="margin-top:0">Enter mobile number</h2>
    <p class="muted">Provide your mobile number to continue</p>
    <label>Mobile number
      <span class="phone-row"><span>🇮🇳 +91</span>
      <input name="mobile" required inputmode="numeric" autocomplete="tel"
        placeholder="10-digit mobile number" value="${esc(checkoutMobile)}"></span></label>
    <p class="error hidden" id="mobile-error"></p>
    <button>Continue</button>
    <p class="muted">No OTP needed right now — we use this number to confirm your order.</p>
  </form>`}
  <form id="checkout" onsubmit="checkout(event)" class="${checkoutMobileConfirmed ? '' : 'hidden'}">
    <h2 style="margin-top:0">${razorpayEnabled() ? 'Checkout' : 'Cash on delivery'}</h2>
    ${razorpayEnabled() ? `
    <label class="checkrow"><input type="radio" name="payment_method" value="cod" checked onchange="paymentMethodChanged()"> Cash on delivery</label>
    <label class="checkrow"><input type="radio" name="payment_method" value="razorpay" onchange="paymentMethodChanged()"> Pay Online (UPI / cards)</label>` : ''}
    ${customer ? `<p class="muted">Signed in as ${esc(customer.user.email)} — this order will appear in My orders.</p>`
      : '<p class="muted">Have an account? <a href="#account" onclick="show(\'account\');return false">Log in</a> to track this order.</p>'}
    <label>Full name<input name="name" required maxlength="120" autocomplete="name" value="${esc(customer ? customer.user.name || '' : (load('ut-lead', {}) || {}).name || '')}"></label>
    <label>Mobile number (10-digit)<input name="phone" required inputmode="numeric" autocomplete="tel" placeholder="98765 43210" value="${esc(checkoutMobile)}"></label>
    <p class="muted">Ordering for ${esc(checkoutMobile)} · <a href="#cart" onclick="checkoutMobileConfirmed=false;renderBag();return false">Change number</a></p>
    <label>Email (${customer ? 'your account email' : 'optional'})<input name="email" type="email" autocomplete="email" value="${esc(customer ? customer.user.email : '')}" ${customer ? 'readonly' : ''}></label>
    <label>Delivery address<textarea name="address" required maxlength="300" autocomplete="street-address"></textarea></label>
    <label>City<input name="city" required maxlength="80" autocomplete="address-level2"></label>
    <label>State (optional)<input name="state" maxlength="80" autocomplete="address-level1"></label>
    <label>PIN code (6-digit)<input name="pincode" required inputmode="numeric" maxlength="6" autocomplete="postal-code"></label>
    <label>Promo code (optional)<input id="promo" name="promo" value="${esc(localStorage.getItem('ut-promo') || '')}" oninput="renderBagKeepForm()"></label>
    ${t.promoApplied ? `<p class="muted">Promo ${esc(t.promoCode)} applied ✓</p>` : ''}
    ${t.promoInvalid ? `<p class="error">Promo code ${esc(t.promoCode)} is not valid.</p>` : ''}
    <p class="error hidden" id="checkout-error"></p>
    <button id="place-order" ${live ? '' : 'disabled'}>${live ? 'Place COD order' : 'Ordering paused — preview catalogue'}</button>
  </form>` : ''}`;
}
function confirmCheckoutMobile(e) {
  e.preventDefault();
  const phone = normalizePhone(new FormData(e.target).get('mobile'));
  const err = $('mobile-error');
  if (!/^[6-9]\d{9}$/.test(phone)) {
    err.textContent = 'Enter a valid 10-digit Indian mobile number.';
    err.classList.remove('hidden');
    return;
  }
  checkoutMobile = phone;
  checkoutMobileConfirmed = true;
  localStorage.setItem('ut-checkout-mobile', phone);
  renderBag();
}
// Re-render totals when promo changes without wiping typed form fields.
let promoValidateTimer = null;
function validatePromoCode(code) {
  clearTimeout(promoValidateTimer);
  if (!code) { localStorage.removeItem('ut-promo-meta'); return; }
  promoValidateTimer = setTimeout(async () => {
    try {
      const r = await fetch('/api/promo/validate', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code }),
      });
      const data = await r.json().catch(() => ({}));
      if ((localStorage.getItem('ut-promo') || '') !== code) return;
      localStorage.setItem('ut-promo-meta', JSON.stringify({
        code, valid: data.valid === true,
        percent: data.percent || 0, free_shipping: data.free_shipping === true,
      }));
      if (page === 'cart') renderBagKeepForm();
    } catch { /* preview only — server still decides at order time */ }
  }, 450);
}
function renderBagKeepForm() {
  const promoEl = $('promo');
  if (promoEl) {
    const code = promoEl.value.trim().toUpperCase();
    localStorage.setItem('ut-promo', code);
    const meta = load('ut-promo-meta', null);
    if (!meta || meta.code !== code) validatePromoCode(code);
  }
  const form = $('checkout');
  const values = form ? Object.fromEntries(new FormData(form)) : {};
  renderBag();
  const next = $('checkout');
  if (next) for (const [k, v] of Object.entries(values)) if (next.elements[k]) next.elements[k].value = v;
  const promo = $('promo');
  if (promo && document.activeElement && document.activeElement.id === 'promo') {
    promo.focus(); promo.setSelectionRange(promo.value.length, promo.value.length);
  }
}
function changeQty(variantId, delta) {
  const line = bag.find((i) => i.variantId === variantId);
  const found = findVariant(variantId);
  if (!line || !found) return;
  line.quantity += delta;
  const cap = Math.min(20, found.variant.stock);
  if (line.quantity > cap) { line.quantity = cap; toast('Only ' + cap + ' allowed for that size'); }
  if (line.quantity < 1) bag = bag.filter((i) => i.variantId !== variantId);
  saveBag(); if (page === 'cart') renderBagKeepForm();
}
function removeLine(variantId) { bag = bag.filter((i) => i.variantId !== variantId); saveBag(); if (page === 'cart') renderBagKeepForm(); }

function orderButtonLabel(method) {
  return method === 'razorpay' ? 'Pay Online' : 'Place COD order';
}
function paymentMethodChanged() {
  const selected = document.querySelector('input[name="payment_method"]:checked');
  const btn = $('place-order');
  if (btn && live) btn.textContent = orderButtonLabel(selected ? selected.value : 'cod');
}

let razorpayScriptPromise = null;
function loadRazorpayCheckout() {
  if (window.Razorpay) return Promise.resolve();
  if (!razorpayScriptPromise) {
    razorpayScriptPromise = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = 'https://checkout.razorpay.com/v1/checkout.js';
      script.onload = () => (window.Razorpay ? resolve() : reject(new Error('Online payment could not be loaded. Please try again or choose Cash on delivery.')));
      script.onerror = () => reject(new Error('Online payment could not be loaded. Please try again or choose Cash on delivery.'));
      document.head.append(script);
    }).catch((ex) => { razorpayScriptPromise = null; throw ex; });
  }
  return razorpayScriptPromise;
}

let placingOrder = false;
async function checkout(e) {
  e.preventDefault();
  if (placingOrder) return;
  const f = new FormData(e.target);
  const phone = normalizePhone(f.get('phone'));
  const pincode = String(f.get('pincode')).trim();
  const err = $('checkout-error');
  const fail = (msg) => { err.textContent = msg; err.classList.remove('hidden'); };
  if (!String(f.get('name') || '').trim()) return fail('Enter your full name.');
  if (!/^[6-9]\d{9}$/.test(phone)) return fail('Enter a valid 10-digit Indian mobile number.');
  const emailVal = String(f.get('email') || '').trim();
  if (emailVal && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailVal)) return fail('Enter a valid email address, or leave it blank.');
  if (!String(f.get('address') || '').trim()) return fail('Enter your delivery address.');
  if (!String(f.get('city') || '').trim()) return fail('Enter your city.');
  if (!/^[1-9]\d{5}$/.test(pincode)) return fail('Enter a valid 6-digit PIN code.');
  // Pay Online is honoured only when the server says it is configured.
  const method = razorpayEnabled() && f.get('payment_method') === 'razorpay' ? 'razorpay' : 'cod';
  const buyer = {
    name: String(f.get('name')).trim(), phone,
    email: String(f.get('email') || '').trim(),
    address_line: String(f.get('address')).trim(),
    city: String(f.get('city')).trim(), state: String(f.get('state') || '').trim(),
    pincode,
  };
  const btn = $('place-order');
  const orderedItems = bagLines().map((i) => ({ name: i.product.name, size: i.variant.size, quantity: i.quantity }));
  const orderedVariantIds = new Set(bag.map((i) => i.variantId));
  const enteredPromo = String(f.get('promo') || '').trim().toUpperCase();
  const finishOrder = () => {
    bag = bag.filter((i) => !orderedVariantIds.has(i.variantId));
    localStorage.removeItem('ut-promo');
    localStorage.removeItem('ut-promo-meta');
    customerOrders = null;
    saveBag();
  };
  const resetButton = () => { placingOrder = false; btn.disabled = false; btn.textContent = orderButtonLabel(method); };
  placingOrder = true;
  btn.disabled = true;
  btn.textContent = method === 'razorpay' ? 'Starting payment…' : 'Placing order…';
  err.classList.add('hidden');
  try {
    // Load the payment script before creating the order, so a script
    // failure never reserves stock or leaves a pending order behind.
    if (method === 'razorpay') await loadRazorpayCheckout();
    if (customer) await refreshCustomer();
    const r = await fetch('/api/orders', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        // Lets the server link the order to the signed-in account.
        ...(customer ? { Authorization: 'Bearer ' + customer.access_token } : {}),
      },
      body: JSON.stringify({
        payment_method: method === 'razorpay' ? 'razorpay' : 'cod',
        promo_code: String(f.get('promo') || '').trim(),
        customer: buyer,
        items: bag.map((i) => ({ variant_id: i.variantId, quantity: i.quantity })),
      }),
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data.error || 'Could not place your order. Please try again.');
    if (method === 'cod') {
      lastOrder = { ...data, items: orderedItems,
        promoNotApplied: !!enteredPromo && data.promo_applied !== true };
      placingOrder = false;
      finishOrder();
      renderBag(); window.scrollTo(0, 0);
      return;
    }
    if (!data.razorpay_key_id || !data.razorpay_order_id || !data.total_paise) {
      throw new Error('Could not start online payment. Please try again or choose Cash on delivery.');
    }
    let settled = false;
    const rzp = new window.Razorpay({
      key: data.razorpay_key_id,
      amount: data.total_paise,
      currency: 'INR',
      order_id: data.razorpay_order_id,
      prefill: { name: buyer.name, contact: buyer.phone, email: buyer.email },
      modal: {
        ondismiss: () => {
          if (settled) return;
          settled = true;
          fail('Payment was cancelled. Your bag is unchanged — try again or choose Cash on delivery.');
          resetButton();
        },
      },
      handler: async (response) => {
        settled = true;
        btn.textContent = 'Verifying payment…';
        try {
          const vr = await fetch('/api/razorpay/verify', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              razorpay_order_id: response.razorpay_order_id,
              razorpay_payment_id: response.razorpay_payment_id,
              razorpay_signature: response.razorpay_signature,
            }),
          });
          const verified = await vr.json().catch(() => ({}));
          if (!vr.ok || !verified.ok) throw new Error(verified.error || 'Payment verification failed.');
          lastOrder = {
            ...data,
            items: orderedItems,
            order_number: verified.order_number || data.order_number,
            payment_method: 'razorpay',
            payment_status: 'paid',
          };
          finishOrder();
          renderBag(); window.scrollTo(0, 0);
        } catch (ex) {
          fail('Payment could not be verified (' + ex.message + '). If money was deducted, contact us with order ' + data.order_number + ' before paying again.');
          resetButton();
        }
      },
    });
    rzp.on('payment.failed', (response) => {
      if (settled) return;
      settled = true;
      const description = response && response.error && response.error.description;
      fail('Payment failed' + (description ? ': ' + description : '') + '. Your bag is unchanged — try again or choose Cash on delivery.');
      resetButton();
    });
    rzp.open();
  } catch (ex) {
    fail(ex.message);
    resetButton();
  }
}

/* ── Customer account (Supabase Auth, email + password) ───────────────── */
function authHeaders(jwt) {
  return { apikey: config.supabaseAnonKey, Authorization: 'Bearer ' + (jwt || config.supabaseAnonKey), 'Content-Type': 'application/json' };
}
async function authPost(path, body, jwt) {
  const r = await fetchWithTimeout(config.supabaseUrl + path, { method: 'POST', headers: authHeaders(jwt), body: JSON.stringify(body) }, 8000);
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error_description || data.msg || data.message || 'Something went wrong. Please try again.');
  return data;
}
function setCustomerFromAuth(data) {
  customer = {
    access_token: data.access_token,
    refresh_token: data.refresh_token,
    expires_at: Date.now() + (Number(data.expires_in) || 3600) * 1000,
    user: {
      id: data.user && data.user.id,
      email: (data.user && data.user.email) || '',
      name: (data.user && data.user.user_metadata && data.user.user_metadata.full_name) || '',
    },
  };
  customerOrders = null;
  saveCustomer();
}
// Keep the session alive across visits; clears it if the refresh fails.
async function refreshCustomer() {
  if (!customer || !config) return;
  try {
    if (customer.expires_at && Date.now() < customer.expires_at - 60000 && customer.user.id) return;
    if (customer.refresh_token) {
      const data = await authPost('/auth/v1/token?grant_type=refresh_token', { refresh_token: customer.refresh_token });
      setCustomerFromAuth(data);
    }
    if (customer && !customer.user.id) {
      const r = await fetchWithTimeout(config.supabaseUrl + '/auth/v1/user', { headers: authHeaders(customer.access_token) }, 8000);
      if (r.status === 401 || r.status === 403) throw new Error('auth-expired');
      if (!r.ok) return; // transient failure: keep the session
      const user = await r.json();
      customer.user = { id: user.id, email: user.email || '', name: (user.user_metadata && user.user_metadata.full_name) || '' };
      saveCustomer();
    }
    // Link any past guest orders placed with this confirmed email.
    try { await sbSend('POST', '/rest/v1/rpc/claim_my_orders', {}, customer.access_token); } catch { /* migration not run yet */ }
  } catch (ex) {
    // Only an explicit auth rejection ends the session; a network blip must not.
    if (ex && (ex.message === 'auth-expired' || /invalid|expired|revoked/i.test(ex.message || ''))) {
      customer = null; customerOrders = null; saveCustomer();
    }
  }
}
async function claimGuestOrders() {
  if (!customer) return;
  try { await sbSend('POST', '/rest/v1/rpc/claim_my_orders', {}, customer.access_token); } catch { /* migration not run yet */ }
}

function renderAccount() {
  if (!config || !config.supabaseUrl || !config.supabaseAnonKey) {
    $('app').innerHTML = '<h1>Account</h1><div class="notice">Accounts are unavailable until the store is connected.</div>';
    return;
  }
  if (recoveryToken) {
    $('app').innerHTML = `<h1>Set a new password</h1>
    <form onsubmit="setCustomerPassword(event)">
      <label>New password<input id="new-password" type="password" required minlength="8" autocomplete="new-password"></label>
      <p class="error hidden" id="account-error"></p>
      <button>Set password</button>
    </form>`;
    return;
  }
  if (!customer) {
    const signup = authMode === 'signup';
    $('app').innerHTML = `<h1>${signup ? 'Create account' : 'Log in'}</h1>
    <p class="muted">Track your orders and check out faster. Guest checkout still works without an account.</p>
    <form onsubmit="${signup ? 'customerSignup' : 'customerLogin'}(event)">
      ${signup ? '<label>Full name<input name="name" required maxlength="120" autocomplete="name"></label>' : ''}
      <label>Email<input name="email" type="email" required autocomplete="email"></label>
      <label>Password<input name="password" type="password" required ${signup ? 'minlength="8"' : ''} autocomplete="${signup ? 'new-password' : 'current-password'}"></label>
      <p class="error hidden" id="account-error"></p>
      <p class="muted hidden" id="account-note"></p>
      <button>${signup ? 'Create account' : 'Log in'}</button>
    </form>
    <p>${signup
      ? 'Already have an account? <a href="#account" onclick="authMode=\'login\';renderAccount();return false">Log in</a>'
      : 'New here? <a href="#account" onclick="authMode=\'signup\';renderAccount();return false">Create an account</a> · <a href="#account" onclick="customerForgot();return false">Forgot password?</a>'}</p>
    ${wheelHtml()}`;
    return;
  }
  $('app').innerHTML = `<h1>My account</h1>
  <p>Signed in as <strong>${esc(customer.user.name || customer.user.email)}</strong>
  ${customer.user.name ? '<span class="muted">(' + esc(customer.user.email) + ')</span>' : ''}
  · <button class="secondary" onclick="customerLogout()">Log out</button></p>
  <h2>My orders</h2>
  <div id="my-orders">${customerOrders === null ? '<p class="muted">Loading your orders…</p>' : myOrdersHtml()}</div>
  ${wheelHtml()}`;
  if (customerOrders === null) loadMyOrders();
}
function myOrdersHtml() {
  if (!customerOrders.length) {
    return '<p class="muted">No orders yet on this account. Orders you place while signed in will show up here.</p><button onclick="show(\'shop\')">Start shopping</button>';
  }
  return customerOrders.map((o) => `<div class="order-card">
    <span class="badge">${esc(o.order_number)}</span> <strong>${money(o.total_paise)}</strong>
    · ${esc(String(o.payment_method || '').toUpperCase())} / ${esc(o.payment_status || '')} · <strong>${esc(o.status || '')}</strong>
    <div class="muted">${(o.order_items || []).map((i) => esc(i.product_name) + ' (' + esc(i.size) + ') × ' + esc(i.quantity)).join(', ')}</div>
    <div class="muted">${esc(o.address_line)}, ${esc(o.city)}${o.state ? ', ' + esc(o.state) : ''} — ${esc(o.pincode)}</div>
    <div class="muted">${new Date(o.created_at).toLocaleString('en-IN')}</div>
  </div>`).join('');
}
async function loadMyOrders() {
  try {
    await refreshCustomer();
    if (!customer) { renderAccount(); return; }
    customerOrders = await sbGet(
      '/rest/v1/orders?select=*,order_items(*)&customer_user_id=eq.' + customer.user.id + '&order=created_at.desc&limit=50',
      customer.access_token);
  } catch {
    customerOrders = [];
    const el2 = $('my-orders');
    if (el2 && page === 'account') {
      el2.innerHTML = '<p class="error">Could not load your orders right now.</p><button class="secondary" onclick="customerOrders=null;renderAccount()">Try again</button>';
      return;
    }
  }
  const el = $('my-orders');
  if (el && page === 'account') el.innerHTML = myOrdersHtml();
}
function accountFail(msg) {
  const err = $('account-error');
  if (err) { err.textContent = msg; err.classList.remove('hidden'); }
  else toast(msg);
}
async function customerSignup(e) {
  e.preventDefault();
  if (e.target.dataset.busy) return; e.target.dataset.busy = '1';
  const f = new FormData(e.target);
  try {
    const data = await authPost('/auth/v1/signup', {
      email: String(f.get('email')).trim(),
      password: String(f.get('password')),
      data: { full_name: String(f.get('name') || '').trim() },
    });
    if (data.access_token) {
      setCustomerFromAuth(data);
      toast('Welcome to Urban Threads ✳');
      renderAccount();
    } else {
      // Email confirmation is on: no session until the link is clicked.
      authMode = 'login'; renderAccount();
      const note = $('account-note');
      if (note) { note.textContent = 'Account created — check your email and click the confirmation link, then log in.'; note.classList.remove('hidden'); }
    }
  } catch (ex) { accountFail(ex.message); }
  delete e.target.dataset.busy;
}
async function customerLogin(e) {
  e.preventDefault();
  if (e.target.dataset.busy) return; e.target.dataset.busy = '1';
  const f = new FormData(e.target);
  try {
    const data = await authPost('/auth/v1/token?grant_type=password', {
      email: String(f.get('email')).trim(),
      password: String(f.get('password')),
    });
    if (!data.access_token) throw new Error('Login failed. Check email and password.');
    setCustomerFromAuth(data);
    await claimGuestOrders();
    toast('Welcome back ✳');
    renderAccount();
  } catch (ex) { accountFail(ex.message); }
  delete e.target.dataset.busy;
}
async function customerForgot() {
  const email = prompt('Enter your account email for a password-reset link:');
  if (!email) return;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) { toast('Enter a valid email address.'); return; }
  try {
    await authPost('/auth/v1/recover?redirect_to=' + encodeURIComponent(location.origin + location.pathname),
      { email: email.trim() });
    toast('If that email has an account, a reset link is on its way.');
  } catch (ex) { toast(ex.message); }
}
async function setCustomerPassword(e) {
  e.preventDefault();
  if (e.target.dataset.busy) return; e.target.dataset.busy = '1';
  try {
    await sbSend('PUT', '/auth/v1/user', { password: $('new-password').value }, recoveryToken);
    recoveryToken = null;
    toast('Password set — now log in');
    authMode = 'login';
    renderAccount();
  } catch (ex) { accountFail(ex.message); }
  delete e.target.dataset.busy;
}
async function customerLogout() {
  const token = customer && customer.access_token;
  customer = null; customerOrders = null; saveCustomer();
  if (token) { try { await authPost('/auth/v1/logout', {}, token); } catch { /* already signed out locally */ } }
  toast('Logged out');
  show('shop');
}

/* ── Spin the wheel (server-side, one spin per account) ───────────────── */
// Segment order must match segment_index in the spin_wheel RPC. The server
// picks the prize and issues a unique single-use code; this file contains
// no usable promo code.
const SPIN_SEGMENTS = [
  { label: 'Free Delivery', color: '#171717', text: '#fff' },
  { label: '10% OFF', color: '#e9e7e1', text: '#171717' },
  { label: 'Better Luck Next Time', color: '#fff', text: '#777' },
  { label: '15% OFF', color: '#d8d3c8', text: '#171717' },
  { label: '5% OFF', color: '#f3f1ec', text: '#171717' },
];
function spinKey() { return 'ut-spin-' + (customer ? (customer.user.id || customer.user.email) : 'guest'); }
function spinResult() { try { return JSON.parse(localStorage.getItem(spinKey())); } catch { return null; } }
function saveSpinResult(r) {
  localStorage.setItem(spinKey(), JSON.stringify(r));
  if (r.code && !r.redeemed) {
    localStorage.setItem('ut-promo', r.code);
    localStorage.setItem('ut-promo-meta', JSON.stringify({
      code: r.code, valid: true,
      percent: r.percent || 0, free_shipping: r.free_shipping === true,
    }));
  }
}
let spinStateFetchedFor = null;
async function fetchSpinState() {
  if (!customer || spinStateFetchedFor === spinKey()) return;
  spinStateFetchedFor = spinKey();
  try {
    await refreshCustomer();
    const r = await fetch('/api/spin', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + customer.access_token },
    });
    if (!r.ok) return;
    const data = await r.json().catch(() => null);
    // Only adopt a stored result; a fresh spin happens via the Spin button.
    if (data && data.already_spun) {
      saveSpinResult({ label: data.label, code: data.code || '',
        percent: data.percent || 0, free_shipping: data.free_shipping === true,
        redeemed: data.redeemed === true, at: new Date().toISOString() });
      if (page === 'account') renderAccount();
    }
  } catch { /* wheel still usable; server enforces one spin regardless */ }
}
function wheelHtml() {
  const seg = 360 / SPIN_SEGMENTS.length;
  const gradient = SPIN_SEGMENTS.map((x, i) => `${x.color} ${i * seg}deg ${(i + 1) * seg}deg`).join(',');
  const labels = SPIN_SEGMENTS.map((x, i) =>
    `<span style="color:${x.text};transform:rotate(${i * seg - 90}deg) translate(18%,-50%)">${esc(x.label)}</span>`).join('');
  const done = customer ? spinResult() : null;
  if (customer && !done) fetchSpinState();
  return `<h2>Spin the wheel 🎡</h2>
  <p class="muted">One spin per account. Win free delivery or up to 15% off.</p>
  <div class="wheel-wrap">
    <div class="wheel-pointer">▼</div>
    <div class="wheel" id="wheel" style="background:conic-gradient(from ${-seg / 2}deg,${gradient})">${labels}</div>
    <div id="spin-out">${done ? spinResultHtml(done) : ''}</div>
    ${!customer
      ? '<p class="muted">Log in above to spin.</p>'
      : done ? '' : '<button id="spin-btn" onclick="spinWheel()">Spin</button>'}
  </div>`;
}
function spinResultHtml(r) {
  if (!r.code) return '<p class="spin-result">Better luck next time 🍀</p>';
  if (r.redeemed) return `<p class="spin-result">You won ${esc(r.label)} — code already used ✓</p>`;
  return `<p class="spin-result">You won ${esc(r.label)}!</p>
    <div class="spin-code">${esc(r.code)}</div>
    <p class="muted">Your personal one-time code — already saved to your bag. It works once, then it stops.</p>
    <button class="secondary" onclick="copySpinCode('${esc(r.code)}')">Copy code</button>
    <button onclick="show('shop')">Shop now</button>`;
}
async function copySpinCode(code) {
  try { await navigator.clipboard.writeText(code); toast('Code copied'); }
  catch { toast('Code: ' + code); }
}
let spinning = false;
async function spinWheel() {
  if (!customer || spinResult() || spinning) return;
  spinning = true;
  const keyAtStart = spinKey();
  const userAtStart = customer.user.id || customer.user.email;
  const btn = $('spin-btn');
  if (btn) btn.disabled = true;
  let data;
  try {
    await refreshCustomer();
    const r = await fetch('/api/spin', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + customer.access_token },
    });
    data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data.error || 'Could not spin right now.');
  } catch (ex) {
    spinning = false;
    if (btn) btn.disabled = false;
    toast(ex.message || 'Could not spin right now. Please try again.');
    return;
  }
  const index = Math.min(Math.max(data.segment_index || 0, 0), SPIN_SEGMENTS.length - 1);
  const seg = 360 / SPIN_SEGMENTS.length;
  const jitter = (Math.random() * 2 - 1) * (seg / 2 - 8);
  const wheel = $('wheel');
  if (wheel) wheel.style.transform = `rotate(${360 * 5 - index * seg + jitter}deg)`;
  setTimeout(() => {
    spinning = false;
    const result = { label: data.label, code: data.code || '',
      percent: data.percent || 0, free_shipping: data.free_shipping === true,
      redeemed: data.redeemed === true, at: new Date().toISOString() };
    localStorage.setItem(keyAtStart, JSON.stringify(result));
    if (!customer || (customer.user.id || customer.user.email) !== userAtStart) return;
    saveSpinResult(result);
    const out = $('spin-out');
    if (out) out.innerHTML = spinResultHtml(result);
    if (btn) btn.remove();
  }, data.already_spun ? 300 : 4700);
}

/* ── Admin (Supabase Auth + RLS) ──────────────────────────────────────── */
function renderAdmin() {
  if (!config || !config.supabaseUrl || !config.supabaseAnonKey) {
    $('app').innerHTML = '<h1>Admin</h1><div class="notice">Admin is unavailable until the store is connected (SUPABASE_URL / SUPABASE_ANON_KEY).</div>';
    return;
  }
  if (recoveryToken) {
    $('app').innerHTML = `<h1>Set admin password</h1>
    <form onsubmit="setAdminPassword(event)">
      <label>New password<input id="new-password" type="password" required minlength="8" autocomplete="new-password"></label>
      <button>Set password</button>
    </form>`;
    return;
  }
  if (!session) {
    $('app').innerHTML = `<h1>Admin login</h1>
    <form onsubmit="adminLogin(event)">
      <label>Email<input name="email" type="email" required autocomplete="username"></label>
      <label>Password<input name="password" type="password" required autocomplete="current-password"></label>
      <p class="error hidden" id="login-error"></p>
      <button>Log in</button>
    </form>`;
    return;
  }
  const p = adminProducts.find((x) => x.id === editId);
  $('app').innerHTML = `<h1>Store management</h1>
  <p class="muted">Signed in as ${esc(session.email || '')} · <button class="secondary" onclick="adminLogout()">Log out</button>
  <button class="secondary" onclick="loadAdmin()">Refresh</button></p>
  <div class="admin-grid">
  <section><h2>${p ? 'Edit' : 'Add'} product</h2>
  <form onsubmit="saveProduct(event)">
    <label>Product name<input name="name" required maxlength="160" value="${esc(p ? p.name : '')}"></label>
    <label>Collection<input name="category" required value="${esc(p ? p.category : '')}"></label>
    <label>Price (₹)<input name="price" type="number" min="1" step="0.01" required value="${p ? p.pricePaise / 100 : ''}"></label>
    <label>Compare-at price (₹, optional)<input name="compare" type="number" min="0" step="0.01" value="${p && p.compareAtPaise ? p.compareAtPaise / 100 : ''}"></label>
    <label>Badge (optional)<input name="badge" value="${esc(p ? p.badge : '')}"></label>
    <label>Description<textarea name="description">${esc(p ? p.description : '')}</textarea></label>
    <label>Sizes &amp; stock (e.g. S:10, M:20, L:18, XL:10)<input name="sizes" required value="${esc(p ? p.variants.map((v) => v.size + ':' + v.stock).join(', ') : 'S:10, M:20, L:18, XL:10')}"></label>
    <label>Image URL (optional)<input name="image_url" value="${esc(p && !p.image.startsWith('assets/') ? p.image : '')}"></label>
    <label>Or upload image<input type="file" name="image_file" accept="image/png,image/jpeg,image/webp"></label>
    <label class="checkrow"><input type="checkbox" name="is_active" ${!p || p.isActive ? 'checked' : ''}> Visible in store</label>
    <p class="error hidden" id="product-error"></p>
    <button>Save product</button>
    ${p ? '<button type="button" class="secondary" onclick="editId=null;renderAdmin()">Cancel edit</button>' : ''}
  </form></section>
  <section><h2>Products (${adminProducts.length})</h2>
  ${adminProducts.map((x) => `<div class="line"><span class="grow"><strong>${esc(x.name)}</strong> · ${money(x.pricePaise)} · ${x.variants.map((v) => esc(v.size) + ':' + v.stock).join(' ')}${x.isActive ? '' : ' · hidden'}</span>
    <button class="secondary" onclick="editId='${esc(x.id)}';renderAdmin();window.scrollTo(0,0)">Edit</button>
    <button class="secondary" onclick="deleteProduct('${esc(x.id)}')">Delete</button></div>`).join('') || '<p class="muted">Loading…</p>'}
  </section></div>
  <h2>Customers (${adminCustomers ? adminCustomers.length : 0})</h2>
  ${adminCustomers === null
    ? '<p class="muted">Customer list unavailable — run supabase/migrations/20261220_customer_login.sql in Supabase, then Refresh.</p>'
    : adminCustomers.map((c) => {
        const theirs = adminOrders.filter((o) => o.customer_user_id === c.id
          || (o.customer_email && c.email && o.customer_email.toLowerCase() === c.email.toLowerCase()));
        const spent = theirs.filter((o) => o.status !== 'cancelled').reduce((sum, o) => sum + o.total_paise, 0);
        return `<div class="line"><span class="grow"><strong>${esc(c.full_name || c.email)}</strong>
          ${c.full_name ? '· ' + esc(c.email) : ''}${c.phone ? ' · ' + esc(c.phone) : ''}
          <span class="muted">· joined ${new Date(c.created_at).toLocaleDateString('en-IN')}
          · ${theirs.length} order${theirs.length === 1 ? '' : 's'} · ${money(spent)}</span></span></div>`;
      }).join('') || '<p class="muted">No customer accounts yet.</p>'}
  <h2>Leads (${adminLeads ? adminLeads.length : 0})</h2>
  ${adminLeads === null
    ? '<p class="muted">Lead list unavailable — run supabase/migrations/20261220_storefront_offers.sql in Supabase, then Refresh.</p>'
    : adminLeads.map((l) => `<div class="line"><span class="grow"><strong>${esc(l.name)}</strong> · ${esc(l.phone)}
        <span class="muted">· ${esc(l.source || '')} · ${new Date(l.created_at).toLocaleDateString('en-IN')}</span></span></div>`).join('')
      || '<p class="muted">No signup-popup leads yet.</p>'}
  <h2>Orders (${adminOrders.length})</h2>
  <p class="muted">Cancelling an order here returns its stock automatically.</p>
  ${adminOrders.map((o) => `<div class="order-card">
    <span class="badge">${esc(o.order_number)}</span> <strong>${money(o.total_paise)}</strong>
    · ${esc(o.payment_method.toUpperCase())} / ${esc(o.payment_status)}
    <div>${esc(o.customer_name)} · ${esc(o.customer_phone)}</div>
    <div class="muted">${esc(o.address_line)}, ${esc(o.city)}${o.state ? ', ' + esc(o.state) : ''} — ${esc(o.pincode)}</div>
    <div class="muted">${(o.order_items || []).map((i) => esc(i.product_name) + ' (' + esc(i.size) + ') × ' + i.quantity).join(', ')}</div>
    <div class="muted">${new Date(o.created_at).toLocaleString('en-IN')}</div>
    <label>Status<select ${o.status === 'cancelled' ? 'disabled title="Cancelled orders cannot be reopened (stock was returned)"' : ''} onchange="setOrderStatus('${esc(o.id)}',this.value)">
      ${['pending', 'confirmed', 'packed', 'shipped', 'delivered', 'cancelled'].map((s) => `<option ${s === o.status ? 'selected' : ''}>${s}</option>`).join('')}
    </select></label></div>`).join('') || '<p class="muted">No orders yet.</p>'}`;
}

async function isAllowlistedAdmin(jwt, userId) {
  try {
    const rows = await sbGet('/rest/v1/admin_users?select=user_id&user_id=eq.' + encodeURIComponent(userId), jwt);
    return Array.isArray(rows) && rows.length > 0;
  } catch { return false; }
}
async function adminLogin(e) {
  e.preventDefault();
  if (e.target.dataset.busy) return; e.target.dataset.busy = '1';
  const f = new FormData(e.target);
  const err = $('login-error');
  try {
    const r = await fetch(config.supabaseUrl + '/auth/v1/token?grant_type=password', {
      method: 'POST',
      headers: { apikey: config.supabaseAnonKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: String(f.get('email')).trim(), password: String(f.get('password')) }),
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok || !data.access_token) throw new Error(data.error_description || data.msg || 'Login failed. Check email and password.');
    const userId = data.user && data.user.id;
    if (!userId || !(await isAllowlistedAdmin(data.access_token, userId))) {
      throw new Error('This account is not an admin.');
    }
    session = { access_token: data.access_token, email: data.user && data.user.email };
    sessionStorage.setItem('ut-admin-session', JSON.stringify(session));
    renderAdmin();
    await loadAdmin();
  } catch (ex) {
    err.textContent = ex.message; err.classList.remove('hidden');
  }
  delete e.target.dataset.busy;
}
async function adminLogout() {
  const token = session && session.access_token;
  session = null; adminProducts = []; adminOrders = []; adminCustomers = null; adminLeads = null; editId = null;
  sessionStorage.removeItem('ut-admin-session');
  renderAdmin();
  if (token) { try { await authPost('/auth/v1/logout', {}, token); } catch { /* already out locally */ } }
}
async function loadAdmin() {
  if (!session) return;
  try {
    const [prods, orders] = await Promise.all([
      sbGet('/rest/v1/products?select=*,product_variants(*)&order=sort_order.asc', session.access_token),
      sbGet('/rest/v1/orders?select=*,order_items(*)&order=created_at.desc&limit=100', session.access_token),
    ]);
    adminProducts = prods.map(normalize);
    adminOrders = orders;
    // Customer profiles (needs the customer-login migration; degrade quietly).
    try {
      adminCustomers = await sbGet('/rest/v1/profiles?select=*&order=created_at.desc&limit=200', session.access_token);
    } catch { adminCustomers = null; }
    try {
      adminLeads = await sbGet('/rest/v1/leads?select=*&order=created_at.desc&limit=200', session.access_token);
    } catch { adminLeads = null; }
    if (page === 'admin') renderAdmin();
  } catch (ex) {
    toast(ex.message + ' — you may need to log in again.');
    if (/401|403|JWT/i.test(ex.message)) adminLogout();
  }
}
const slugify = (s) => s.toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80) || 'product';

async function saveProduct(e) {
  e.preventDefault();
  if (e.target.dataset.busy) return; e.target.dataset.busy = '1';
  try { await saveProductInner(e); } finally { delete e.target.dataset.busy; }
}
async function saveProductInner(e) {
  const f = new FormData(e.target);
  const err = $('product-error');
  const fail = (m) => { err.textContent = m; err.classList.remove('hidden'); };
  const sizes = String(f.get('sizes')).split(',').map((part) => {
    const [size, stock] = part.split(':').map((x) => (x || '').trim());
    return { size, stock: Number(stock) };
  }).filter((v) => v.size);
  if (!sizes.length || sizes.some((v) => !Number.isInteger(v.stock) || v.stock < 0)) {
    return fail('Sizes must look like S:10, M:20 with whole-number stock.');
  }
  if (new Set(sizes.map((v) => v.size)).size !== sizes.length) {
    return fail('Each size can appear only once.');
  }
  try {
    let imageUrl = String(f.get('image_url') || '').trim();
    const file = f.get('image_file');
    if (file && file.size) {
      if (file.size > 5 * 1024 * 1024) return fail('Choose an image below 5 MB.');
      const path = Date.now() + '-' + file.name.replace(/[^a-zA-Z0-9._-]/g, '-');
      const up = await fetch(config.supabaseUrl + '/storage/v1/object/product-images/' + path, {
        method: 'POST',
        headers: {
          apikey: config.supabaseAnonKey,
          Authorization: 'Bearer ' + session.access_token,
          'Content-Type': file.type || 'application/octet-stream',
          'x-upsert': 'true',
        },
        body: file,
      });
      if (!up.ok) throw new Error('Image upload failed (' + up.status + ')');
      imageUrl = config.supabaseUrl + '/storage/v1/object/public/product-images/' + path;
    }
    const existing = adminProducts.find((x) => x.id === editId);
    const pricePaise = Math.round(Number(f.get('price')) * 100);
    const comparePaise = f.get('compare') ? Math.round(Number(f.get('compare')) * 100) : null;
    const row = {
      name: String(f.get('name')).trim(),
      category: String(f.get('category')).trim() || 'Collection',
      description: String(f.get('description') || '').trim(),
      price_paise: pricePaise,
      compare_at_paise: comparePaise && comparePaise >= pricePaise ? comparePaise : null,
      badge: String(f.get('badge') || '').trim(),
      image_url: imageUrl || (existing && !existing.image.startsWith('assets/') ? existing.image : ''),
      is_active: !!f.get('is_active'),
    };
    let productId = editId;
    if (existing) {
      await sbSend('PATCH', '/rest/v1/products?id=eq.' + existing.id, row, session.access_token);
    } else {
      row.slug = slugify(row.name) + '-' + Math.random().toString(36).slice(2, 7);
      row.sort_order = adminProducts.length + 1;
      const created = await sbSend('POST', '/rest/v1/products', row, session.access_token);
      productId = created[0].id;
    }
    await sbSend('POST', '/rest/v1/product_variants?on_conflict=product_id,size',
      sizes.map((v) => ({ product_id: productId, size: v.size, stock: v.stock })),
      session.access_token, { Prefer: 'resolution=merge-duplicates,return=representation' });
    if (existing) {
      const keep = new Set(sizes.map((v) => v.size));
      const removed = existing.variants.filter((v) => !keep.has(v.size)).map((v) => v.id);
      if (removed.length) {
        await sbSend('DELETE', '/rest/v1/product_variants?id=in.(' + removed.join(',') + ')', undefined, session.access_token);
      }
    }
    editId = null;
    toast('Product saved ✳');
    await loadAdmin();
    await init(); // refresh storefront catalogue
    page = 'admin'; renderAdmin();
  } catch (ex) { fail(ex.message); }
}
async function deleteProduct(id) {
  if (!confirm('Delete this product?')) return;
  try {
    await sbSend('DELETE', '/rest/v1/products?id=eq.' + id, undefined, session.access_token);
    if (editId === id) editId = null;
    toast('Product deleted');
    await loadAdmin();
    await init();
    page = 'admin'; renderAdmin();
  } catch (ex) { toast(ex.message); }
}
async function setOrderStatus(id, status) {
  try {
    if (status === 'cancelled') {
      if (!confirm('Cancel this order and return its stock?')) { loadAdmin(); return; }
      const r = await fetch('/api/admin/cancel-order', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + session.access_token },
        body: JSON.stringify({ order_id: id }),
      });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(data.error || 'Could not cancel the order.');
    } else {
      const updated = await sbSend('PATCH', '/rest/v1/orders?id=eq.' + id, { status }, session.access_token);
      if (!Array.isArray(updated) || !updated.length) throw new Error('Order was not updated — check admin access.');
    }
    const o = adminOrders.find((x) => x.id === id);
    if (o) o.status = status;
    toast('Order ' + status);
  } catch (ex) { toast(ex.message); loadAdmin(); }
}

init().then(() => { if (session) loadAdmin(); });

async function setAdminPassword(e) {
  e.preventDefault();
  try {
    await sbSend('PUT', '/auth/v1/user', { password: $('new-password').value }, recoveryToken);
    recoveryToken = null;
    toast('Password set — now log in');
    renderAdmin();
  } catch (ex) { toast(ex.message); }
}
