-- 0011_workshop_clients.sql — konto mechanika, etap 1 (2026-12-30)
--
-- Profil warsztatu (adres, telefon, godziny, usługi) + baza klientów
-- warsztatu. Budowane OBOK obecnego systemu: osobna tabela
-- workshop_clients, obecne tabele kont, pojazdów i wpisów bez zmian.
-- Wpis z podpisem warsztatu nadal idzie istniejącą drogą
-- (Edge Function add-workshop-entry, PIN + kod pojazdu).
--
-- Prywatność: klient widzi swoją historię, warsztat widzi tylko
-- swoich klientów. RLS na workshop_clients: select/insert/update/
-- delete wyłącznie dla właściciela warsztatu
-- (workshops.owner_user_id = auth.uid()). Granty tylko authenticated;
-- anon nie ma żadnego dostępu do bazy klientów.
--
-- Wycofanie: ukryć ekrany warsztatu/klientów we frontendzie; tabela
-- workshop_clients i nowe kolumny workshops mogą zostać (puste albo
-- z danymi) — aplikacja działa dalej bez nich.

begin;

-- Profil warsztatu: pola opcjonalne, z limitami długości.
alter table public.workshops
  add column if not exists address text
    check (address is null or char_length(address) <= 300),
  add column if not exists phone text
    check (phone is null or char_length(phone) <= 30),
  add column if not exists hours text
    check (hours is null or char_length(hours) <= 200),
  add column if not exists services text
    check (services is null or char_length(services) <= 1000);

comment on column public.workshops.address is
  'Adres warsztatu (profil, etap 1 konta mechanika). Opcjonalny, max 300 znaków.';
comment on column public.workshops.phone is
  'Telefon warsztatu (profil). Opcjonalny, max 30 znaków.';
comment on column public.workshops.hours is
  'Godziny otwarcia warsztatu, tekst wolny (profil). Opcjonalne, max 200 znaków.';
comment on column public.workshops.services is
  'Usługi warsztatu, tekst wolny (profil). Opcjonalne, max 1000 znaków.';

-- Baza klientów warsztatu. vehicle_code to kod MSS-XXXXX pojazdu
-- klienta (jeśli klient ma pojazd w aplikacji); vehicle_id wiąże
-- rekord z pojazdem, gdy da się go ustalić — przy usunięciu pojazdu
-- powiązanie znika (set null), klient warsztatu zostaje.
create table if not exists public.workshop_clients (
  id           uuid primary key default gen_random_uuid(),
  workshop_id  uuid not null
                 references public.workshops (id) on delete cascade,
  name         text not null
                 check (char_length(trim(name)) between 1 and 120),
  phone        text
                 check (phone is null or char_length(phone) <= 30),
  vehicle_name text
                 check (vehicle_name is null or char_length(vehicle_name) <= 120),
  vehicle_code text
                 check (vehicle_code is null
                        or vehicle_code ~ '^MSS-[A-HJKMNP-Z2-9]{5}$'),
  vehicle_id   uuid
                 references public.vehicles (id) on delete set null,
  notes        text
                 check (notes is null or char_length(notes) <= 1000),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);

comment on table public.workshop_clients is
  'Klienci warsztatu (konto mechanika, etap 1). Widoczni wyłącznie dla właściciela warsztatu (RLS). vehicle_code/vehicle_id opcjonalnie wiążą klienta z pojazdem w aplikacji.';

create index if not exists workshop_clients_workshop_id_idx
  on public.workshop_clients (workshop_id, created_at desc);

-- updated_at utrzymywane przez bazę, nie przez frontend.
create or replace function public.workshop_clients_set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists workshop_clients_updated_at
  on public.workshop_clients;
create trigger workshop_clients_updated_at
  before update on public.workshop_clients
  for each row execute function public.workshop_clients_set_updated_at();

alter table public.workshop_clients enable row level security;

-- Właściciel warsztatu zarządza wyłącznie swoimi klientami.
drop policy if exists workshop_clients_select_own
  on public.workshop_clients;
create policy workshop_clients_select_own on public.workshop_clients
  for select to authenticated
  using (exists (select 1 from public.workshops w
                 where w.id = workshop_id
                   and w.owner_user_id = auth.uid()));

drop policy if exists workshop_clients_insert_own
  on public.workshop_clients;
create policy workshop_clients_insert_own on public.workshop_clients
  for insert to authenticated
  with check (exists (select 1 from public.workshops w
                      where w.id = workshop_id
                        and w.owner_user_id = auth.uid()));

drop policy if exists workshop_clients_update_own
  on public.workshop_clients;
create policy workshop_clients_update_own on public.workshop_clients
  for update to authenticated
  using (exists (select 1 from public.workshops w
                 where w.id = workshop_id
                   and w.owner_user_id = auth.uid()))
  with check (exists (select 1 from public.workshops w
                      where w.id = workshop_id
                        and w.owner_user_id = auth.uid()));

drop policy if exists workshop_clients_delete_own
  on public.workshop_clients;
create policy workshop_clients_delete_own on public.workshop_clients
  for delete to authenticated
  using (exists (select 1 from public.workshops w
                 where w.id = workshop_id
                   and w.owner_user_id = auth.uid()));

-- Granty tylko authenticated; anon i public bez dostępu.
revoke all on table public.workshop_clients from public, anon, authenticated;
grant select, insert, update, delete
  on table public.workshop_clients to authenticated;

commit;
