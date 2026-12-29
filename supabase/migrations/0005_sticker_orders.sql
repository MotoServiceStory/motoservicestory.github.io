-- 0005_sticker_orders.sql — zamówienia naklejek QR (2026-12-29)
-- 2 gotowe naklejki za 14,99 zł z wysyłką listem (decyzja Kuby).
-- Zamówienie tworzy wyłącznie webhook Stripe (rapid-processor, service_role)
-- po checkout.session.completed z metadata type=stickers.
-- Idempotencja: stripe_session_id unique. RLS: właściciel widzi własne
-- zamówienia; zapis tylko service_role. Adres wyłącznie do wysyłki.
begin;

create table if not exists public.sticker_orders (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  vehicle_id uuid references public.vehicles(id) on delete set null,
  status text not null default 'paid'
    check (status in ('paid','printed','shipped','cancelled')),
  shipping_name text,
  shipping_line1 text,
  shipping_line2 text,
  shipping_postal_code text,
  shipping_city text,
  shipping_country text,
  customer_email text,
  amount_total integer,
  currency text,
  stripe_session_id text not null unique,
  stripe_payment_intent_id text,
  created_at timestamptz not null default now(),
  shipped_at timestamptz
);

create index if not exists sticker_orders_user_created_idx
  on public.sticker_orders (user_id, created_at desc);
create index if not exists sticker_orders_status_created_idx
  on public.sticker_orders (status, created_at desc);

alter table public.sticker_orders enable row level security;
revoke all on table public.sticker_orders from public, anon, authenticated;
grant select on table public.sticker_orders to authenticated;

drop policy if exists sticker_orders_select_own on public.sticker_orders;
create policy sticker_orders_select_own
  on public.sticker_orders
  for select
  to authenticated
  using (auth.uid() = user_id);

commit;
