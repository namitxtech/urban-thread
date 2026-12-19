-- ═══════════════════════════════════════════════════════════════════════════
-- VOID DISTRICT — STARTER catalogue (demo seed data)
-- Run AFTER schema.sql in the Supabase SQL Editor. These 9 pieces are
-- placeholder starter data: rename, reprice, add real photos, or delete them
-- from the admin dashboard before launch. Re-running is safe (no duplicates).
-- Prices are in paise (₹2,999 = 299900). image_url is intentionally blank —
-- the storefront renders generated neon artwork until you upload real photos
-- in Dashboard → Products → Edit → Upload image.
-- ═══════════════════════════════════════════════════════════════════════════

insert into public.products
  (slug, name, description, category, price_paise, compare_at_paise,
   colorways, badge, sort_order)
values
  ('neon-void-hoodie', 'NEON VOID HOODIE',
   'Heavyweight 400 GSM fleece hoodie with reflective void graphic. Oversized drop-shoulder fit, built for late-night city runs.',
   'Hoodies', 299900, 399900, array['Void Black', 'Acid Lime'], 'DROP 01', 1),
  ('glitch-cargo-pants', 'GLITCH CARGO PANTS',
   'Six-pocket utility cargos with glitch-stitch detailing and adjustable bungee hems. Baggy silhouette, zero compromise.',
   'Bottoms', 249900, 319900, array['Graphite', 'Olive Drab'], 'HOT', 2),
  ('cyber-puffer-jacket', 'CYBER PUFFER JACKET',
   'Cropped high-shine puffer with holographic lining. Warm enough for Delhi winters, loud enough for every feed.',
   'Jackets', 499900, 649900, array['Chrome Silver', 'Void Black'], 'LIMITED', 3),
  ('static-oversized-tee', 'STATIC OVERSIZED TEE',
   '240 GSM boxy tee with static-noise chest print. Pre-shrunk, bio-washed, and cut wide where it counts.',
   'Tees', 129900, 179900, array['Washed White', 'Void Black', 'Acid Lime'], '', 4),
  ('orbit-graphic-tee', 'ORBIT GRAPHIC TEE',
   'Orbital ring graphic printed front and back on heavyweight cotton. Your everyday uniform, upgraded.',
   'Tees', 119900, null, array['Void Black', 'Stone'], '', 5),
  ('district-denim-jacket', 'DISTRICT DENIM JACKET',
   'Washed black trucker jacket with embroidered district patch and matte metal hardware.',
   'Jackets', 349900, 449900, array['Washed Black'], 'DROP 01', 6),
  ('pulse-track-joggers', 'PULSE TRACK JOGGERS',
   'Tapered track joggers with pulse-line side tape and zip pockets. Gym to street in one move.',
   'Bottoms', 179900, 229900, array['Void Black', 'Navy Pulse'], '', 7),
  ('holo-windbreaker', 'HOLO WINDBREAKER',
   'Iridescent shell windbreaker that shifts colour as you move. Water-resistant, packable, impossible to ignore.',
   'Jackets', 279900, null, array['Holo Shift'], 'LIMITED', 8),
  ('void-logo-sweatshirt', 'VOID LOGO SWEATSHIRT',
   'Brushed-fleece crewneck with tonal void embroidery. Clean, heavy, and goes with literally everything.',
   'Hoodies', 199900, 259900, array['Bone', 'Void Black'], '', 9)
on conflict (slug) do nothing;

-- Size stock for every seeded product (edit real numbers in the dashboard).
insert into public.product_variants (product_id, size, stock)
select p.id, s.size, s.stock
from public.products p
cross join (values ('S', 12), ('M', 20), ('L', 18), ('XL', 10)) as s(size, stock)
where p.slug in (
  'neon-void-hoodie', 'glitch-cargo-pants', 'cyber-puffer-jacket',
  'static-oversized-tee', 'orbit-graphic-tee', 'district-denim-jacket',
  'pulse-track-joggers', 'holo-windbreaker', 'void-logo-sweatshirt'
)
on conflict (product_id, size) do nothing;
