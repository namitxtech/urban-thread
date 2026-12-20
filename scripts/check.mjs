#!/usr/bin/env node
/** Static repo checks: required files, schema safeguards, no leaked secrets. */
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const root = new URL('..', import.meta.url).pathname;
let failures = 0;
const check = (label, ok) => {
  console.log(`${ok ? '✓' : '✗'} ${label}`);
  if (!ok) failures++;
};

const required = [
  'package.json', 'site/index.html', 'site/app.js', 'site/assets/hero.svg',
  'scripts/build.mjs', 'worker/index.ts', 'wrangler.jsonc',
  'supabase/schema.sql', 'supabase/seed.sql',
  'supabase/migrations/20261220_customer_login.sql',
  'functions/api/orders.ts', 'functions/api/razorpay/create-order.ts',
  'functions/api/razorpay/verify.ts', 'functions/api/razorpay/webhook.ts',
  '.env.example', '.gitignore', 'README.md',
];
for (const f of required) check(`exists ${f}`, existsSync(join(root, f)));

const schema = readFileSync(join(root, 'supabase/schema.sql'), 'utf8');
for (const needle of [
  'enable row level security',
  "insert into storage.buckets",
  "'product-images'",
  'create or replace function public.create_order',
  'for update',
  'revoke all on function public.create_order',
  'admin_users',
  'is_admin()',
  'customer_user_id',
  'public.profiles',
  'claim_my_orders',
  'orders customer read',
  'public.promo_codes',
]) check(`schema contains: ${needle}`, schema.includes(needle));

const envExample = readFileSync(join(root, '.env.example'), 'utf8');
for (const key of [
  'SUPABASE_URL', 'SUPABASE_ANON_KEY', 'SUPABASE_SERVICE_ROLE_KEY',
  'RAZORPAY_KEY_ID', 'RAZORPAY_KEY_SECRET', 'RAZORPAY_WEBHOOK_SECRET',
]) check(`.env.example has ${key}`, envExample.includes(key));

// Scan source for anything that looks like a real secret.
const secretPatterns = [
  /rzp_(live|test)_[A-Za-z0-9]{10,}/,
  /sbp_[A-Za-z0-9]{20,}/,
  /eyJ[A-Za-z0-9_-]{40,}\.[A-Za-z0-9_-]{20,}/, // JWT-looking strings
  /service_role['"]?\s*[:=]\s*['"][^'"]{20,}['"]/i,
];
function walk(dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (name === 'node_modules' || name === 'dist' || name === '.git') return [];
    return statSync(path).isDirectory() ? walk(path) : [path];
  });
}
let leaked = [];
for (const file of walk(root)) {
  if (file.endsWith('check.mjs') || file.endsWith('package-lock.json')) continue;
  let text;
  try { text = readFileSync(file, 'utf8'); } catch { continue; }
  for (const pattern of secretPatterns) {
    if (file.endsWith('wrangler.jsonc') && pattern.source.startsWith('eyJ')) continue; // browser-safe anon key var
    if (pattern.test(text)) leaked.push(`${file.replace(root, '')} matches ${pattern}`);
  }
}
check(`no hard-coded secrets in repo${leaked.length ? ': ' + leaked.join('; ') : ''}`, leaked.length === 0);

const clientCode = ['site/index.html', 'site/app.js']
  .map((f) => readFileSync(join(root, f), 'utf8')).join('\n');
check('client code never references service-role/secret env', !/SERVICE_ROLE|RAZORPAY_KEY_SECRET|WEBHOOK_SECRET/.test(clientCode));
check('storefront is Urban Threads', clientCode.includes('URBAN') && clientCode.includes('THREADS'));
check('storefront loads runtime config', clientCode.includes('/api/config'));
check('checkout posts COD/razorpay orders to /api/orders',
  clientCode.includes("payment_method: method === 'razorpay' ? 'razorpay' : 'cod'")
  && clientCode.includes('/api/orders'));
check('client gates Pay Online on config.razorpayEnabled',
  clientCode.includes('config.razorpayEnabled === true') && clientCode.includes('Pay Online (UPI / cards)'));
check('client lazy-loads Razorpay checkout.js',
  clientCode.includes('https://checkout.razorpay.com/v1/checkout.js') && clientCode.includes('loadRazorpayCheckout'));
check('checkout can post razorpay orders', clientCode.includes("? 'razorpay' : 'cod'"));
check('client verifies payment via /api/razorpay/verify', clientCode.includes('/api/razorpay/verify'));
const workerCode = readFileSync(join(root, 'worker/index.ts'), 'utf8');
check('worker serves GET /api/config with anon key only',
  workerCode.includes("'/api/config'") && workerCode.includes('SUPABASE_ANON_KEY') && !workerCode.includes('SERVICE_ROLE'));
check('worker exposes razorpayEnabled boolean only, never key values',
  workerCode.includes('razorpayEnabled: Boolean(env.RAZORPAY_KEY_ID && env.RAZORPAY_KEY_SECRET)')
  && !/:\s*env\.RAZORPAY_/.test(workerCode));

check('customer auth signup/login/logout wired',
  clientCode.includes('/auth/v1/signup')
  && clientCode.includes('/auth/v1/token?grant_type=password')
  && clientCode.includes('/auth/v1/logout'));
check('account page + my orders wired',
  clientCode.includes('My orders') && clientCode.includes('customer_user_id=eq.'));
check('checkout sends customer token to link order',
  clientCode.includes("Authorization: 'Bearer ' + customer.access_token"));
check('spin wheel segments + weights configured',
  clientCode.includes('SPIN_SEGMENTS') && clientCode.includes('Free Delivery')
  && clientCode.includes('Better Luck Next Time'));
const orderHandler = readFileSync(join(root, 'functions/_lib/orderHandler.ts'), 'utf8');
check('server verifies customer token and links order',
  orderHandler.includes('/auth/v1/user') && orderHandler.includes('attachCustomerUserId'));

console.log(failures ? `\n${failures} check(s) FAILED` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
