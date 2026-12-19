import { supabase, isSupabaseConfigured } from './supabase';
import { loadDemoState, saveDemoState } from './demoData';
import type {
  Customer,
  Order,
  PaymentMethod,
  Product,
  StoreSettings,
} from '../types';

/**
 * Data layer. Production path = Supabase (products/settings/orders) +
 * Cloudflare Pages Functions (/api/*) for checkout. Demo path (no Supabase
 * env) = localStorage starter data, used only for design preview.
 */

export { isSupabaseConfigured };

/* eslint-disable @typescript-eslint/no-explicit-any */
function mapProduct(row: any): Product {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    description: row.description ?? '',
    category: row.category ?? 'Drop 01',
    pricePaise: row.price_paise,
    compareAtPaise: row.compare_at_paise ?? null,
    imageUrl: row.image_url ?? '',
    images: row.images ?? [],
    colorways: row.colorways ?? [],
    badge: row.badge ?? '',
    isActive: row.is_active,
    sortOrder: row.sort_order ?? 0,
    variants: (row.product_variants ?? [])
      .map((v: any) => ({ id: v.id, size: v.size, stock: v.stock, sku: v.sku }))
      .sort((a: any, b: any) =>
        ['XS', 'S', 'M', 'L', 'XL', 'XXL'].indexOf(a.size) -
        ['XS', 'S', 'M', 'L', 'XL', 'XXL'].indexOf(b.size)),
  };
}

function mapSettings(row: any): StoreSettings {
  return {
    storeName: row.store_name,
    heroTitle: row.hero_title,
    heroSubtitle: row.hero_subtitle,
    accentColor: row.accent_color,
    tickerText: row.ticker_text,
    countdownEndsAt: row.countdown_ends_at,
    promoCode: row.promo_code,
    promoPercent: row.promo_percent,
    freeShippingThresholdPaise: row.free_shipping_threshold_paise,
    shippingFeePaise: row.shipping_fee_paise,
  };
}

export async function fetchStorefront(): Promise<{
  products: Product[];
  settings: StoreSettings;
}> {
  if (!supabase) {
    const demo = loadDemoState();
    return {
      products: demo.products.filter((p) => p.isActive),
      settings: demo.settings,
    };
  }
  const [productsRes, settingsRes] = await Promise.all([
    supabase
      .from('products')
      .select('*, product_variants(*)')
      .eq('is_active', true)
      .order('sort_order', { ascending: true }),
    supabase.from('store_settings').select('*').eq('id', 1).single(),
  ]);
  if (productsRes.error) throw productsRes.error;
  if (settingsRes.error) throw settingsRes.error;
  return {
    products: (productsRes.data ?? []).map(mapProduct),
    settings: mapSettings(settingsRes.data),
  };
}

/** Admin: all products including drafts. */
export async function fetchAllProducts(): Promise<Product[]> {
  if (!supabase) return loadDemoState().products;
  const { data, error } = await supabase
    .from('products')
    .select('*, product_variants(*)')
    .order('sort_order', { ascending: true });
  if (error) throw error;
  return (data ?? []).map(mapProduct);
}

export async function saveSettings(settings: StoreSettings): Promise<void> {
  if (!supabase) {
    const demo = loadDemoState();
    demo.settings = settings;
    saveDemoState(demo);
    return;
  }
  const { error } = await supabase
    .from('store_settings')
    .update({
      store_name: settings.storeName,
      hero_title: settings.heroTitle,
      hero_subtitle: settings.heroSubtitle,
      accent_color: settings.accentColor,
      ticker_text: settings.tickerText,
      countdown_ends_at: settings.countdownEndsAt,
      promo_code: settings.promoCode,
      promo_percent: settings.promoPercent,
      free_shipping_threshold_paise: settings.freeShippingThresholdPaise,
      shipping_fee_paise: settings.shippingFeePaise,
    })
    .eq('id', 1);
  if (error) throw error;
}

export interface ProductDraft extends Omit<Product, 'variants'> {
  variants: { id?: string; size: string; stock: number }[];
}

export async function saveProduct(draft: ProductDraft): Promise<Product> {
  if (!supabase) {
    const demo = loadDemoState();
    const id = draft.id || `demo-${Date.now()}`;
    const saved: Product = {
      ...draft,
      id,
      variants: draft.variants.map((v) => ({
        id: v.id || `${id}-${v.size}`,
        size: v.size,
        stock: v.stock,
      })),
    };
    const idx = demo.products.findIndex((p) => p.id === id);
    if (idx >= 0) demo.products[idx] = saved;
    else demo.products.push(saved);
    saveDemoState(demo);
    return saved;
  }

  const row = {
    slug: draft.slug,
    name: draft.name,
    description: draft.description,
    category: draft.category,
    price_paise: draft.pricePaise,
    compare_at_paise: draft.compareAtPaise,
    image_url: draft.imageUrl,
    images: draft.images,
    colorways: draft.colorways,
    badge: draft.badge,
    is_active: draft.isActive,
    sort_order: draft.sortOrder,
  };
  let productId = draft.id;
  if (productId) {
    const { error } = await supabase.from('products').update(row).eq('id', productId);
    if (error) throw error;
  } else {
    const { data, error } = await supabase
      .from('products').insert(row).select('id').single();
    if (error) throw error;
    productId = data.id;
  }

  // Upsert variants, then delete sizes the admin removed.
  const keepIds: string[] = [];
  for (const v of draft.variants) {
    if (v.id) {
      const { error } = await supabase
        .from('product_variants')
        .update({ size: v.size, stock: v.stock })
        .eq('id', v.id);
      if (error) throw error;
      keepIds.push(v.id);
    } else {
      const { data, error } = await supabase
        .from('product_variants')
        .insert({ product_id: productId, size: v.size, stock: v.stock })
        .select('id').single();
      if (error) throw error;
      keepIds.push(data.id);
    }
  }
  const { data: existing, error: exErr } = await supabase
    .from('product_variants').select('id').eq('product_id', productId);
  if (exErr) throw exErr;
  const toDelete = (existing ?? [])
    .map((r: any) => r.id)
    .filter((id: string) => !keepIds.includes(id));
  if (toDelete.length) {
    const { error } = await supabase
      .from('product_variants').delete().in('id', toDelete);
    if (error) throw error;
  }

  const all = await fetchAllProducts();
  const saved = all.find((p) => p.id === productId);
  if (!saved) throw new Error('Product saved but could not be reloaded');
  return saved;
}

