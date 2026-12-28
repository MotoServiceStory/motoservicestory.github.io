-- 0002_premium_gating.sql — sprzedaż B2C (2026-12-28)
-- Premium 24,99 zł/rok, założyciele 49,99 zł na zawsze.
-- Free = 1 pojazd, Premium = do 5 pojazdów. Limit tylko na DODAWANIE
-- nowych pojazdów (trigger BEFORE INSERT): istniejące pojazdy zostają
-- dostępne także po wygaśnięciu Premium, a przyjęcie pojazdu przy
-- sprzedaży (UPDATE user_id) nie jest blokowane.
-- PDF i przekazanie pojazdu bramkują Edge Functions (userIsPremium).
-- Idempotentna, jedna transakcja, nie kasuje danych.

begin;

-- Powiązanie konta ze Stripe (webhook rapid-processor).
alter table public.profiles
  add column if not exists stripe_customer_id text,
  add column if not exists stripe_subscription_id text;

alter table public.subscriptions
  add column if not exists stripe_customer_id text,
  add column if not exists stripe_subscription_id text,
  add column if not exists stripe_session_id text;

-- Idempotencja webhooka: jeden wiersz na sesję / subskrypcję Stripe.
create unique index if not exists subscriptions_stripe_session_uidx
  on public.subscriptions (stripe_session_id)
  where stripe_session_id is not null;
create unique index if not exists subscriptions_stripe_subscription_uidx
  on public.subscriptions (stripe_subscription_id)
  where stripe_subscription_id is not null;

-- Czy użytkownik ma aktywne Premium (lifetime = brak daty końca).
create or replace function public.is_premium(p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.profiles
    where id = p_user_id
      and plan = 'premium'
      and (subscription_expires_at is null
           or subscription_expires_at >= current_date)
  );
$$;

revoke all on function public.is_premium(uuid) from public, anon, authenticated;

-- Limit pojazdów przy dodawaniu: Free 1, Premium 5.
create or replace function public.enforce_vehicle_limit()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_count integer;
  v_limit integer;
begin
  -- Blokada wiersza profilu serializuje równoległe dodawanie pojazdów.
  perform 1 from public.profiles where id = new.user_id for update;
  select count(*) into v_count
    from public.vehicles where user_id = new.user_id;
  v_limit := case when public.is_premium(new.user_id) then 5 else 1 end;
  if v_count >= v_limit then
    raise exception 'PREMIUM_LIMIT: limit pojazdów dla Twojego planu to %. Włącz Premium (24,99 zł/rok), aby dodać kolejny pojazd.', v_limit
      using errcode = 'P0001';
  end if;
  return new;
end;
$$;

revoke all on function public.enforce_vehicle_limit() from public, anon, authenticated;

drop trigger if exists vehicles_enforce_limit on public.vehicles;
create trigger vehicles_enforce_limit
  before insert on public.vehicles
  for each row execute function public.enforce_vehicle_limit();

commit;
