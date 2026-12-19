import type { Product, StoreSettings } from '../types';

/**
 * DEMO-ONLY starter data, used solely when Supabase env vars are absent so
 * the design can be previewed locally. In production (env vars set on
 * Cloudflare Pages) the storefront and dashboard read/write Supabase only.
 * Mirrors supabase/seed.sql.
 */

export const demoSettings: StoreSettings = {
  storeName: 'VOID DISTRICT',
  heroTitle: 'STREETWEAR FROM THE FUTURE',
  heroSubtitle: 'Limited drops. Neon energy. No restocks.',
  accentColor: '#c8ff00',
  tickerText:
    'DROP 01 LIVE ✦ FREE SHIPPING OVER ₹1,999 ✦ COD AVAILABLE ✦ USE VOID10 FOR 10% OFF ✦',
  countdownEndsAt: new Date(Date.now() + 1000 * 60 * 60 * 49).toISOString(),
  promoCode: 'VOID10',
  promoPercent: 10,
  freeShippingThresholdPaise: 199900,
  shippingFeePaise: 9900,
};

const sizes = (stock: number[]) =>
  ['S', 'M', 'L', 'XL'].map((size, i) => ({
    id: '',
    size,
    stock: stock[i] ?? 0,
  }));

function demoProduct(
  n: number,
  slug: string,
  name: string,
  category: string,
  price: number,
  compareAt: number | null,
  colorways: string[],
  badge: string,
  description: string,
): Product {
  const id = `demo-${n}`;
  return {
    id,
    slug,
    name,
    description,
    category,
    pricePaise: price,
    compareAtPaise: compareAt,
    imageUrl: '',
    images: [],
    colorways,
    badge,
    isActive: true,
    sortOrder: n,
    variants: sizes([12, 20, 18, 10]).map((v) => ({
      ...v,
      id: `${id}-${v.size}`,
    })),
  };
}

export const demoProducts: Product[] = [
  demoProduct(1, 'neon-void-hoodie', 'NEON VOID HOODIE', 'Hoodies', 299900, 399900,
    ['Void Black', 'Acid Lime'], 'DROP 01',
    'Heavyweight 400 GSM fleece hoodie with reflective void graphic. Oversized drop-shoulder fit.'),
  demoProduct(2, 'glitch-cargo-pants', 'GLITCH CARGO PANTS', 'Bottoms', 249900, 319900,
    ['Graphite', 'Olive Drab'], 'HOT',
    'Six-pocket utility cargos with glitch-stitch detailing and adjustable bungee hems.'),
  demoProduct(3, 'cyber-puffer-jacket', 'CYBER PUFFER JACKET', 'Jackets', 499900, 649900,
    ['Chrome Silver', 'Void Black'], 'LIMITED',
    'Cropped high-shine puffer with holographic lining. Loud enough for every feed.'),
  demoProduct(4, 'static-oversized-tee', 'STATIC OVERSIZED TEE', 'Tees', 129900, 179900,
    ['Washed White', 'Void Black', 'Acid Lime'], '',
    '240 GSM boxy tee with static-noise chest print. Pre-shrunk and bio-washed.'),
  demoProduct(5, 'orbit-graphic-tee', 'ORBIT GRAPHIC TEE', 'Tees', 119900, null,
    ['Void Black', 'Stone'], '',
    'Orbital ring graphic printed front and back on heavyweight cotton.'),
  demoProduct(6, 'district-denim-jacket', 'DISTRICT DENIM JACKET', 'Jackets', 349900, 449900,
    ['Washed Black'], 'DROP 01',
    'Washed black trucker jacket with embroidered district patch.'),
  demoProduct(7, 'pulse-track-joggers', 'PULSE TRACK JOGGERS', 'Bottoms', 179900, 229900,
    ['Void Black', 'Navy Pulse'], '',
    'Tapered track joggers with pulse-line side tape and zip pockets.'),
  demoProduct(8, 'holo-windbreaker', 'HOLO WINDBREAKER', 'Jackets', 279900, null,
    ['Holo Shift'], 'LIMITED',
    'Iridescent shell windbreaker that shifts colour as you move.'),
  demoProduct(9, 'void-logo-sweatshirt', 'VOID LOGO SWEATSHIRT', 'Hoodies', 199900, 259900,
    ['Bone', 'Void Black'], '',
    'Brushed-fleece crewneck with tonal void embroidery.'),
];

const LS_KEY = 'void-district-demo-v1';

export interface DemoState {
  products: Product[];
  settings: StoreSettings;
}

export function loadDemoState(): DemoState {
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (raw) return JSON.parse(raw) as DemoState;
  } catch {
    /* fall through to defaults */
  }
  return { products: demoProducts, settings: demoSettings };
}

export function saveDemoState(state: DemoState) {
  try {
    localStorage.setItem(LS_KEY, JSON.stringify(state));
  } catch {
    /* storage unavailable */
  }
}
