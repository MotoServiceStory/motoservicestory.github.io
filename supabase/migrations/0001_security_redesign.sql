-- ============================================================================
-- 0001_security_redesign.sql — migracja pilota Moto Service Story (2026-12-28)
-- Kontrakt: docs/kontrakt-pilot.md. Model: docs/model-bezpieczenstwa.md.
-- Stan wejściowy: supabase/migrations/0000_baseline.sql (eksport z panelu
-- 2026-12-28: profiles, vehicles, service_reports z kolumną date,
-- service_items, subscriptions; RLS włączone wszędzie; polityki publiczne
-- ma tylko service_reports).
--
-- OSTRZEŻENIA WDROŻENIOWE (obowiązują przed wykonaniem na produkcji):
-- * Najpierw eksport/backup bazy (docs/sql/backup-przed-migracja.sql).
--   Migracja zweryfikowana na lokalnym Postgresie (PGlite, 30/30,
--   tests/migration-check.mjs) i idempotentna, ale nie wykonana na
--   kopii prawdziwego projektu Supabase — weryfikacja po wykonaniu:
--   docs/sql/weryfikacja-po-migracji.sql.
-- * Wdrażać RAZEM z nowym frontendem i Edge Functions pilota, w jednym
--   oknie: zaostrzenie RLS celowo wyłącza stary public.html (anonimowy
--   SELECT/INSERT do service_reports) i starą funkcję add-public-entry
--   (do wyłączenia w panelu po wdrożeniu nowych funkcji).
-- * Przed wdrożeniem ustawić sekret PIN_PEPPER w zmiennych środowiskowych
--   Edge Functions (min. 32 znaki losowe). Bez niego funkcje PIN/kodu
--   zwracają błąd konfiguracji. Zmiana PIN_PEPPER unieważnia wszystkie
--   PIN-y warsztatów i kody przekazania.
-- * Migracja nie kasuje danych. Jedyne DROP-y to DROP POLICY / DROP TRIGGER
--   (reguły dostępu). Osierocone wpisy service_reports (2 szt. na
--   2026-12-28) zostają nietknięte — FK zakładamy jako NOT VALID,
--   a VALIDATE dopiero po decyzji Kuby o osieroconych wpisach.
-- * Nazwy istniejących polityk przyjęte z baseline. Jeśli w panelu ktoś
--   dodał inne polityki po 2026-12-28, ta migracja ich nie zdejmie —
--   przed wdrożeniem sprawdzić pg_policies dla schematu public.
-- * Zalecana rotacja public_token pojazdów testowych po wdrożeniu
--   (link z tokenem trafiał do zewnętrznego generatora QR i był widoczny
--   na zrzucie ekranu) — rotacja to osobny UPDATE, migracja jej nie robi,
--   bo unieważniłaby obecne naklejki QR.
-- * Data usługi to istniejąca kolumna service_reports.date. NIE dodajemy
--   kolumny service_date; API i get_public_history zwracają date pod
--   nazwą service_date.
-- ============================================================================

begin;

-- gen_random_uuid() pochodzi z pgcrypto (w Supabase zwykle w extensions).
create extension if not exists pgcrypto;

-- ----------------------------------------------------------------------------
-- 1. Warsztaty i PIN-y
-- PIN: 6 cyfr, unikalny w systemie, mechanik podaje tylko PIN.
-- pin_lookup = HMAC-SHA256(PIN_PEPPER, "pin-lookup:v1:" || PIN) — do
-- wyszukania warsztatu po PIN-ie (indeks unikalny).
-- pin_hash   = HMAC-SHA256(PIN_PEPPER, "pin-verify:v1:" || pin_salt || ":" || PIN)
-- — do weryfikacji, sól losowa per warsztat. Sekret PIN_PEPPER żyje tylko
-- w zmiennych środowiskowych Edge Functions, nigdy w bazie ani w repo.
-- workshop_pins bez polityk RLS i bez grantów dla anon/authenticated:
-- dostęp wyłącznie service_role (Edge Function).
-- ----------------------------------------------------------------------------

