# VOID DISTRICT — Streetwear E-commerce Store

Futuristic Gen Z streetwear storefront + editable admin dashboard.
**Stack:** Vite + React + TypeScript · Supabase (Postgres, Auth, Storage) ·
Cloudflare Pages + Pages Functions · Razorpay + COD.

```
Browser ──► Cloudflare Pages (static React app)
              ├─ Supabase anon key ──► products / settings (RLS: public read)
              ├─ Supabase Auth ──────► admin dashboard (allowlist + RLS)
              └─ /api/* Functions ───► service-role key ──► orders RPC
                                     └► Razorpay API (secret key)
Razorpay ──► /api/razorpay/webhook (signed) ──► order paid / failed + restock
```

**Security model in one line:** the browser only ever holds the Supabase
*anon* key; prices and stock are revalidated server-side in a locked-down
Postgres RPC; the service-role key and Razorpay secrets exist only as
Cloudflare Pages environment variables.

> **Demo mode:** with no `VITE_SUPABASE_*` env vars the app runs on local
> starter data with a visible DEMO banner and simulated checkout — handy for
> design preview. Production behaviour requires the env vars below.

---

## 1. Supabase — database, storage, security (checklist: SQL + image storage)

1. Open your project at [supabase.com/dashboard](https://supabase.com/dashboard).
2. **SQL Editor → New query** → paste all of [`supabase/schema.sql`](supabase/schema.sql) → **Run**.
   This creates: `products`, `product_variants` (size + stock), `orders`,
   `order_items`, `store_settings`, `admin_users`; enables Row Level Security
   on everything; creates the public-read / admin-write **`product-images`**
   storage bucket with policies; and installs the order RPCs
   (`create_order` with row-locked stock decrement so you can't oversell,
   `cancel_order`, `mark_order_paid`, `mark_payment_failed`) executable only
   by the service role.
3. **SQL Editor → New query** → paste [`supabase/seed.sql`](supabase/seed.sql) → **Run**
   for the 9-piece starter catalogue (clearly placeholder — edit/delete in
   the dashboard). Skip this if you'll add real products from scratch.
4. **Project Settings → API** → copy the **Project URL**, **anon public** key,
   and **service_role** key. The service_role key goes ONLY into Cloudflare
   env vars (step 5) — never into code, GitHub, or any `VITE_` variable.

## 2. Supabase — secure admin login (checklist: admin login)

1. **Authentication → Users → Add user** → your email + a strong password →
   tick **Auto Confirm User**. (There is intentionally no public sign-up;
   also turn OFF "Allow new users to sign up" under
   Authentication → Providers → Email if you want zero public accounts.)
2. **SQL Editor** → run this once with your email to allowlist yourself:

   ```sql
   insert into public.admin_users (user_id, email)
   select id, email from auth.users where email = 'you@example.com'
   on conflict (user_id) do nothing;
   ```

3. That's the only manual admin step. The dashboard (`#/dashboard`) signs in
   via Supabase Auth and then checks `admin_users`; RLS enforces admin-only
   writes even if someone bypasses the UI. Add more admins the same way.

## 3. Local development (optional)

```bash
npm install
cp .env.example .env        # fill in the two VITE_ values
npm run dev                 # storefront + dashboard (checkout API needs step 5)
```

To test the `/api/*` functions locally, use Wrangler with a `.dev.vars` file
(git-ignored) containing the server-only variables from `.env.example`:

```bash
npm run build
npx wrangler pages dev dist
```

## 4. GitHub (checklist: upload code)

```bash
git init
git add .
git commit -m "VOID DISTRICT store launch"
git branch -M main
git remote add origin https://github.com/<your-username>/void-district-store.git
git push -u origin main
```

`.gitignore` already excludes `.env*` (except `.env.example`), `.dev.vars`,
`node_modules/` and `dist/` — double-check `git status` shows no secrets
before the first push.

## 5. Cloudflare Pages — free deploy (checklist: deploy + connect Supabase)

1. [dash.cloudflare.com](https://dash.cloudflare.com) → **Workers & Pages →
   Create → Pages → Connect to Git** → pick the repo.
2. Build settings:
   - **Framework preset:** Vite
   - **Build command:** `npm run build`
   - **Build output directory:** `dist`
   - (The `functions/` folder is picked up automatically as Pages Functions.)
3. **Settings → Environment variables** → add for **Production** (and Preview
   if you want preview deploys to work):

   | Variable | Value | Notes |
   |---|---|---|
   | `VITE_SUPABASE_URL` | Supabase Project URL | browser-safe |
   | `VITE_SUPABASE_ANON_KEY` | Supabase anon key | browser-safe, RLS-protected |
   | `SUPABASE_URL` | same Project URL | server-only |
   | `SUPABASE_SERVICE_ROLE_KEY` | service_role key | **secret** |
   | `RAZORPAY_KEY_ID` | `rzp_test_…` first, then `rzp_live_…` | |
   | `RAZORPAY_KEY_SECRET` | Razorpay key secret | **secret** |
   | `RAZORPAY_WEBHOOK_SECRET` | webhook secret from step 6 | **secret** |

   ⚠️ `VITE_*` variables are baked in at **build time** — after changing
   them, redeploy (Deployments → ⋯ → Retry deployment).
4. **Save and Deploy.** Your store is live at
   `https://<project>.pages.dev` — add a custom domain later under
   **Custom domains** if you buy one.

## 6. Razorpay — payments + COD (checklist: Razorpay + COD)

COD needs no setup — it's created server-side by `/api/orders` with price and
stock revalidated from Supabase.

For online payments (UPI / cards / netbanking / wallets):

1. [dashboard.razorpay.com](https://dashboard.razorpay.com) → complete KYC to
   activate live mode. Start in **Test Mode** (toggle top-left).
2. **Settings → API Keys → Generate Key** → put Key ID + Key Secret into the
   Cloudflare env vars above (`rzp_test_…` while testing).
3. **Settings → Webhooks → Add New Webhook**:
   - **URL:** `https://<your-site>/api/razorpay/webhook`
   - **Secret:** invent a long random string → same value in
     `RAZORPAY_WEBHOOK_SECRET` on Cloudflare.
   - **Events:** `payment.captured`, `payment.failed`, `order.paid`.
4. Test with Razorpay's test UPI (`success@razorpay`) / test card
   `4111 1111 1111 1111`, any future expiry + CVV. A failed payment
   (`failure@razorpay`) should cancel the order and return stock — verify in
   Dashboard → Orders and Products.
5. Go live: switch Razorpay to Live Mode, generate **live** keys, update the
   three Razorpay env vars on Cloudflare, re-add the webhook in live mode,
   redeploy.

**How payment safety works here:** checkout creates the DB order first
(stock reserved atomically), then a Razorpay order for the server-computed
total. The browser's success callback is verified by signature at
`/api/razorpay/verify`, and the signed webhook independently marks orders
paid/failed — so closing the tab mid-payment can't lose or fake an order.
Note: if a customer opens Razorpay and simply abandons it (no success, no
failure event), stock stays reserved on that pending order; cancel it from
the dashboard (status → cancelled does **not** restock — use the SQL
`select public.cancel_order('<order-id>');` in the SQL Editor, or wait for
Razorpay's failure webhook). A scheduled cleanup of stale pending orders is
a good post-launch addition.

## 7. Run your store (checklist: permanent uploads, orders, inventory)

Open `https://<your-site>/#/dashboard` and sign in:

- **Products & Inventory** — add/edit/delete products; upload clothing
  photos straight to Supabase Storage (permanent public URLs); set price,
  compare-at price, colourways, badge, category, sizes and per-size stock;
  toggle Live/Draft. Replace the 9 starter pieces with your real catalogue.
- **Orders** — every COD + Razorpay order with customer/address/items;
  move status pending → confirmed → packed → shipped → delivered.
- **Store Settings** — store name, hero text, accent colour, ticker,
  countdown end, promo code/% (default `VOID10` = 10%), free-shipping
  threshold and shipping fee — with live preview.
- **Overview** — paid revenue, open orders, units in stock, low-stock alerts.

## 8. End-to-end test checklist (checklist: test shopping process)

- [ ] Storefront loads products + settings from Supabase (no DEMO banner).
- [ ] Search, category filters, wishlist, quick-view size selection work.
- [ ] Add to bag → promo `VOID10` gives 10% off → shipping free ≥ ₹1,999.
- [ ] COD order placed → appears in Dashboard → Orders as confirmed /
      cod_pending; stock decreased by the ordered quantity.
- [ ] Razorpay test payment succeeds → order shows paid/confirmed;
      Razorpay dashboard shows the captured payment.
- [ ] Razorpay test payment fails → order cancelled, stock restored.
- [ ] Ordering more than stock (two browsers, last unit) → second checkout
      gets a sold-out error, never a negative stock.
- [ ] Admin login works; a non-admin Supabase user sees "Not an admin yet";
      signed-out visitors cannot read orders (RLS) or write products.
- [ ] Product photo upload in dashboard → image shows on storefront.
- [ ] Settings change (e.g. ticker) → storefront updates on reload.
- [ ] Mobile layout: hero, grid, bag drawer, checkout all usable.

## 9. Instagram (checklist: add link & start selling)

1. Instagram → **Edit profile → Links → Add external link** →
   `https://<your-site>` (or your custom domain).
2. Post the launch drop; pin a "How to order" highlight (link in bio →
   pick size → COD or UPI).
3. Keep the countdown + ticker in Dashboard → Settings synced with each drop.

---

## Project structure

```
src/
  App.tsx                  shell, hash routing (#/ store, #/dashboard)
  components/Storefront.tsx  hero, ticker, countdown, grid, quick-view,
                             wishlist, bag, promo, COD/Razorpay checkout
  components/Dashboard.tsx   Supabase Auth login + admin gate, overview,
                             product CRUD + image upload, orders, settings
  lib/api.ts               data layer (Supabase prod / labelled demo mode)
  lib/supabase.ts          anon-key client; demo detection
  lib/demoData.ts          starter data for demo mode only
  lib/money.ts             INR formatting + display-side cart totals
functions/
  api/orders.ts                  POST create COD/Razorpay order
  api/razorpay/create-order.ts   POST Razorpay-only alias
  api/razorpay/verify.ts         POST verify checkout signature → paid
  api/razorpay/webhook.ts        POST signed webhook → paid/failed+restock
  _lib/                          env, Supabase service-role RPC client,
                                 Razorpay API + HMAC verification, order logic
supabase/
  schema.sql   tables, RLS, storage bucket+policies, order RPCs (run first)
  seed.sql     9-piece starter catalogue (optional, edit/delete later)
scripts/check.mjs   repo sanity + secret-leak checks (`npm test`)
```

## Commands

```bash
npm run dev        # local dev server
npm run build      # typecheck (app + functions) and production build → dist/
npm run typecheck  # types only
npm test           # static checks: files, schema safeguards, no leaked secrets
```
