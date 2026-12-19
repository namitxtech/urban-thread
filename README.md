# Urban Threads

Futuristic streetwear storefront (dark/acid motion design) wired to a real
backend: Supabase (Postgres + Auth + Storage) and Cloudflare Workers.
Launches **COD-first**; Razorpay code is present but optional.

## Layout

- `site/` — static storefront + admin (`index.html`, `app.js`, `assets/`).
  No framework, no build-time env vars.
- `worker/index.ts` — Cloudflare Worker: serves `dist/` assets and routes
  `/api/*` (`GET /api/config`, `POST /api/orders`, Razorpay endpoints).
- `functions/` — API handlers used by the worker (order creation re-prices
  from the DB and decrements stock atomically via the `create_order` RPC).
- `supabase/schema.sql` / `seed.sql` — tables, RLS, `product-images`
  storage bucket, order RPCs, starter catalogue.
- `wrangler.jsonc` — Worker name `urban-thread`, assets from `./dist`.

## How it works

- The storefront fetches `GET /api/config` for the Supabase URL + anon key
  (browser-safe; RLS controls access), then loads products, variants
  (size/stock) and store settings from Supabase REST.
- If live data is unavailable it shows the bundled sample catalogue as a
  preview and pauses ordering — it never fakes a live store.
- Bag → COD checkout form (Indian mobile + PIN validation) →
  `POST /api/orders`. The server validates, re-prices, applies promo/shipping
  from `store_settings`, decrements stock, and returns the order number.
- Admin (top-right) uses real Supabase Auth email/password login. Admin
  users (allowlisted in `admin_users`) can add/edit/delete products with
  per-size stock, upload images to the `product-images` bucket, and view
  orders / update order status. Note: marking an order `cancelled` in admin
  does not restock automatically.

## Build

```bash
npm install
npm run build   # typechecks worker/functions, copies site/ to dist/
npm test        # static checks (required files, schema safeguards, no secrets)
npm run preview # build + serve dist/ on http://localhost:4173
```

## Environment variables

Set in Cloudflare → Worker → Settings → Variables and Secrets
(see `.env.example`):

| Variable | Notes |
| --- | --- |
| `SUPABASE_URL` | `https://<project-ref>.supabase.co` |
| `SUPABASE_ANON_KEY` | Browser-safe anon key, served via `/api/config` |
| `SUPABASE_SERVICE_ROLE_KEY` | **Secret.** Server-only, used by `/api/orders` |
| `RAZORPAY_KEY_ID` / `RAZORPAY_KEY_SECRET` / `RAZORPAY_WEBHOOK_SECRET` | Optional; only for Razorpay payments later |

Never put the service-role key or Razorpay secrets in client code or git.

## Deploy (Cloudflare Workers, git-connected)

1. Connect this GitHub repo in Cloudflare → Workers & Pages → Create →
   import repository.
2. Build command: `npm run build` (deploy uses `wrangler.jsonc`).
3. Add the environment variables above, then deploy/redeploy.

## Supabase setup (already applied for the live project)

1. Run `supabase/schema.sql`, then `supabase/seed.sql` (optional starter
   catalogue) in the SQL editor.
2. Create/invite the admin Auth user, then allowlist them:
   `insert into public.admin_users (user_id, email) select id, email from auth.users where email = 'you@example.com' on conflict (user_id) do nothing;`
3. Replace starter products/photos/prices from the Admin screen.
