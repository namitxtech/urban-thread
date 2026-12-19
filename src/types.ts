export interface Variant {
  id: string;
  size: string;
  stock: number;
  sku?: string | null;
}

export interface Product {
  id: string;
  slug: string;
  name: string;
  description: string;
  category: string;
  pricePaise: number;
  compareAtPaise: number | null;
  imageUrl: string;
  images: string[];
  colorways: string[];
  badge: string;
  isActive: boolean;
  sortOrder: number;
  variants: Variant[];
}

export interface StoreSettings {
  storeName: string;
  heroTitle: string;
  heroSubtitle: string;
  accentColor: string;
  tickerText: string;
  countdownEndsAt: string | null;
  promoCode: string;
  promoPercent: number;
  freeShippingThresholdPaise: number;
  shippingFeePaise: number;
}

export type PaymentMethod = 'cod' | 'razorpay';

export interface CartLine {
  productId: string;
  variantId: string;
  name: string;
  size: string;
  pricePaise: number;
  imageUrl: string;
  quantity: number;
  maxStock: number;
}

export interface Customer {
  name: string;
  phone: string;
  email: string;
  address_line: string;
  city: string;
  state: string;
  pincode: string;
}

export interface Order {
  id: string;
  order_number: string;
  customer_name: string;
  customer_phone: string;
  customer_email: string;
  address_line: string;
  city: string;
  state: string;
  pincode: string;
  payment_method: PaymentMethod;
  payment_status: string;
  status: string;
  subtotal_paise: number;
  discount_paise: number;
  shipping_paise: number;
  total_paise: number;
  promo_code: string;
  razorpay_order_id: string | null;
  razorpay_payment_id: string | null;
  created_at: string;
  items?: OrderItem[];
}

export interface OrderItem {
  id: string;
  product_name: string;
  size: string;
  unit_price_paise: number;
  quantity: number;
}
