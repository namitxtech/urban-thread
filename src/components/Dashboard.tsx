import { useCallback, useEffect, useMemo, useState } from 'react';
import type { Order, Product, StoreSettings } from '../types';
import { formatINR } from '../lib/money';
import { supabase, isSupabaseConfigured } from '../lib/supabase';
import {
  deleteProduct,
  fetchAllProducts,
  fetchOrders,
  saveProduct,
  saveSettings,
  updateOrderStatus,
  uploadProductImage,
  type ProductDraft,
} from '../lib/api';
import { ProductArt } from './Storefront';

type Tab = 'overview' | 'products' | 'orders' | 'settings';

interface Props {
  settings: StoreSettings;
  onSettingsSaved: (s: StoreSettings) => void;
  onCatalogueChanged: () => void;
  toast: (msg: string) => void;
}

export default function Dashboard({
  settings,
  onSettingsSaved,
  onCatalogueChanged,
  toast,
}: Props) {
  const [authState, setAuthState] = useState<
    'checking' | 'signed-out' | 'not-admin' | 'admin' | 'demo'
  >(isSupabaseConfigured ? 'checking' : 'demo');
  const [email, setEmail] = useState('');

  const checkAdmin = useCallback(async () => {
    if (!supabase) {
      setAuthState('demo');
      return;
    }
    const { data: sessionData } = await supabase.auth.getSession();
    const user = sessionData.session?.user;
    if (!user) {
      setAuthState('signed-out');
      return;
    }
    setEmail(user.email ?? '');
    const { data, error } = await supabase
      .from('admin_users')
      .select('user_id')
      .eq('user_id', user.id)
      .maybeSingle();
    setAuthState(!error && data ? 'admin' : 'not-admin');
  }, []);

  useEffect(() => {
    void checkAdmin();
    if (!supabase) return;
    const { data: sub } = supabase.auth.onAuthStateChange(() => void checkAdmin());
    return () => sub.subscription.unsubscribe();
  }, [checkAdmin]);

  if (authState === 'checking') return <div className="loading">Checking admin access…</div>;
  if (authState === 'signed-out') return <LoginForm toast={toast} />;
  if (authState === 'not-admin') {
    return (
      <div className="login-wrap">
        <div className="login-card">
          <h2>Not an admin yet</h2>
          <p style={{ color: 'var(--muted)', lineHeight: 1.7 }}>
            You're signed in as <strong style={{ color: 'var(--ink)' }}>{email}</strong>, but
            this account is not on the admin allowlist. Run this once in the Supabase
            SQL Editor, then reload:
          </p>
          <pre
            className="mono"
            style={{
              background: 'var(--bg)', border: '1px solid var(--line)',
              borderRadius: 12, padding: 14, overflowX: 'auto', fontSize: 12,
            }}
          >{`insert into public.admin_users (user_id, email)
select id, email from auth.users
where email = '${email || 'you@example.com'}'
on conflict (user_id) do nothing;`}</pre>
          <button
            className="btn btn-ghost"
            onClick={async () => {
              await supabase?.auth.signOut();
              void checkAdmin();
            }}
          >
            Sign out
          </button>
        </div>
      </div>
    );
  }

  return (
    <DashboardInner
      demo={authState === 'demo'}
      email={email}
      settings={settings}
      onSettingsSaved={onSettingsSaved}
      onCatalogueChanged={onCatalogueChanged}
      toast={toast}
    />
  );
}

function LoginForm({ toast }: { toast: (m: string) => void }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!supabase) return;
    setBusy(true);
    setError('');
    const { error: err } = await supabase.auth.signInWithPassword({ email, password });
    setBusy(false);
    if (err) setError(err.message);
    else toast('Welcome back, admin');
  }

  return (
    <div className="login-wrap">
      <form className="login-card" onSubmit={submit}>
        <div className="hero-kicker">✦ Admin only ✦</div>
        <h2>Dashboard Login</h2>
        <p style={{ color: 'var(--muted)', lineHeight: 1.6 }}>
          Sign in with the Supabase Auth account you allowlisted as admin
          (README §3). There is no public sign-up.
        </p>
        <div style={{ display: 'grid', gap: 14, marginTop: 18 }}>
          <label className="field"><span>Email</span>
            <input className="input" type="email" required value={email}
              onChange={(e) => setEmail(e.target.value)} autoComplete="email" /></label>
          <label className="field"><span>Password</span>
            <input className="input" type="password" required value={password}
              onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" /></label>
        </div>
        {error && <div className="error-box">{error}</div>}
        <button className="btn" style={{ width: '100%', marginTop: 20 }} disabled={busy}>
          {busy && <span className="spinner" />} Sign in
        </button>
      </form>
    </div>
  );
}