create table if not exists public.workshops (
  id            uuid primary key default gen_random_uuid(),
  name          text not null check (char_length(name) between 2 and 120),
  owner_user_id uuid not null references auth.users (id),
  is_active     boolean not null default true,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

-- Pilot: jedno konto = jeden warsztat (rotacja PIN-u aktualizuje ten sam
-- wiersz przez create-workshop).
create unique index if not exists workshops_owner_user_uidx
  on public.workshops (owner_user_id);

create table if not exists public.workshop_pins (
  workshop_id     uuid primary key
                    references public.workshops (id) on delete cascade,
  pin_lookup      text not null,
  pin_salt        text not null,
  pin_hash        text not null,
  failed_attempts int not null default 0 check (failed_attempts >= 0),
  locked_until    timestamptz,
  rotated_at      timestamptz not null default now()
);

-- Na wypadek, gdyby tabela istniała z wcześniejszego szkicu bez kolumn
-- pin_lookup/pin_salt: dokładamy je i dopiero potem wymuszamy NOT NULL,
-- o ile nie ma wierszy z NULL (szkic nie był wdrażany, więc wierszy
-- być nie powinno; gdyby były, migracja nie wywróci się, a NOT NULL
-- trzeba będzie domknąć ręcznie po rotacji PIN-ów).
alter table public.workshop_pins
  add column if not exists pin_lookup text,
  add column if not exists pin_salt text,
  add column if not exists failed_attempts int not null default 0,
  add column if not exists locked_until timestamptz,
  add column if not exists rotated_at timestamptz not null default now();

do $$
begin
  if not exists (select 1 from public.workshop_pins where pin_lookup is null) then
    alter table public.workshop_pins alter column pin_lookup set not null;
  end if;
  if not exists (select 1 from public.workshop_pins where pin_salt is null) then
    alter table public.workshop_pins alter column pin_salt set not null;
  end if;
end $$;

create unique index if not exists workshop_pins_pin_lookup_uidx
  on public.workshop_pins (pin_lookup);

alter table public.workshops     enable row level security;
alter table public.workshop_pins enable row level security;

comment on table public.workshop_pins is
  'PIN-y warsztatów jako HMAC z sekretem PIN_PEPPER. Brak polityk RLS: dostęp tylko service_role przez Edge Functions.';

-- ----------------------------------------------------------------------------
-- 2. Przekazanie pojazdu przy sprzedaży
-- Kod: 10 znaków alfanumerycznych, w bazie tylko code_hash =
-- HMAC-SHA256(PIN_PEPPER, "transfer-code:v1:" || KOD), ważność 7 dni,
-- jednorazowy. Kod ma dużą entropię, więc code_hash służy też do
-- wyszukania (indeks unikalny). Tabela bez polityk dla przeglądarki —
-- obsługa wyłącznie przez Edge Function vehicle-transfer (service_role).
-- ----------------------------------------------------------------------------

create table if not exists public.vehicle_transfers (
  id           uuid primary key default gen_random_uuid(),
  vehicle_id   uuid not null references public.vehicles (id),
  from_user_id uuid not null references auth.users (id),
  to_user_id   uuid references auth.users (id),
  code_hash    text not null,
  status       text not null default 'pending'
               check (status in ('pending', 'accepted', 'cancelled', 'expired')),
  expires_at   timestamptz not null,
  created_at   timestamptz not null default now(),
  accepted_at  timestamptz,
  cancelled_at timestamptz
);

create unique index if not exists vehicle_transfers_code_hash_uidx
  on public.vehicle_transfers (code_hash);

-- Maksymalnie jeden aktywny (pending) kod na pojazd.
create unique index if not exists vehicle_transfers_one_pending_uidx
  on public.vehicle_transfers (vehicle_id) where status = 'pending';

alter table public.vehicle_transfers enable row level security;

comment on table public.vehicle_transfers is
  'Kody przekazania pojazdu (tylko hash HMAC). Brak polityk RLS: dostęp tylko service_role przez Edge Function vehicle-transfer.';

-- ----------------------------------------------------------------------------
-- 3. Wpisy: status, autor, podpis warsztatu, przegląd właściciela
-- Statusy: pending | approved | rejected | disputed.
-- Autorzy: owner | workshop | workshop_unverified.
-- Istniejące wpisy dostają z DEFAULT-ów approved/owner (dane testowe;
-- ich los to osobna decyzja Kuby, migracja ich nie kasuje ani nie rusza).
-- Data usługi = istniejąca kolumna date (nullable) — bez service_date.
-- ----------------------------------------------------------------------------

alter table public.service_reports
  add column if not exists status text not null default 'approved',
  add column if not exists author_type text not null default 'owner',
  add column if not exists workshop_id uuid
    references public.workshops (id) on delete set null,
  add column if not exists workshop_name text,
  add column if not exists created_by uuid
    references auth.users (id) on delete set null,
  add column if not exists disputed_reason text,
  add column if not exists reviewed_at timestamptz,
  add column if not exists reviewed_by uuid
    references auth.users (id) on delete set null;

-- Ograniczenia wartości jako NOT VALID: nowe i zmieniane wiersze są
-- egzekwowane od razu, istniejące dane testowe nie blokują migracji.
-- VALIDATE CONSTRAINT po przeglądzie danych (decyzja Kuby przy wdrożeniu).
do $$
begin
  if not exists (select 1 from pg_constraint
                 where conname = 'service_reports_status_check'
                   and conrelid = 'public.service_reports'::regclass) then
    alter table public.service_reports
      add constraint service_reports_status_check
      check (status in ('pending', 'approved', 'rejected', 'disputed'))
      not valid;
  end if;

  if not exists (select 1 from pg_constraint
                 where conname = 'service_reports_author_type_check'
                   and conrelid = 'public.service_reports'::regclass) then
    alter table public.service_reports
      add constraint service_reports_author_type_check
      check (author_type in ('owner', 'workshop', 'workshop_unverified'))
      not valid;
  end if;

  if not exists (select 1 from pg_constraint
                 where conname = 'service_reports_mileage_check'
                   and conrelid = 'public.service_reports'::regclass) then
    alter table public.service_reports
      add constraint service_reports_mileage_check
      check (mileage is null or (mileage >= 0 and mileage <= 9999999))
      not valid;
  end if;

  if not exists (select 1 from pg_constraint
                 where conname = 'service_reports_lengths_check'
                   and conrelid = 'public.service_reports'::regclass) then
    alter table public.service_reports
      add constraint service_reports_lengths_check
      check (
        (type is null or char_length(type) <= 50)
        and (title is null or char_length(title) <= 120)
        and (note is null or char_length(note) <= 1000)
        and (workshop_name is null or char_length(workshop_name) between 2 and 120)
        and (disputed_reason is null or char_length(disputed_reason) <= 500)
      )
      not valid;
  end if;
end $$;

create index if not exists service_reports_vehicle_status_idx
  on public.service_reports (vehicle_id, status, created_at desc);

comment on column public.service_reports.date is
  'Data usługi deklarowana przez autora wpisu (nullable). API zwraca ją jako service_date.';
comment on column public.service_reports.workshop_name is
  'Snapshot nazwy warsztatu z chwili dodania wpisu — historia nie znika po rotacji PIN-u ani dezaktywacji warsztatu.';

-- Limit zgłoszeń pending: maks. 10 na pojazd (antyspam, kontrakt pkt 2).
-- Trigger blokuje wiersz pojazdu, żeby równoległe zgłoszenia nie
-- przekroczyły limitu między COUNT a INSERT w Edge Function.
create or replace function public.enforce_pending_limit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_pending int;
begin
  perform 1 from public.vehicles where id = new.vehicle_id for update;
  select count(*) into v_pending
    from public.service_reports
   where vehicle_id = new.vehicle_id and status = 'pending';
  if v_pending >= 10 then
    raise exception 'PENDING_LIMIT: za dużo oczekujących zgłoszeń dla pojazdu'
      using errcode = 'P0001';
  end if;
  return new;
end;
$$;

drop trigger if exists service_reports_pending_limit on public.service_reports;
create trigger service_reports_pending_limit
  before insert on public.service_reports
  for each row
  when (new.status = 'pending')
  execute function public.enforce_pending_limit();

-- ----------------------------------------------------------------------------
-- 4. FK service_reports -> vehicles jako NOT VALID
-- 2 istniejące wpisy wskazują nieistniejący pojazd. NOT VALID oznacza:
-- nowe wiersze są egzekwowane od razu, istniejące osierocone nie blokują
-- migracji i nie są kasowane. ON DELETE RESTRICT: pojazdu z historią
-- nie kasuje się po cichu.
-- Po decyzji Kuby o osieroconych wpisach (przypisać / zarchiwizować /
-- usunąć — usunięcie wymaga osobnego „tak” i wcześniejszego eksportu):
--   alter table public.service_reports
--     validate constraint service_reports_vehicle_fk;
-- ----------------------------------------------------------------------------

do $$
begin
  if not exists (select 1 from pg_constraint
                 where conname = 'service_reports_vehicle_fk'
                   and conrelid = 'public.service_reports'::regclass) then
    alter table public.service_reports
      add constraint service_reports_vehicle_fk
      foreign key (vehicle_id) references public.vehicles (id)
      on delete restrict
      not valid;
  end if;
end $$;

-- ----------------------------------------------------------------------------
-- 5. Pojazdy: PT/OC/AC i znacznik rotacji tokenu QR
-- Frontend od dawna czyta/zapisuje te kolumny, w schemacie ich nie było
-- (PT/OC/AC było martwe). Dodajemy jako date nullable.
-- public_token ma już UNIQUE z baseline; rotacja = UPDATE public_token
-- na nowy losowy token + public_token_rotated_at = now() (robi właściciel
-- w aplikacji / backend, nie ta migracja).
-- ----------------------------------------------------------------------------

alter table public.vehicles
  add column if not exists inspection_date date,
  add column if not exists insurance_oc_date date,
  add column if not exists insurance_ac_date date,
  add column if not exists public_token_rotated_at timestamptz;

comment on column public.vehicles.inspection_date is 'Termin przeglądu technicznego (PT). Nieudostępniane publicznie.';
comment on column public.vehicles.insurance_oc_date is 'Termin ubezpieczenia OC. Nieudostępniane publicznie.';
comment on column public.vehicles.insurance_ac_date is 'Termin ubezpieczenia AC. Nieudostępniane publicznie.';

-- ----------------------------------------------------------------------------
-- 6. Publiczny podgląd tylko po tokenie, tylko minimalne pola
-- Funkcja security definer: anon nie czyta tabel bezpośrednio, dostaje
-- wyłącznie pojazd (nazwa, model, przebieg) i wpisy approved+disputed
-- (sporne oznaczone polem status). Bez VIN, PT/OC/AC, danych właściciela,
-- wpisów pending/rejected i powodu sporu. Zwraca NULL dla nieznanego
-- lub pustego tokenu. service_date pochodzi z kolumny date.
-- Uwaga: właściciel funkcji (postgres) musi omijać RLS — tak jest
-- w Supabase, o ile nie włączono FORCE ROW LEVEL SECURITY na tabelach.
-- ----------------------------------------------------------------------------

create or replace function public.get_public_history(p_token text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'vehicle', jsonb_build_object(
      'name', v.name,
      'model', v.model,
      'current_mileage', v.current_mileage
    ),
    'reports', coalesce((
      select jsonb_agg(jsonb_build_object(
               'type', sr.type,
               'title', sr.title,
               'note', sr.note,
               'mileage', sr.mileage,
               'service_date', sr.date,
               'created_at', sr.created_at,
               'author_type', sr.author_type,
               'workshop_name', sr.workshop_name,
               'status', sr.status
             ) order by sr.created_at desc)
      from public.service_reports sr
      where sr.vehicle_id = v.id
        and sr.status in ('approved', 'disputed')
    ), '[]'::jsonb)
  )
  from public.vehicles v
  where p_token is not null
    and char_length(p_token) between 16 and 256
    and v.public_token = p_token;
$$;

revoke all on function public.get_public_history(text) from public;
grant execute on function public.get_public_history(text)
  to anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 7. profiles: UPDATE tylko pól regulaminowych (terms_*)
-- RLS nie ogranicza kolumn, więc: polityka UPDATE własnego wiersza +
-- trigger, który dla roli authenticated blokuje zmianę plan,
-- subscription_expires_at, id i created_at. plan/subskrypcję zmienia
-- tylko backend (service_role / webhook Stripe po pilotażu).
-- updated_at ustawia serwer, wartość od klienta jest ignorowana.
-- ----------------------------------------------------------------------------

create or replace function public.protect_profile_columns()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if coalesce(auth.role(), '') = 'authenticated' then
    if new.id is distinct from old.id
       or new.plan is distinct from old.plan
       or new.subscription_expires_at is distinct from old.subscription_expires_at
       or new.created_at is distinct from old.created_at then
      raise exception 'Nie można zmieniać tych pól profilu.'
        using errcode = '42501';
    end if;
  end if;
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists profiles_protect_columns on public.profiles;
create trigger profiles_protect_columns
  before update on public.profiles
  for each row execute function public.protect_profile_columns();

-- Funkcje triggerowe i pomocnicze nie są API — zdejmujemy EXECUTE
-- (triggery działają niezależnie od tego grantu).
revoke all on function public.protect_profile_columns() from public, anon, authenticated;
revoke all on function public.enforce_pending_limit() from public, anon, authenticated;
revoke all on function public.generate_public_token() from public, anon, authenticated;
revoke all on function public.handle_new_user() from public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- 8. RLS — polityki docelowe pilota
-- DROP POLICY + CREATE POLICY dla idempotentności (CREATE POLICY nie ma
-- IF NOT EXISTS). Nazwy z baseline 2026-12-28.
-- ----------------------------------------------------------------------------

alter table public.profiles        enable row level security;
alter table public.vehicles        enable row level security;
alter table public.service_reports enable row level security;
alter table public.service_items   enable row level security;
alter table public.subscriptions   enable row level security;

-- profiles: odczyt i aktualizacja (terms_*) własnego wiersza.
-- INSERT robi trigger handle_new_user, DELETE brak.
drop policy if exists "Users can view own profile" on public.profiles;
create policy "Users can view own profile" on public.profiles
  for select to authenticated
  using (auth.uid() = id);

drop policy if exists profiles_update_own on public.profiles;
create policy profiles_update_own on public.profiles
  for update to authenticated
  using (auth.uid() = id)
  with check (auth.uid() = id);

-- vehicles: tylko właściciel. UPDATE z WITH CHECK — nie da się przepisać
-- pojazdu na innego użytkownika (przekazanie tylko przez vehicle-transfer).
drop policy if exists vehicles_select_own on public.vehicles;
create policy vehicles_select_own on public.vehicles
  for select to authenticated
  using (auth.uid() = user_id);

drop policy if exists vehicles_insert_own on public.vehicles;
create policy vehicles_insert_own on public.vehicles
  for insert to authenticated
  with check (auth.uid() = user_id);

drop policy if exists vehicles_update_own on public.vehicles;
create policy vehicles_update_own on public.vehicles
  for update to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists vehicles_delete_own on public.vehicles;
create policy vehicles_delete_own on public.vehicles
  for delete to authenticated
  using (auth.uid() = user_id);
-- Kasowanie pojazdu z historią blokuje FK ON DELETE RESTRICT (pkt 4),
-- pozycje service_items kasują się kaskadowo jak dotychczas.

-- service_reports: zdejmujemy polityki publiczne — to jest sedno naprawy.
-- Anonim nie czyta i nie dopisuje wpisów bezpośrednio; podgląd daje
-- get_public_history(token), wpisy warsztatu/zgłoszenia idą przez
-- Edge Functions (service_role omija RLS).
drop policy if exists "Allow public read"          on public.service_reports;
drop policy if exists "Allow public insert"        on public.service_reports;
drop policy if exists "Allow authenticated insert" on public.service_reports;
drop policy if exists "Allow authenticated update" on public.service_reports;
-- Kasowanie wpisów z przeglądarki też zdejmujemy: wpisu nie kasuje się
-- po cichu, właściciel oznacza go jako sporny (review-entry). Usunięcie
-- w uzasadnionym przypadku (np. dane osobowe) to procedura ręczna
-- z audytem, poza pilotem.
drop policy if exists service_reports_delete_own on public.service_reports;

drop policy if exists service_reports_select_owner on public.service_reports;
create policy service_reports_select_owner on public.service_reports
  for select to authenticated
  using (exists (select 1 from public.vehicles v
                 where v.id = vehicle_id and v.user_id = auth.uid()));

-- Właściciel dopisuje tylko własny wpis, od razu approved, bez podszywania
-- się pod warsztat i bez ustawiania pól przeglądu.
drop policy if exists service_reports_insert_owner on public.service_reports;
create policy service_reports_insert_owner on public.service_reports
  for insert to authenticated
  with check (
    author_type = 'owner'
    and status = 'approved'
    and created_by = auth.uid()
    and workshop_id is null
    and workshop_name is null
    and disputed_reason is null
    and reviewed_at is null
    and reviewed_by is null
    and exists (select 1 from public.vehicles v
                where v.id = vehicle_id and v.user_id = auth.uid())
  );
-- Celowo brak polityk UPDATE/DELETE dla authenticated: akceptacja,
-- odrzucenie i oznaczenie spornego wyłącznie przez review-entry,
-- która wymusza dozwolone przejścia statusów.

-- service_items: tylko właściciel pojazdu, UPDATE z WITH CHECK
-- (nie da się przepisać pozycji na cudzy pojazd).
drop policy if exists service_items_select_own on public.service_items;
create policy service_items_select_own on public.service_items
  for select to authenticated
  using (exists (select 1 from public.vehicles v
                 where v.id = vehicle_id and v.user_id = auth.uid()));

drop policy if exists service_items_insert_own on public.service_items;
create policy service_items_insert_own on public.service_items
  for insert to authenticated
  with check (exists (select 1 from public.vehicles v
                      where v.id = vehicle_id and v.user_id = auth.uid()));

drop policy if exists service_items_update_own on public.service_items;
create policy service_items_update_own on public.service_items
  for update to authenticated
  using (exists (select 1 from public.vehicles v
                 where v.id = vehicle_id and v.user_id = auth.uid()))
  with check (exists (select 1 from public.vehicles v
                      where v.id = vehicle_id and v.user_id = auth.uid()));

drop policy if exists service_items_delete_own on public.service_items;
create policy service_items_delete_own on public.service_items
  for delete to authenticated
  using (exists (select 1 from public.vehicles v
                 where v.id = vehicle_id and v.user_id = auth.uid()));

-- workshops: konto warsztatu widzi i edytuje swój warsztat (nazwa,
-- is_active). Tworzenie i PIN wyłącznie przez create-workshop
-- (service_role), bo PIN nie może przejść przez przeglądarkę do tabeli.
drop policy if exists workshops_select_own on public.workshops;
create policy workshops_select_own on public.workshops
  for select to authenticated
  using (owner_user_id = auth.uid());

drop policy if exists workshops_update_own on public.workshops;
create policy workshops_update_own on public.workshops
  for update to authenticated
  using (owner_user_id = auth.uid())
  with check (owner_user_id = auth.uid());

-- workshop_pins i vehicle_transfers: celowo BRAK polityk.
-- RLS włączone + brak polityk + brak grantów (pkt 9) = zero dostępu
-- z przeglądarki, tylko service_role.

-- subscriptions: odczyt własnej; zapis tylko backend (webhook Stripe,
-- poza pilotem — paywall wyłączony).
drop policy if exists "Users can view own subscription" on public.subscriptions;
create policy "Users can view own subscription" on public.subscriptions
  for select to authenticated
  using (auth.uid() = user_id);

-- ----------------------------------------------------------------------------
-- 9. Granty zawężone do minimum
-- anon: żadnych grantów tabelowych, tylko EXECUTE get_public_history
-- (pkt 6). authenticated: dokładnie te operacje, które mają polityki.
-- service_role bez zmian (omija RLS, używany przez Edge Functions).
-- ----------------------------------------------------------------------------

revoke all on public.profiles, public.vehicles, public.service_reports,
              public.service_items, public.subscriptions,
              public.workshops, public.workshop_pins,
              public.vehicle_transfers
  from anon;

revoke all on public.profiles, public.vehicles, public.service_reports,
              public.service_items, public.subscriptions,
              public.workshops, public.workshop_pins,
              public.vehicle_transfers
  from authenticated;

grant select, update         on public.profiles        to authenticated;
grant select, insert, update, delete on public.vehicles to authenticated;
grant select, insert         on public.service_reports to authenticated;
grant select, insert, update, delete on public.service_items to authenticated;
grant select                 on public.subscriptions   to authenticated;
grant select, update         on public.workshops       to authenticated;
-- workshop_pins, vehicle_transfers: bez grantów dla anon/authenticated.

commit;

-- ============================================================================
-- Po migracji (osobne kroki wdrożeniowe, każdy po zgodzie Kuby):
-- 1. Wdrożyć Edge Functions pilota i ustawić PIN_PEPPER; verify_jwt=false
--    dla funkcji pilota (autoryzacja w kodzie) — patrz functions/README.md.
-- 2. Wyłączyć starą add-public-entry (zastąpiona przez add-workshop-entry
--    i submit-entry). create_checkout / rapid-processor / stara
--    generate-vehicle-pdf poza pilotem, Stripe wyłączony.
-- 3. Wdrożyć nowy frontend w tym samym oknie co migrację i funkcje.
-- 4. Rozważyć rotację public_token pojazdów testowych (nowe naklejki QR).
-- 5. Decyzja o 2 osieroconych wpisach, potem VALIDATE CONSTRAINT
--    service_reports_vehicle_fk i ograniczeń NOT VALID z pkt 3.
-- Testy przed produkcją: kopia bazy; scenariusze anon / właściciel /
-- warsztat z PIN-em / zgłoszenie bez konta / przegląd wpisów /
-- przekazanie pojazdu; błędny PIN; limit 10 pending; PDF approved+disputed;
-- próba zmiany profiles.plan z konta użytkownika; próba odczytu cudzych
-- pojazdów i wpisów.
-- ============================================================================
