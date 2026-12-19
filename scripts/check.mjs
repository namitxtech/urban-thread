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
  'package.json', 'index.html', 'src/App.tsx', 'src/components/Storefront.tsx',
  'src/components/Dashboard.tsx', 'supabase/schema.sql', 'supabase/seed.sql',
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
]) check(`schema contains: ${needle}`, schema.includes(needle));

const envExample = readFileSync(join(root, '.env.example'), 'utf8');
for (const key of [
  'VITE_SUPABASE_URL', 'VITE_SUPABASE_ANON_KEY', 'SUPABASE_SERVICE_ROLE_KEY',
  'RAZORPAY_KEY_ID', 'RAZORPAY_KEY_SECRET', 'RAZORPAY_WEBHOOK_SECRET',
]) check(`.env.example has ${key}`, envExample.includes(key));
check(
  'no VITE_ prefixed secret in .env.example',
  !/VITE_[A-Z_]*(SERVICE_ROLE|SECRET)/.test(envExample),
);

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
    if (pattern.test(text)) leaked.push(`${file.replace(root, '')} matches ${pattern}`);
  }
}
check(`no hard-coded secrets in repo${leaked.length ? ': ' + leaked.join('; ') : ''}`, leaked.length === 0);

const clientCode = ['src/lib/supabase.ts', 'src/lib/api.ts', 'src/components/Storefront.tsx', 'src/components/Dashboard.tsx']
  .map((f) => readFileSync(join(root, f), 'utf8')).join('\n');
check('client code never references service-role/secret env', !/SERVICE_ROLE|RAZORPAY_KEY_SECRET|WEBHOOK_SECRET/.test(clientCode));

console.log(failures ? `\n${failures} check(s) FAILED` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