function DashboardInner({
  demo,
  email,
  settings,
  onSettingsSaved,
  onCatalogueChanged,
  toast,
}: Props & { demo: boolean; email: string }) {
  const [tab, setTab] = useState<Tab>('overview');
  const [products, setProducts] = useState<Product[]>([]);
  const [orders, setOrders] = useState<Order[]>([]);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState<ProductDraft | null>(null);

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      const [p, o] = await Promise.all([fetchAllProducts(), fetchOrders()]);
      setProducts(p);
      setOrders(o);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to load dashboard data');
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const stats = useMemo(() => {
    const paidOrders = orders.filter(
      (o) => o.payment_status === 'paid' || o.payment_status === 'cod_pending',
    );
    const revenue = orders
      .filter((o) => o.payment_status === 'paid')
      .reduce((s, o) => s + o.total_paise, 0);
    const units = products.reduce(
      (s, p) => s + p.variants.reduce((a, v) => a + v.stock, 0),
      0,
    );
    const lowStock = products.flatMap((p) =>
      p.variants
        .filter((v) => v.stock <= 5)
        .map((v) => ({ product: p.name, size: v.size, stock: v.stock })),
    );
    return {
      revenue,
      orderCount: orders.length,
      openOrders: paidOrders.filter(
        (o) => !['delivered', 'cancelled'].includes(o.status),
      ).length,
      productCount: products.length,
      units,
      lowStock,
    };
  }, [orders, products]);

  return (
    <div className="dash">
      <aside className="dash-side">
        <div className="mono" style={{ fontSize: 11, letterSpacing: '0.24em', color: 'var(--muted)', padding: '0 16px 10px' }}>
          {demo ? 'DEMO DASHBOARD' : `ADMIN · ${email}`}
        </div>
        {(
          [
            ['overview', '◈ Overview'],
            ['products', '▦ Products & Inventory'],
            ['orders', '▤ Orders'],
            ['settings', '⚙ Store Settings'],
          ] as [Tab, string][]
        ).map(([key, label]) => (
          <button
            key={key}
            className={tab === key ? 'active' : ''}
            onClick={() => setTab(key)}
          >
            {label}
          </button>
        ))}
        {!demo && (
          <button
            style={{ marginTop: 'auto' }}
            onClick={async () => {
              await supabase?.auth.signOut();
              window.location.hash = '#/';
              window.location.reload();
            }}
          >
            Sign out
          </button>
        )}
      </aside>

      <main className="dash-main">
        {demo && (
          <div className="error-box" style={{ background: 'rgba(255,209,102,0.1)', borderColor: 'rgba(255,209,102,0.5)', color: '#ffd166' }}>
            Demo mode: edits save to this browser only. Set the Supabase env vars
            (README) for permanent products, uploads, orders and admin login.
          </div>
        )}
        {loading ? (
          <div className="loading">Loading dashboard…</div>
        ) : tab === 'overview' ? (
          <>
            <h2>Overview</h2>
            <p style={{ color: 'var(--muted)' }}>
              Real numbers only — revenue counts paid Razorpay orders; COD is
              tracked separately in Orders.
            </p>
            <div className="stat-grid">
              <div className="stat"><div className="num">{formatINR(stats.revenue)}</div><div className="label">Paid revenue</div></div>
              <div className="stat"><div className="num">{stats.orderCount}</div><div className="label">Total orders</div></div>
              <div className="stat"><div className="num">{stats.openOrders}</div><div className="label">Open orders</div></div>
              <div className="stat"><div className="num">{stats.productCount}</div><div className="label">Products</div></div>
              <div className="stat"><div className="num">{stats.units}</div><div className="label">Units in stock</div></div>
            </div>
            <div className="panel">
              <h3>Low stock (≤ 5 units)</h3>
              {stats.lowStock.length === 0 ? (
                <p style={{ color: 'var(--muted)' }}>All sizes are healthy.</p>
              ) : (
                <div className="table-wrap"><table>
                  <thead><tr><th>Product</th><th>Size</th><th>Stock</th></tr></thead>
                  <tbody>
                    {stats.lowStock.map((r, i) => (
                      <tr key={i}>
                        <td>{r.product}</td><td>{r.size}</td>
                        <td><span className="pill pink">{r.stock}</span></td>
                      </tr>
                    ))}
                  </tbody>
                </table></div>
              )}
            </div>
            <div className="panel">
              <h3>Latest orders</h3>
              {orders.length === 0 ? (
                <p style={{ color: 'var(--muted)' }}>
                  No orders yet{demo ? ' (demo mode has no order backend)' : ''}.
                </p>
              ) : (
                <OrdersTable orders={orders.slice(0, 5)} onChanged={reload} toast={toast} compact />
              )}
            </div>
          </>
        ) : tab === 'products' ? (
          <>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 14, flexWrap: 'wrap' }}>
              <h2>Products</h2>
              <button
                className="btn"
                onClick={() =>
                  setEditing({
                    id: '', slug: '', name: '', description: '', category: 'Drop 01',
                    pricePaise: 149900, compareAtPaise: null, imageUrl: '', images: [],
                    colorways: [], badge: '', isActive: true,
                    sortOrder: products.length + 1,
                    variants: ['S', 'M', 'L', 'XL'].map((size) => ({ size, stock: 10 })),
                  })
                }
              >
                + Add product
              </button>
            </div>
            <p style={{ color: 'var(--muted)' }}>
              Edit prices, photos, sizes and stock. Changes go live on the
              storefront immediately{demo ? ' (demo: this browser only)' : ''}.
            </p>
            <div className="panel">
              <div className="table-wrap"><table>
                <thead>
                  <tr><th>Product</th><th>Category</th><th>Price</th><th>Stock by size</th><th>Status</th><th></th></tr>
                </thead>
                <tbody>
                  {products.map((p) => (
                    <tr key={p.id}>
                      <td>
                        <div className="row-flex">
                          <div className="thumb-sm"><ProductArt product={p} /></div>
                          <div>
                            <strong>{p.name}</strong>
                            <div style={{ color: 'var(--muted)', fontSize: 12 }}>{p.colorways.join(' · ')}</div>
                          </div>
                        </div>
                      </td>
                      <td>{p.category}</td>
                      <td>{formatINR(p.pricePaise)}</td>
                      <td className="mono" style={{ fontSize: 12 }}>
                        {p.variants.map((v) => `${v.size}:${v.stock}`).join('  ') || '—'}
                      </td>
                      <td>
                        <span className={`pill ${p.isActive ? 'green' : 'pink'}`}>
                          {p.isActive ? 'Live' : 'Draft'}
                        </span>
                      </td>
                      <td style={{ whiteSpace: 'nowrap' }}>
                        <button
                          className="btn btn-ghost btn-sm"
                          onClick={() =>
                            setEditing({
                              ...p,
                              variants: p.variants.map((v) => ({
                                id: v.id, size: v.size, stock: v.stock,
                              })),
                            })
                          }
                        >
                          Edit
                        </button>{' '}
                        <button
                          className="btn btn-danger btn-sm"
                          onClick={async () => {
                            if (!window.confirm(`Delete ${p.name}? This cannot be undone.`)) return;
                            try {
                              await deleteProduct(p.id);
                              toast(`${p.name} deleted`);
                              await reload();
                              onCatalogueChanged();
                            } catch (err) {
                              toast(err instanceof Error ? err.message : 'Delete failed');
                            }
                          }}
                        >
                          Delete
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table></div>
            </div>
          </>
        ) : tab === 'orders' ? (
          <>
            <h2>Orders</h2>
            <p style={{ color: 'var(--muted)' }}>
              COD + Razorpay orders with customer details. Update fulfilment
              status as you pack and ship.
            </p>
            <div className="panel">
              {orders.length === 0 ? (
                <p style={{ color: 'var(--muted)' }}>
                  No orders yet{demo ? ' — demo mode does not create real orders' : ''}.
                </p>
              ) : (
                <OrdersTable orders={orders} onChanged={reload} toast={toast} />
              )}
            </div>
          </>
        ) : (
          <SettingsForm
            settings={settings}
            toast={toast}
            onSaved={(s) => {
              onSettingsSaved(s);
              toast('Store settings saved — storefront updated');
            }}
          />
        )}
      </main>

      {editing && (
        <ProductEditor
          draft={editing}
          onClose={() => setEditing(null)}
          onSaved={async (name) => {
            setEditing(null);
            toast(`${name} saved`);
            await reload();
            onCatalogueChanged();
          }}
          toast={toast}
        />
      )}
    </div>
  );
}

function OrdersTable({
  orders,
  onChanged,
  toast,
  compact,
}: {
  orders: Order[];
  onChanged: () => Promise<void>;
  toast: (m: string) => void;
  compact?: boolean;
}) {
  const [expanded, setExpanded] = useState<string | null>(null);
  const statuses = ['pending', 'confirmed', 'packed', 'shipped', 'delivered', 'cancelled'];
  return (
    <div className="table-wrap"><table>
      <thead>
        <tr>
          <th>Order</th><th>Customer</th><th>Items</th><th>Total</th>
          <th>Payment</th><th>Status</th>{!compact && <th></th>}
        </tr>
      </thead>
      <tbody>
        {orders.map((o) => (
          <>
            <tr key={o.id}>
              <td>
                <strong>{o.order_number}</strong>
                <div style={{ color: 'var(--muted)', fontSize: 12 }}>
                  {new Date(o.created_at).toLocaleString('en-IN')}
                </div>
              </td>
              <td>
                {o.customer_name}
                <div style={{ color: 'var(--muted)', fontSize: 12 }}>
                  {o.customer_phone} · {o.city} {o.pincode}
                </div>
              </td>
              <td>{(o.items ?? []).reduce((s, i) => s + i.quantity, 0)}</td>
              <td>{formatINR(o.total_paise)}</td>
              <td>
                <span className={`pill ${o.payment_status === 'paid' ? 'green' : o.payment_status === 'failed' ? 'pink' : 'cyan'}`}>
                  {o.payment_method.toUpperCase()} · {o.payment_status.replace('_', ' ')}
                </span>
              </td>
              <td>
                <select
                  className="select"
                  style={{ padding: '7px 10px' }}
                  value={o.status}
                  aria-label={`Status for ${o.order_number}`}
                  onChange={async (e) => {
                    try {
                      await updateOrderStatus(o.id, { status: e.target.value });
                      toast(`${o.order_number} → ${e.target.value}`);
                      await onChanged();
                    } catch (err) {
                      toast(err instanceof Error ? err.message : 'Update failed');
                    }
                  }}
                >
                  {statuses.map((s) => (
                    <option key={s} value={s}>{s}</option>
                  ))}
                </select>
              </td>
              {!compact && (
                <td>
                  <button
                    className="btn btn-ghost btn-sm"
                    onClick={() => setExpanded(expanded === o.id ? null : o.id)}
                  >
                    {expanded === o.id ? 'Hide' : 'Details'}
                  </button>
                </td>
              )}
            </tr>
            {expanded === o.id && !compact && (
              <tr key={`${o.id}-detail`}>
                <td colSpan={7} style={{ background: 'var(--bg-2)' }}>
                  <div style={{ display: 'grid', gap: 6, padding: '6px 2px' }}>
                    {(o.items ?? []).map((i) => (
                      <div key={i.id} className="row-flex" style={{ justifyContent: 'space-between' }}>
                        <span>{i.product_name} · Size {i.size} × {i.quantity}</span>
                        <span>{formatINR(i.unit_price_paise * i.quantity)}</span>
                      </div>
                    ))}
                    <div style={{ color: 'var(--muted)', fontSize: 13 }}>
                      Ship to: {o.address_line}, {o.city}, {o.state} {o.pincode}
                      {o.customer_email ? ` · ${o.customer_email}` : ''}
                      {o.promo_code ? ` · Promo ${o.promo_code}` : ''}
                      {o.razorpay_payment_id ? ` · Razorpay ${o.razorpay_payment_id}` : ''}
                    </div>
                    <div style={{ color: 'var(--muted)', fontSize: 13 }}>
                      Subtotal {formatINR(o.subtotal_paise)} · Discount −
                      {formatINR(o.discount_paise)} · Shipping {formatINR(o.shipping_paise)}
                    </div>
                  </div>
                </td>
              </tr>
            )}
          </>
        ))}
      </tbody>
    </table></div>
  );
}

function ProductEditor({
  draft: initial,
  onClose,
  onSaved,
  toast,
}: {
  draft: ProductDraft;
  onClose: () => void;
  onSaved: (name: string) => void;
  toast: (m: string) => void;
}) {
  const [draft, setDraft] = useState<ProductDraft>(initial);
  const [priceRupees, setPriceRupees] = useState(String(initial.pricePaise / 100));
  const [compareRupees, setCompareRupees] = useState(
    initial.compareAtPaise ? String(initial.compareAtPaise / 100) : '',
  );
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState('');

  const set = <K extends keyof ProductDraft>(key: K, value: ProductDraft[K]) =>
    setDraft((d) => ({ ...d, [key]: value }));

  async function handleUpload(file: File | undefined) {
    if (!file) return;
    setUploading(true);
    setError('');
    try {
      const url = await uploadProductImage(file);
      set('imageUrl', url);
      toast('Photo uploaded');
    } catch (err) {
      setError(
        err instanceof Error
          ? `Upload failed: ${err.message}. Check the product-images bucket + policies (schema.sql).`
          : 'Upload failed',
      );
    } finally {
      setUploading(false);
    }
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const price = Math.round(parseFloat(priceRupees) * 100);
    const compare = compareRupees
      ? Math.round(parseFloat(compareRupees) * 100)
      : null;
    if (!draft.name.trim() || !(price > 0)) {
      setError('Name and a price above ₹0 are required.');
      return;
    }
    const slug =
      draft.slug.trim() ||
      draft.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    setBusy(true);
    setError('');
    try {
      const saved = await saveProduct({
        ...draft,
        slug,
        pricePaise: price,
        compareAtPaise: compare && compare >= price ? compare : null,
        variants: draft.variants.filter((v) => v.size.trim()),
      });
      onSaved(saved.name);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Save failed');
    } finally {
      setBusy(false);
    }
  }

  const previewProduct: Product = {
    ...draft,
    pricePaise: Math.round(parseFloat(priceRupees || '0') * 100) || 0,
    variants: draft.variants.map((v, i) => ({
      id: v.id ?? `tmp-${i}`, size: v.size, stock: v.stock,
    })),
  };

  return (
    <>
      <div className="scrim" onClick={onClose} />
      <div className="modal" role="dialog" aria-modal="true" aria-label="Edit product">
        <div className="modal-card" style={{ width: 'min(760px, 100%)' }}>
          <div className="modal-head">
            <h3>{initial.id ? 'Edit Product' : 'Add Product'}</h3>
            <button className="close-btn" onClick={onClose} aria-label="Close editor">✕</button>
          </div>
          <form onSubmit={submit} style={{ padding: 24 }}>
            <div style={{ display: 'grid', gridTemplateColumns: '170px 1fr', gap: 20, marginBottom: 20 }}>
              <div className="card-art" style={{ borderRadius: 16, aspectRatio: '4/4.6' }}>
                <ProductArt product={previewProduct} />
              </div>
              <div style={{ display: 'grid', gap: 12, alignContent: 'start' }}>
                <label className="field"><span>Clothing photo (Supabase Storage)</span>
                  <input
                    className="input" type="file" accept="image/jpeg,image/png,image/webp,image/avif"
                    disabled={uploading}
                    onChange={(e) => void handleUpload(e.target.files?.[0])}
                  /></label>
                {uploading && <div className="mono" style={{ fontSize: 12 }}>Uploading…</div>}
                <label className="field"><span>…or image URL</span>
                  <input className="input" value={draft.imageUrl}
                    placeholder="Leave blank for generated neon artwork"
                    onChange={(e) => set('imageUrl', e.target.value)} /></label>
              </div>
            </div>

            <div className="form-grid">
              <label className="field"><span>Name *</span>
                <input className="input" required value={draft.name}
                  onChange={(e) => set('name', e.target.value)} /></label>
              <label className="field"><span>Category *</span>
                <input className="input" required value={draft.category}
                  onChange={(e) => set('category', e.target.value)} /></label>
              <label className="field"><span>Price (₹) *</span>
                <input className="input" required inputMode="decimal" value={priceRupees}
                  onChange={(e) => setPriceRupees(e.target.value)} /></label>
              <label className="field"><span>Compare-at price (₹)</span>
                <input className="input" inputMode="decimal" value={compareRupees}
                  onChange={(e) => setCompareRupees(e.target.value)} /></label>
              <label className="field"><span>Colourways (comma separated)</span>
                <input className="input" value={draft.colorways.join(', ')}
                  onChange={(e) =>
                    set('colorways', e.target.value.split(',').map((s) => s.trim()).filter(Boolean))
                  } /></label>
              <label className="field"><span>Badge (e.g. LIMITED)</span>
                <input className="input" value={draft.badge}
                  onChange={(e) => set('badge', e.target.value)} /></label>
              <label className="field full"><span>Description</span>
                <textarea className="input" value={draft.description}
                  onChange={(e) => set('description', e.target.value)} /></label>
              <label className="field"><span>Sort order</span>
                <input className="input" type="number" value={draft.sortOrder}
                  onChange={(e) => set('sortOrder', parseInt(e.target.value) || 0)} /></label>
              <label className="field"><span>Visibility</span>
                <select className="input" value={draft.isActive ? 'live' : 'draft'}
                  onChange={(e) => set('isActive', e.target.value === 'live')}>
                  <option value="live">Live on storefront</option>
                  <option value="draft">Draft (hidden)</option>
                </select></label>
            </div>

            <div className="field-label">Sizes & inventory</div>
            <div style={{ marginTop: 12 }}>
              {draft.variants.map((v, i) => (
                <div className="variant-row" key={v.id ?? i}>
                  <input
                    className="input" value={v.size} aria-label="Size"
                    onChange={(e) =>
                      set('variants', draft.variants.map((x, j) =>
                        j === i ? { ...x, size: e.target.value.toUpperCase() } : x))
                    }
                  />
                  <input
                    className="input" type="number" min={0} value={v.stock}
                    aria-label={`Stock for size ${v.size}`}
                    onChange={(e) =>
                      set('variants', draft.variants.map((x, j) =>
                        j === i ? { ...x, stock: Math.max(0, parseInt(e.target.value) || 0) } : x))
                    }
                  />
                  <button
                    type="button" className="btn btn-danger btn-sm"
                    onClick={() => set('variants', draft.variants.filter((_, j) => j !== i))}
                  >
                    Remove
                  </button>
                </div>
              ))}
              <button
                type="button" className="btn btn-ghost btn-sm"
                onClick={() => set('variants', [...draft.variants, { size: '', stock: 0 }])}
              >
                + Add size
              </button>
            </div>

            {error && <div className="error-box">{error}</div>}
            <div style={{ display: 'flex', gap: 10, marginTop: 22 }}>
              <button className="btn" style={{ flex: 1 }} disabled={busy || uploading}>
                {busy && <span className="spinner" />} Save product
              </button>
              <button type="button" className="btn btn-ghost" onClick={onClose}>Cancel</button>
            </div>
          </form>
        </div>
      </div>
    </>
  );
}

function SettingsForm({
  settings: initial,
  onSaved,
  toast,
}: {
  settings: StoreSettings;
  onSaved: (s: StoreSettings) => void;
  toast: (m: string) => void;
}) {
  const [form, setForm] = useState<StoreSettings>(initial);
  const [busy, setBusy] = useState(false);
  const set = <K extends keyof StoreSettings>(key: K, value: StoreSettings[K]) =>
    setForm((f) => ({ ...f, [key]: value }));

  const countdownLocal = form.countdownEndsAt
    ? new Date(form.countdownEndsAt).toISOString().slice(0, 16)
    : '';

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      await saveSettings(form);
      document.documentElement.style.setProperty('--accent', form.accentColor);
      onSaved(form);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Settings save failed');
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <h2>Store Settings</h2>
      <p style={{ color: 'var(--muted)' }}>
        Brand, hero, ticker, countdown and promo — saved to Supabase and live
        on the storefront instantly.
      </p>
      <form className="panel" onSubmit={submit}>
        <div className="form-grid">
          <label className="field"><span>Store name</span>
            <input className="input" value={form.storeName}
              onChange={(e) => set('storeName', e.target.value)} /></label>
          <label className="field"><span>Accent colour</span>
            <span style={{ display: 'flex', gap: 10 }}>
              <input type="color" value={form.accentColor}
                style={{ width: 54, height: 46, border: '1px solid var(--line)', borderRadius: 12, background: 'var(--panel)', padding: 4 }}
                onChange={(e) => set('accentColor', e.target.value)} />
              <input className="input" value={form.accentColor}
                onChange={(e) => set('accentColor', e.target.value)} />
            </span></label>
          <label className="field full"><span>Hero title</span>
            <input className="input" value={form.heroTitle}
              onChange={(e) => set('heroTitle', e.target.value)} /></label>
          <label className="field full"><span>Hero subtitle</span>
            <input className="input" value={form.heroSubtitle}
              onChange={(e) => set('heroSubtitle', e.target.value)} /></label>
          <label className="field full"><span>Ticker text</span>
            <input className="input" value={form.tickerText}
              onChange={(e) => set('tickerText', e.target.value)} /></label>
          <label className="field"><span>Countdown ends</span>
            <input className="input" type="datetime-local" value={countdownLocal}
              onChange={(e) =>
                set('countdownEndsAt', e.target.value ? new Date(e.target.value).toISOString() : null)
              } /></label>
          <label className="field"><span>Promo code</span>
            <input className="input" value={form.promoCode}
              onChange={(e) => set('promoCode', e.target.value.toUpperCase())} /></label>
          <label className="field"><span>Promo % off</span>
            <input className="input" type="number" min={0} max={90} value={form.promoPercent}
              onChange={(e) => set('promoPercent', parseInt(e.target.value) || 0)} /></label>
          <label className="field"><span>Free shipping over (₹)</span>
            <input className="input" type="number" min={0}
              value={form.freeShippingThresholdPaise / 100}
              onChange={(e) =>
                set('freeShippingThresholdPaise', Math.round((parseFloat(e.target.value) || 0) * 100))
              } /></label>
          <label className="field"><span>Shipping fee (₹)</span>
            <input className="input" type="number" min={0}
              value={form.shippingFeePaise / 100}
              onChange={(e) =>
                set('shippingFeePaise', Math.round((parseFloat(e.target.value) || 0) * 100))
              } /></label>
        </div>

        <div
          style={{
            marginTop: 22, borderRadius: 16, padding: 22, overflow: 'hidden',
            background: 'linear-gradient(140deg,#160a33,#2b0a4a)',
            border: '1px solid var(--line)',
          }}
        >
          <div className="mono" style={{ fontSize: 11, letterSpacing: '0.24em', color: form.accentColor }}>
            LIVE PREVIEW · {form.storeName}
          </div>
          <div style={{ fontFamily: 'var(--font-display)', fontSize: 'clamp(30px,5vw,52px)', textTransform: 'uppercase', lineHeight: 1.02, margin: '10px 0 6px' }}>
            {form.heroTitle}
          </div>
          <div style={{ color: 'var(--muted)' }}>{form.heroSubtitle}</div>
          <div className="mono" style={{ marginTop: 14, fontSize: 12, color: form.accentColor }}>
            {form.tickerText}
          </div>
        </div>

        <button className="btn" style={{ marginTop: 22 }} disabled={busy}>
          {busy && <span className="spinner" />} Save settings
        </button>
      </form>
    </>
  );
}
