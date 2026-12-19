import { useEffect, useMemo, useState } from 'react';
import type {
  CartLine,
  Customer,
  PaymentMethod,
  Product,
  StoreSettings,
} from '../types';
import { cartTotals, formatINR } from '../lib/money';
import { checkout, isSupabaseConfigured } from '../lib/api';

const GRADIENTS = [
  'linear-gradient(150deg,#2b0a4a,#8b5cff 55%,#ff3ea5)',
  'linear-gradient(150deg,#0a2a12,#2f9e44 50%,#c8ff00)',
  'linear-gradient(150deg,#081c3a,#1c6dd9 55%,#2ee6ff)',
  'linear-gradient(150deg,#3a0a1e,#c2185b 55%,#ff8a3d)',
  'linear-gradient(150deg,#1a1a2e,#4a4ae0 55%,#2ee6ff)',
  'linear-gradient(150deg,#2e1a05,#b26a00 55%,#ffd166)',
];

export function gradientFor(seed: string): string {
  let h = 0;
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) >>> 0;
  return GRADIENTS[h % GRADIENTS.length];
}

export function ProductArt({ product, large }: { product: Product; large?: boolean }) {
  if (product.imageUrl) {
    return <img src={product.imageUrl} alt={product.name} loading="lazy" />;
  }
  const initials = product.name
    .split(' ')
    .slice(0, 2)
    .map((w) => w[0])
    .join('');
  return (
    <div
      className="generated-art"
      style={{ background: gradientFor(product.slug || product.name) }}
      aria-label={product.name}
      role="img"
    >
      <div>
        <div className="glyph" style={large ? { fontSize: 150 } : undefined}>
          {initials}
        </div>
        <div className="art-name">{product.category}</div>
      </div>
    </div>
  );
}

function useCountdown(target: string | null) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  if (!target) return null;
  const diff = Math.max(0, new Date(target).getTime() - now);
  return {
    days: Math.floor(diff / 86400000),
    hours: Math.floor(diff / 3600000) % 24,
    mins: Math.floor(diff / 60000) % 60,
    secs: Math.floor(diff / 1000) % 60,
    live: diff > 0,
  };
}

interface Props {
  products: Product[];
  settings: StoreSettings;
  toast: (msg: string) => void;
}

