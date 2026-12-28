-- ============================================================================
-- 0000_baseline.sql — REKONSTRUKCJA stanu bazy na 2026-12-28
-- Moto Service Story, projekt Supabase „Moto Service” (eu-west-1, Free).
--
-- UWAGA: to NIE jest migracja do wykonania na istniejącej bazie produkcyjnej.
-- Plik odtwarza schemat, polityki RLS, funkcje i triggery odczytane z panelu
-- Supabase (pg_catalog / pg_policies) 2026-12-28, żeby backend dało się
-- odtworzyć od zera i porównywać z kolejnymi migracjami. Na istniejącej bazie
-- wykonanie skończy się błędami „already exists” — i tak ma być.
--
-- Korekty względem pierwszej inwentaryzacji z tego samego dnia:
-- * service_reports MA kolumnę date (date, nullable);
-- * profiles NIE ma email ani stripe_* (ma terms_accepted_at/terms_version);
-- * vehicles i profiles NIE są publicznie czytelne — publicznie czytelne
--   i zapisywalne są tylko service_reports;
-- * subscriptions ma literówkę w nazwie kolumny: created_ad.
--
-- Znana niezgodność do zweryfikowania przed odtworzeniem: frontend
-- (index.html) czyta i zapisuje vehicles.inspection_date,
-- vehicles.insurance_oc_date i vehicles.insurance_ac_date (PT/OC/AC),
-- których w odczytanym schemacie nie ma. Albo kolumny istnieją i odczyt
-- je pominął, albo PT/OC/AC w aplikacji jest martwe. Baseline zapisuje
-- stan z odczytu panelu, bez tych kolumn.
-- ============================================================================

begin;

-- gen_random_uuid() i gen_random_bytes() pochodzą z pgcrypto
-- (w Supabase zwykle zainstalowane w schemacie extensions).
create extension if not exists pgcrypto;

-- ----------------------------------------------------------------------------
-- Tabele
-- ----------------------------------------------------------------------------

create table public.profiles (
  id                      uuid primary key default gen_random_uuid(),
  plan                    text not null default 'free',
  subscription_expires_at timestamptz,
  terms_accepted_at       timestamptz,
  terms_version           text,
  created_at              timestamptz default now(),
  updated_at              timestamptz default now()
);
-- Brak FK profiles.id -> auth.users (powiązanie tylko przez trigger poniżej).

create table public.vehicles (
  id              uuid primary key default gen_random_uuid(),
  user_id         uuid not null,          -- brak FK do auth.users
  name            text not null,
  vin             text,
  public_token    text unique,
  created_at      timestamptz default now(),
  model           text,
  current_mileage integer default 0,
  image_url       text
);

create table public.service_reports (
  id         uuid primary key default gen_random_uuid(),
  created_at timestamptz default now(),
  vehicle_id uuid,                        -- BRAK FK do vehicles (2 wpisy osierocone)
  type       text,
  title      text,
  mileage    integer,
  note       text,
  date       date,                        -- data usługi, nullable, wpisywana ręcznie
  image_url  text
);

create table public.service_items (
  id              uuid primary key default gen_random_uuid(),
  vehicle_id      uuid not null references public.vehicles (id) on delete cascade,
  name            text not null,
  category        text,
  interval_km     integer,
  interval_months integer,
  last_done_km    integer,
  last_done_date  date,
  next_due_km     integer,
  next_due_date   date,
  note            text,
  created_at      timestamptz default now()
);
-- Jedyny klucz obcy w schemacie public: service_items.vehicle_id -> vehicles.id.

create table public.subscriptions (
  id                     uuid primary key default gen_random_uuid(),
  user_id                uuid not null,   -- brak FK do auth.users
  stripe_customer_id     text,
  stripe_subscription_id text,
  plan                   text not null,
  status                 text not null,
  current_period_end     timestamptz,
  created_ad             timestamptz default now(),  -- literówka w oryginale
  updated_at             timestamptz default now()
);

-- Indeksy w oryginale: wyłącznie PK i unikalny vehicles_public_token_key
-- na vehicles(public_token) — odtwarza je UNIQUE powyżej. Innych brak.

-- ----------------------------------------------------------------------------
-- Funkcje i triggery
-- ----------------------------------------------------------------------------

