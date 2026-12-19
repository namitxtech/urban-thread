import type { CartLine, StoreSettings } from '../types';

export function formatINR(paise: number): string {
  return '₹' + Math.round(paise / 100).toLocaleString('en-IN');
}

export interface Totals {
  subtotal: number;
  discount: number;
  shipping: number;
  total: number;
  promoApplied: boolean;
}

/** Display-side totals. The server recomputes these from the DB at checkout —
 *  these numbers are never trusted for charging. */
export function cartTotals(
  lines: CartLine[],
  settings: StoreSettings,
  promoInput: string,
): Totals {
  const subtotal = lines.reduce((s, l) => s + l.pricePaise * l.quantity, 0);
  const promoApplied =
    promoInput.trim().toUpperCase() === settings.promoCode.toUpperCase() &&
    settings.promoCode !== '' &&
    subtotal > 0;
  const discount = promoApplied
    ? Math.floor((subtotal * settings.promoPercent) / 100)
    : 0;
  const shipping =
    subtotal === 0 || subtotal - discount >= settings.freeShippingThresholdPaise
      ? 0
      : settings.shippingFeePaise;
  return { subtotal, discount, shipping, total: subtotal - discount + shipping, promoApplied };
}