export default function Storefront({ products, settings, toast }: Props) {
  const [category, setCategory] = useState('All');
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState('featured');
  const [wishlist, setWishlist] = useState<string[]>(() => {
    try {
      return JSON.parse(localStorage.getItem('vd-wishlist') || '[]');
    } catch {
      return [];
    }
  });
  const [cart, setCart] = useState<CartLine[]>(() => {
    try {
      return JSON.parse(localStorage.getItem('vd-cart') || '[]');
    } catch {
      return [];
    }
  });
  const [quick, setQuick] = useState<Product | null>(null);
  const [quickSize, setQuickSize] = useState<string>('');
  const [bagOpen, setBagOpen] = useState(false);
  const [checkoutOpen, setCheckoutOpen] = useState(false);
  const [promo, setPromo] = useState('');
  const [appliedPromo, setAppliedPromo] = useState('');
  const countdown = useCountdown(settings.countdownEndsAt);

  useEffect(() => {
    localStorage.setItem('vd-wishlist', JSON.stringify(wishlist));
  }, [wishlist]);
  useEffect(() => {
    localStorage.setItem('vd-cart', JSON.stringify(cart));
  }, [cart]);
  useEffect(() => {
    document.documentElement.style.setProperty('--accent', settings.accentColor);
  }, [settings.accentColor]);

  const categories = useMemo(
    () => ['All', ...Array.from(new Set(products.map((p) => p.category)))],
    [products],
  );

  const visible = useMemo(() => {
    let list = products.filter(
      (p) =>
        (category === 'All' || p.category === category) &&
        (p.name + ' ' + p.category + ' ' + p.colorways.join(' '))
          .toLowerCase()
          .includes(search.toLowerCase()),
    );
    if (sort === 'price-low') list = [...list].sort((a, b) => a.pricePaise - b.pricePaise);
    if (sort === 'price-high') list = [...list].sort((a, b) => b.pricePaise - a.pricePaise);
    if (sort === 'name') list = [...list].sort((a, b) => a.name.localeCompare(b.name));
    return list;
  }, [products, category, search, sort]);

  const cartCount = cart.reduce((s, l) => s + l.quantity, 0);
  const totals = cartTotals(cart, settings, appliedPromo);

  function toggleWish(id: string) {
    setWishlist((w) => (w.includes(id) ? w.filter((x) => x !== id) : [...w, id]));
  }

  function addToBag(product: Product, size: string) {
    const variant = product.variants.find((v) => v.size === size);
    if (!variant || variant.stock < 1) {
      toast('That size is sold out');
      return;
    }
    setCart((lines) => {
      const existing = lines.find((l) => l.variantId === variant.id);
      if (existing) {
        if (existing.quantity >= variant.stock) {
          toast('Max stock already in your bag');
          return lines;
        }
        return lines.map((l) =>
          l.variantId === variant.id ? { ...l, quantity: l.quantity + 1 } : l,
        );
      }
      return [
        ...lines,
        {
          productId: product.id,
          variantId: variant.id,
          name: product.name,
          size,
          pricePaise: product.pricePaise,
          imageUrl: product.imageUrl,
          quantity: 1,
          maxStock: variant.stock,
        },
      ];
    });
    toast(`${product.name} (${size}) added to bag`);
    setBagOpen(true);
  }

  function openQuick(product: Product) {
    setQuick(product);
    const first = product.variants.find((v) => v.stock > 0);
    setQuickSize(first?.size ?? '');
  }

  const heroWords = settings.heroTitle.split(' ');
  const heroHead = heroWords.slice(0, -2).join(' ');
  const heroTail = heroWords.slice(-2).join(' ');

  return (
    <>
      <div className="ticker" aria-hidden="true">
        <div className="ticker-track">
          <span>{settings.tickerText.repeat(3)}</span>
          <span>{settings.tickerText.repeat(3)}</span>
        </div>
      </div>
      {!isSupabaseConfigured && (
        <div className="demo-banner">
          DEMO MODE — Supabase env vars not set. Showing starter data; checkout is
          simulated. See README to go live.
        </div>
      )}

      <section className="hero">
        <div className="hero-kicker">✦ Drop 01 — Limited ✦ No Restocks ✦</div>
        <h1>
          {heroHead} <span className="stroke">{heroTail}</span>
        </h1>
        <p className="hero-sub">{settings.heroSubtitle}</p>
        {countdown && (
          <>
            <div className="countdown" role="timer" aria-label="Drop countdown">
              {(
                [
                  [countdown.days, 'Days'],
                  [countdown.hours, 'Hours'],
                  [countdown.mins, 'Mins'],
                  [countdown.secs, 'Secs'],
                ] as const
              ).map(([num, label]) => (
                <div className="count-cell" key={label}>
                  <div className="count-num">{String(num).padStart(2, '0')}</div>
                  <div className="count-label">{label}</div>
                </div>
              ))}
            </div>
            <div className="countdown-note">
              {countdown.live ? 'Until the drop window closes' : 'Drop window closed — last pieces below'}
            </div>
          </>
        )}
        <div style={{ marginTop: 28, display: 'flex', gap: 12, flexWrap: 'wrap' }}>
          <a className="btn" href="#shop">Shop the drop ↓</a>
          <button
            className="btn btn-ghost"
            onClick={() => setBagOpen(true)}
          >
            Your bag ({cartCount})
          </button>
        </div>
      </section>

      <div className="strip" aria-hidden="true">
        <div>Wear the future</div>
        <div>Void District</div>
        <div>Drop 01</div>
        <div>No restocks</div>
      </div>

      <section className="section" id="shop">
        <div className="section-head">
          <h2>
            The <span className="accent">Drop</span>
          </h2>
          <span className="mono" style={{ color: 'var(--muted)', fontSize: 13 }}>
            {visible.length} piece{visible.length === 1 ? '' : 's'} · wishlist {wishlist.length}
          </span>
        </div>

        <div className="toolbar">
          {categories.map((c) => (
            <button
              key={c}
              className={`chip${category === c ? ' active' : ''}`}
              onClick={() => setCategory(c)}
            >
              {c}
            </button>
          ))}
          <input
            className="search"
            placeholder="Search hoodies, cargos, colour…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            aria-label="Search products"
          />
          <select
            className="select"
            value={sort}
            onChange={(e) => setSort(e.target.value)}
            aria-label="Sort products"
          >
            <option value="featured">Featured</option>
            <option value="price-low">Price: low → high</option>
            <option value="price-high">Price: high → low</option>
            <option value="name">Name A–Z</option>
          </select>
        </div>

        {visible.length === 0 ? (
          <div className="empty">
            <div className="big">Nothing in the void</div>
            <p>Try a different search or category.</p>
          </div>
        ) : (
          <div className="grid">
            {visible.map((product, i) => {
              const totalStock = product.variants.reduce((s, v) => s + v.stock, 0);
              const off = product.compareAtPaise
                ? Math.round((1 - product.pricePaise / product.compareAtPaise) * 100)
                : 0;
              return (
                <article
                  className="card"
                  key={product.id}
                  style={{ animationDelay: `${Math.min(i, 8) * 60}ms` }}
                >
                  <div className="card-art" onClick={() => openQuick(product)}>
                    {product.badge && <span className="badge">{product.badge}</span>}
                    <ProductArt product={product} />
                    <button
                      className={`wish-btn${wishlist.includes(product.id) ? ' on' : ''}`}
                      aria-label={`Wishlist ${product.name}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        toggleWish(product.id);
                      }}
                    >
                      {wishlist.includes(product.id) ? '♥' : '♡'}
                    </button>
                  </div>
                  <div className="card-body">
                    <div className="card-cat">{product.category}</div>
                    <div className="card-name">{product.name}</div>
                    <div className="card-colors">{product.colorways.join(' · ')}</div>
                    <div className="price-row">
                      <span className="price">{formatINR(product.pricePaise)}</span>
                      {product.compareAtPaise && (
                        <>
                          <span className="compare">{formatINR(product.compareAtPaise)}</span>
                          <span className="off">{off}% OFF</span>
                        </>
                      )}
                    </div>
                    <div className={`stock-note${totalStock > 0 && totalStock <= 15 ? ' low' : ''}`}>
                      {totalStock === 0
                        ? 'Sold out'
                        : totalStock <= 15
                          ? `Only ${totalStock} left`
                          : 'In stock'}
                    </div>
                    <div style={{ height: 12 }} />
                    <button
                      className="btn"
                      disabled={totalStock === 0}
                      onClick={() => openQuick(product)}
                    >
                      {totalStock === 0 ? 'Sold out' : 'Quick view + sizes'}
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      <footer className="footer">
        <div>
          <strong style={{ color: 'var(--ink)' }}>{settings.storeName}</strong>
          <br />
          Streetwear from the future. COD + UPI + cards via Razorpay.
        </div>
        <div className="mono" style={{ fontSize: 12 }}>
          FREE SHIPPING OVER {formatINR(settings.freeShippingThresholdPaise)} · PROMO{' '}
          {settings.promoCode} = {settings.promoPercent}% OFF
        </div>
      </footer>

      {/* Floating bag button */}
      <button
        className="btn btn-pink"
        style={{
          position: 'fixed', right: 20, bottom: 20, zIndex: 50,
          boxShadow: '0 16px 40px rgba(0,0,0,0.55)',
        }}
        onClick={() => setBagOpen(true)}
      >
        Bag ({cartCount}) · {formatINR(totals.subtotal)}
      </button>

      {/* Quick view */}
      {quick && (
        <>
          <div className="scrim" onClick={() => setQuick(null)} />
          <div className="modal" role="dialog" aria-modal="true" aria-label={quick.name}>
            <div className="modal-card">
              <div className="quick">
                <div className="quick-art">
                  {quick.badge && <span className="badge">{quick.badge}</span>}
                  <ProductArt product={quick} large />
                </div>
                <div className="quick-body">
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12 }}>
                    <div>
                      <div className="card-cat">{quick.category}</div>
                      <h3 style={{ fontFamily: 'var(--font-display)', fontWeight: 400, fontSize: 34, margin: '6px 0', textTransform: 'uppercase' }}>
                        {quick.name}
                      </h3>
                    </div>
                    <button className="close-btn" onClick={() => setQuick(null)} aria-label="Close">
                      ✕
                    </button>
                  </div>
                  <div className="price-row">
                    <span className="price">{formatINR(quick.pricePaise)}</span>
                    {quick.compareAtPaise && (
                      <span className="compare">{formatINR(quick.compareAtPaise)}</span>
                    )}
                  </div>
                  <p style={{ color: 'var(--muted)', lineHeight: 1.65 }}>{quick.description}</p>
                  <div className="field-label">Colourways</div>
                  <p style={{ margin: '8px 0 0' }}>{quick.colorways.join(' · ') || '—'}</p>
                  <div className="field-label">Select size</div>
                  <div className="size-row">
                    {quick.variants.map((v) => (
                      <button
                        key={v.id}
                        className={`size-btn${quickSize === v.size ? ' active' : ''}`}
                        disabled={v.stock < 1}
                        onClick={() => setQuickSize(v.size)}
                      >
                        {v.size}
                      </button>
                    ))}
                  </div>
                  <div className="stock-note">
                    {quickSize
                      ? `${quick.variants.find((v) => v.size === quickSize)?.stock ?? 0} in stock (size ${quickSize})`
                      : 'Pick a size'}
                  </div>
                  <div style={{ display: 'flex', gap: 10, marginTop: 24, flexWrap: 'wrap' }}>
                    <button
                      className="btn"
                      style={{ flex: 1 }}
                      disabled={!quickSize}
                      onClick={() => {
                        addToBag(quick, quickSize);
                        setQuick(null);
                      }}
                    >
                      Add to bag
                    </button>
                    <button
                      className="btn btn-ghost"
                      onClick={() => toggleWish(quick.id)}
                    >
                      {wishlist.includes(quick.id) ? '♥ Wishlisted' : '♡ Wishlist'}
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </>
      )}

      {/* Bag drawer */}
      {bagOpen && (
        <>
          <div className="scrim" onClick={() => setBagOpen(false)} />
          <aside className="drawer" aria-label="Shopping bag">
            <div className="drawer-head">
              <h3>Your Bag ({cartCount})</h3>
              <button className="close-btn" onClick={() => setBagOpen(false)} aria-label="Close bag">
                ✕
              </button>
            </div>
            <div className="drawer-body">
              {cart.length === 0 ? (
                <div className="empty">
                  <div className="big">Bag is empty</div>
                  <p>The void awaits. Add something loud.</p>
                </div>
              ) : (
                cart.map((line) => {
                  const product = products.find((p) => p.id === line.productId);
                  return (
                    <div className="cart-line" key={line.variantId}>
                      <div className="cart-thumb">
                        {product ? (
                          <ProductArt product={product} />
                        ) : line.imageUrl ? (
                          <img src={line.imageUrl} alt={line.name} />
                        ) : null}
                      </div>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ fontWeight: 800 }}>{line.name}</div>
                        <div style={{ color: 'var(--muted)', fontSize: 13 }}>
                          Size {line.size} · {formatINR(line.pricePaise)}
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginTop: 10 }}>
                          <span className="qty">
                            <button
                              aria-label="Decrease quantity"
                              onClick={() =>
                                setCart((ls) =>
                                  ls
                                    .map((l) =>
                                      l.variantId === line.variantId
                                        ? { ...l, quantity: l.quantity - 1 }
                                        : l,
                                    )
                                    .filter((l) => l.quantity > 0),
                                )
                              }
                            >
                              −
                            </button>
                            <span>{line.quantity}</span>
                            <button
                              aria-label="Increase quantity"
                              onClick={() =>
                                setCart((ls) =>
                                  ls.map((l) =>
                                    l.variantId === line.variantId &&
                                    l.quantity < l.maxStock
                                      ? { ...l, quantity: l.quantity + 1 }
                                      : l,
                                  ),
                                )
                              }
                            >
                              +
                            </button>
                          </span>
                          <button
                            className="btn btn-danger btn-sm"
                            onClick={() =>
                              setCart((ls) => ls.filter((l) => l.variantId !== line.variantId))
                            }
                          >
                            Remove
                          </button>
                        </div>
                      </div>
                      <strong>{formatINR(line.pricePaise * line.quantity)}</strong>
                    </div>
                  );
                })
              )}
            </div>
            {cart.length > 0 && (
              <div className="drawer-foot">
                <div className="promo-row">
                  <input
                    className="input"
                    placeholder={`Promo code (try ${settings.promoCode})`}
                    value={promo}
                    onChange={(e) => setPromo(e.target.value)}
                    aria-label="Promo code"
                  />
                  <button
                    className="btn btn-ghost"
                    onClick={() => {
                      setAppliedPromo(promo);
                      toast(
                        promo.trim().toUpperCase() === settings.promoCode.toUpperCase()
                          ? `${settings.promoCode} applied — ${settings.promoPercent}% off`
                          : 'That code is not valid',
                      );
                    }}
                  >
                    Apply
                  </button>
                </div>
                <div className="totals">
                  <div className="row"><span>Subtotal</span><span>{formatINR(totals.subtotal)}</span></div>
                  {totals.discount > 0 && (
                    <div className="row"><span>Promo ({settings.promoCode})</span><span>−{formatINR(totals.discount)}</span></div>
                  )}
                  <div className="row">
                    <span>Shipping</span>
                    <span className={totals.shipping === 0 ? 'free' : ''}>
                      {totals.shipping === 0 ? 'FREE' : formatINR(totals.shipping)}
                    </span>
                  </div>
                  <div className="row grand"><span>Total</span><span>{formatINR(totals.total)}</span></div>
                </div>
                <button
                  className="btn"
                  style={{ width: '100%' }}
                  onClick={() => {
                    setBagOpen(false);
                    setCheckoutOpen(true);
                  }}
                >
                  Checkout →
                </button>
              </div>
            )}
          </aside>
        </>
      )}

      {checkoutOpen && (
        <CheckoutModal
          cart={cart}
          totals={totals}
          settings={settings}
          appliedPromo={appliedPromo}
          onClose={() => setCheckoutOpen(false)}
          onDone={(orderNumber, demo) => {
            setCart([]);
            setAppliedPromo('');
            setPromo('');
            toast(
              demo
                ? `Demo order ${orderNumber} placed (simulated)`
                : `Order ${orderNumber} confirmed`,
            );
          }}
        />
      )}
    </>
  );
}

function CheckoutModal({
  cart,
  totals,
  settings,
  appliedPromo,
  onClose,
  onDone,
}: {
  cart: CartLine[];
  totals: ReturnType<typeof cartTotals>;
  settings: StoreSettings;
  appliedPromo: string;
  onClose: () => void;
  onDone: (orderNumber: string, demo: boolean) => void;
}) {
  const [customer, setCustomer] = useState<Customer>({
    name: '', phone: '', email: '', address_line: '', city: '', state: '', pincode: '',
  });
  const [method, setMethod] = useState<PaymentMethod>('cod');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [placed, setPlaced] = useState<{ orderNumber: string; demo: boolean } | null>(null);

  const set = (key: keyof Customer) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setCustomer((c) => ({ ...c, [key]: e.target.value }));

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    if (!/^[6-9]\d{9}$/.test(customer.phone.replace(/\D/g, '').slice(-10))) {
      setError('Enter a valid 10-digit Indian mobile number.');
      return;
    }
    if (!/^\d{6}$/.test(customer.pincode.trim())) {
      setError('Enter a valid 6-digit PIN code.');
      return;
    }
    setBusy(true);
    try {
      const result = await checkout({
        customer: { ...customer, phone: customer.phone.replace(/\D/g, '').slice(-10) },
        items: cart.map((l) => ({ variantId: l.variantId, quantity: l.quantity })),
        paymentMethod: method,
        promoCode: appliedPromo,
        storeName: settings.storeName,
      });
      setPlaced({ orderNumber: result.orderNumber, demo: Boolean(result.demo) });
      onDone(result.orderNumber, Boolean(result.demo));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Checkout failed. Please try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <div className="scrim" onClick={onClose} />
      <div className="modal" role="dialog" aria-modal="true" aria-label="Checkout">
        <div className="modal-card" style={{ width: 'min(640px, 100%)' }}>
          <div className="modal-head">
            <h3>Checkout</h3>
            <button className="close-btn" onClick={onClose} aria-label="Close checkout">✕</button>
          </div>
          {placed ? (
            <div className="success-hero">
              <div className="big">
                Order <span className="accent">Locked In</span>
              </div>
              <p style={{ color: 'var(--muted)', lineHeight: 1.7 }}>
                Order number <strong style={{ color: 'var(--ink)' }}>{placed.orderNumber}</strong>
                {placed.demo
                  ? ' — this was a simulated demo order. Connect Supabase + Razorpay (README) to take real orders.'
                  : method === 'cod'
                    ? ' — pay in cash/UPI when your drop arrives. We will call to confirm.'
                    : ' — payment verified. Your drop is being packed.'}
              </p>
              <button className="btn" onClick={onClose}>Keep shopping</button>
            </div>
          ) : (
            <form onSubmit={submit} style={{ padding: 24 }}>
              <div className="totals" style={{ marginBottom: 20 }}>
                {cart.map((l) => (
                  <div className="row" key={l.variantId}>
                    <span>{l.name} · {l.size} × {l.quantity}</span>
                    <span>{formatINR(l.pricePaise * l.quantity)}</span>
                  </div>
                ))}
                {totals.discount > 0 && (
                  <div className="row"><span>Promo</span><span>−{formatINR(totals.discount)}</span></div>
                )}
                <div className="row">
                  <span>Shipping</span>
                  <span>{totals.shipping === 0 ? 'FREE' : formatINR(totals.shipping)}</span>
                </div>
                <div className="row grand"><span>Total</span><span>{formatINR(totals.total)}</span></div>
              </div>

              <div className="form-grid">
                <label className="field"><span>Full name *</span>
                  <input className="input" required value={customer.name} onChange={set('name')} autoComplete="name" /></label>
                <label className="field"><span>Mobile (10-digit) *</span>
                  <input className="input" required inputMode="tel" value={customer.phone} onChange={set('phone')} autoComplete="tel" /></label>
                <label className="field full"><span>Email</span>
                  <input className="input" type="email" value={customer.email} onChange={set('email')} autoComplete="email" /></label>
                <label className="field full"><span>Address *</span>
                  <input className="input" required value={customer.address_line} onChange={set('address_line')} autoComplete="street-address" /></label>
                <label className="field"><span>City *</span>
                  <input className="input" required value={customer.city} onChange={set('city')} /></label>
                <label className="field"><span>State</span>
                  <input className="input" value={customer.state} onChange={set('state')} /></label>
                <label className="field"><span>PIN code *</span>
                  <input className="input" required inputMode="numeric" maxLength={6} value={customer.pincode} onChange={set('pincode')} autoComplete="postal-code" /></label>
              </div>

              <div className="field-label">Payment</div>
              <div className="pay-options">
                <button
                  type="button"
                  className={`pay-card${method === 'cod' ? ' active' : ''}`}
                  onClick={() => setMethod('cod')}
                >
                  <strong>Cash on Delivery</strong>
                  <small>Pay cash or UPI at your door. We call to confirm first.</small>
                </button>
                <button
                  type="button"
                  className={`pay-card${method === 'razorpay' ? ' active' : ''}`}
                  onClick={() => setMethod('razorpay')}
                >
                  <strong>Pay Online — Razorpay</strong>
                  <small>UPI, cards, netbanking & wallets. Secure Razorpay checkout.</small>
                </button>
              </div>

              {error && <div className="error-box">{error}</div>}

              <button className="btn" style={{ width: '100%', marginTop: 18 }} disabled={busy || cart.length === 0}>
                {busy && <span className="spinner" />}
                {busy
                  ? 'Placing order…'
                  : method === 'cod'
                    ? `Place COD order · ${formatINR(totals.total)}`
                    : `Pay ${formatINR(totals.total)} with Razorpay`}
              </button>
              <p style={{ color: 'var(--muted)', fontSize: 12, textAlign: 'center', marginTop: 12 }}>
                Prices & stock are re-verified on the server before your order is confirmed.
              </p>
            </form>
          )}
        </div>
      </div>
    </>
  );
}