create or replace function public.generate_public_token()
returns trigger
language plpgsql
as $function$
begin
  if new.public_token is null then
    new.public_token := encode(gen_random_bytes(16), 'hex');
  end if;
  return new;
end;
$function$;

create trigger set_public_token
  before insert on public.vehicles
  for each row execute function public.generate_public_token();

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
as $function$
begin
  insert into public.profiles (id, plan)
  values (new.id, 'free')
  on conflict (id) do nothing;
  return new;
end;
$function$;

-- Trigger na auth.users: przy odtwarzaniu wymaga schematu auth (Supabase).
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- ----------------------------------------------------------------------------
-- Row Level Security — stan obecny (15 polityk, odczyt z pg_policies)
-- RLS włączone na wszystkich 5 tabelach.
-- ----------------------------------------------------------------------------

alter table public.profiles        enable row level security;
alter table public.vehicles        enable row level security;
alter table public.service_reports enable row level security;
alter table public.service_items   enable row level security;
alter table public.subscriptions   enable row level security;

-- profiles: tylko odczyt własnego wiersza; brak polityk INSERT/UPDATE/DELETE
-- (profil tworzy trigger handle_new_user; UPDATE terms_* z frontendu
--  w obecnym stanie nie ma polityki — do zweryfikowania).
create policy "Users can view own profile" on public.profiles
  for select to authenticated
  using (auth.uid() = id);

-- vehicles: tylko właściciel; NIE są publicznie czytelne.
create policy vehicles_select_own on public.vehicles
  for select to authenticated
  using (auth.uid() = user_id);

create policy vehicles_insert_own on public.vehicles
  for insert to authenticated
  with check (auth.uid() = user_id);

create policy vehicles_update_own on public.vehicles
  for update to authenticated
  using (auth.uid() = user_id);
-- Uwaga: brak WITH CHECK — właściciel może w UPDATE przepisać user_id.

create policy vehicles_delete_own on public.vehicles
  for delete to authenticated
  using (auth.uid() = user_id);

-- service_reports: KRYTYCZNE — publiczny odczyt i zapis bez tokenu.
-- Każdy (także anonim) czyta wszystkie wpisy i dopisuje nowe, omijając
-- walidację i limit FREE w add-public-entry; każdy zalogowany może
-- edytować dowolny wpis. DELETE tylko właściciel pojazdu.
create policy "Allow public read" on public.service_reports
  for select to public
  using (true);

create policy "Allow public insert" on public.service_reports
  for insert to public
  with check (true);

create policy "Allow authenticated insert" on public.service_reports
  for insert to authenticated
  with check (true);

create policy "Allow authenticated update" on public.service_reports
  for update to authenticated
  using (true)
  with check (true);

create policy service_reports_delete_own on public.service_reports
  for delete to authenticated
  using (exists (
    select 1 from public.vehicles
    where vehicles.id = service_reports.vehicle_id
      and vehicles.user_id = auth.uid()
  ));

-- service_items: tylko właściciel pojazdu (przez EXISTS na vehicles).
create policy service_items_select_own on public.service_items
  for select to authenticated
  using (exists (
    select 1 from public.vehicles
    where vehicles.id = service_items.vehicle_id
      and vehicles.user_id = auth.uid()
  ));

create policy service_items_insert_own on public.service_items
  for insert to authenticated
  with check (exists (
    select 1 from public.vehicles
    where vehicles.id = service_items.vehicle_id
      and vehicles.user_id = auth.uid()
  ));

create policy service_items_update_own on public.service_items
  for update to authenticated
  using (exists (
    select 1 from public.vehicles
    where vehicles.id = service_items.vehicle_id
      and vehicles.user_id = auth.uid()
  ));
-- Uwaga: brak WITH CHECK — można przepisać vehicle_id na cudzy pojazd.

create policy service_items_delete_own on public.service_items
  for delete to authenticated
  using (exists (
    select 1 from public.vehicles
    where vehicles.id = service_items.vehicle_id
      and vehicles.user_id = auth.uid()
  ));

-- subscriptions: tylko odczyt własnej; brak polityk zapisu
-- (zapis miał robić webhook Stripe — rapid-processor na razie tylko loguje).
create policy "Users can view own subscription" on public.subscriptions
  for select to authenticated
  using (auth.uid() = user_id);

commit;