export async function deleteProduct(id: string): Promise<void> {
  if (!supabase) {
    const demo = loadDemoState();
    demo.products = demo.products.filter((p) => p.id !== id);
    saveDemoState(demo);
    return;
  }
  const { error } = await supabase.from('products').delete().eq('id', id);
  if (error) throw error;
}

/** Upload a clothing photo to Supabase Storage; returns its public URL. */
export async function uploadProductImage(file: File): Promise<string> {
  if (!supabase) {
    // Demo mode: inline preview only, nothing is uploaded anywhere.
    return await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as string);
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
  }
  const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, '-').toLowerCase();
  const path = `products/${crypto.randomUUID()}-${safeName}`;
  const { error } = await supabase.storage
    .from('product-images')
    .upload(path, file, { cacheControl: '31536000', upsert: false });
  if (error) throw error;
  const { data } = supabase.storage.from('product-images').getPublicUrl(path);
  return data.publicUrl;
}

export async function fetchOrders(): Promise<Order[]> {
  if (!supabase) return [];
  const { data, error } = await supabase
    .from('orders')
    .select('*, items:order_items(*)')
    .order('created_at', { ascending: false })
    .limit(200);
  if (error) throw error;
  return (data ?? []) as Order[];
}

export async function updateOrderStatus(
  orderId: string,
  patch: { status?: string; payment_status?: string },
): Promise<void> {
  if (!supabase) return;
  const { error } = await supabase.from('orders').update(patch).eq('id', orderId);
  if (error) throw error;
}

/* ── Checkout (server-side via Cloudflare Pages Functions) ───────────────── */

export interface CheckoutResult {
  orderNumber: string;
  totalPaise: number;
  demo?: boolean;
}

declare global {
  interface Window {
    Razorpay?: new (options: Record<string, unknown>) => { open: () => void };
  }
}

function loadRazorpayScript(): Promise<void> {
  return new Promise((resolve, reject) => {
    if (window.Razorpay) return resolve();
    const script = document.createElement('script');
    script.src = 'https://checkout.razorpay.com/v1/checkout.js';
    script.onload = () => resolve();
    script.onerror = () => reject(new Error('Could not load Razorpay checkout'));
    document.body.appendChild(script);
  });
}

export async function checkout(args: {
  customer: Customer;
  items: { variantId: string; quantity: number }[];
  paymentMethod: PaymentMethod;
  promoCode: string;
  storeName: string;
}): Promise<CheckoutResult> {
  if (!isSupabaseConfigured) {
    // DEMO checkout: simulated locally, clearly flagged to the UI.
    await new Promise((r) => setTimeout(r, 700));
    return {
      orderNumber: 'DEMO-' + Math.floor(1000 + Math.random() * 9000),
      totalPaise: 0,
      demo: true,
    };
  }

  const res = await fetch('/api/orders', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      customer: args.customer,
      items: args.items.map((i) => ({
        variant_id: i.variantId,
        quantity: i.quantity,
      })),
      payment_method: args.paymentMethod,
      promo_code: args.promoCode,
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || 'Checkout failed. Please try again.');
  }

  if (args.paymentMethod === 'cod') {
    return { orderNumber: data.order_number, totalPaise: data.total_paise };
  }

  // Razorpay: server created the DB order + Razorpay order. Open checkout,
  // then verify the signature server-side before treating it as paid.
  await loadRazorpayScript();
  return await new Promise<CheckoutResult>((resolve, reject) => {
    const rzp = new window.Razorpay!({
      key: data.razorpay_key_id,
      amount: data.total_paise,
      currency: 'INR',
      name: args.storeName,
      description: `Order ${data.order_number}`,
      order_id: data.razorpay_order_id,
      prefill: {
        name: args.customer.name,
        email: args.customer.email,
        contact: args.customer.phone,
      },
      theme: { color: '#c8ff00' },
      modal: {
        ondismiss: () =>
          reject(new Error(
            'Payment window closed. Your order is saved as unpaid — ' +
            'contact us or retry checkout.',
          )),
      },
      handler: async (response: {
        razorpay_order_id: string;
        razorpay_payment_id: string;
        razorpay_signature: string;
      }) => {
        try {
          const verifyRes = await fetch('/api/razorpay/verify', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(response),
          });
          const verifyData = await verifyRes.json().catch(() => ({}));
          if (!verifyRes.ok) {
            throw new Error(verifyData.error || 'Payment verification failed');
          }
          resolve({
            orderNumber: verifyData.order_number ?? data.order_number,
            totalPaise: data.total_paise,
          });
        } catch (err) {
          reject(err);
        }
      },
    });
    rzp.open();
  });
}
