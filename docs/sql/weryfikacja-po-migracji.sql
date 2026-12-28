-- ============================================================================
-- Weryfikacja po migracji 0001 — Moto Service Story
-- Wykonać w Supabase SQL Editor PO migracji, przed publikacją frontendu.
-- Każde zapytanie ma dać wynik zgodny z komentarzem; inaczej STOP
-- i nie publikować frontendu, dopóki przyczyna nie jest wyjaśniona.
-- ============================================================================

-- 1. Liczniki: profiles/vehicles/service_reports/service_items/subscriptions
--    takie same jak przed migracją (migracja nie kasuje danych);
--    nowe tabele workshops/workshop_pins/vehicle_transfers = 0.
select 'profiles' as tabela, count(*) as wiersze from public.profiles
union all select 'vehicles', count(*) from public.vehicles
union all select 'service_reports', count(*) from public.service_reports
union all select 'service_items', count(*) from public.service_items
union all select 'subscriptions', count(*) from public.subscriptions
union all select 'workshops', count(*) from public.workshops
union all select 'workshop_pins', count(*) from public.workshop_pins
union all select 'vehicle_transfers', count(*) from public.vehicle_transfers;

-- 2. Żadna polityka nie dopuszcza roli public/anon (oczekiwane: 0 wierszy).
select tablename, policyname, cmd, roles
from pg_policies
where schemaname = 'public'
  and (roles @> array['public']::name[] or roles @> array['anon']::name[]);

-- 3. service_reports: tylko SELECT i INSERT właściciela
--    (oczekiwane dokładnie 2 wiersze: service_reports_select_owner,
--    service_reports_insert_owner; brak UPDATE/DELETE).
select policyname, cmd, roles
from pg_policies
where schemaname = 'public' and tablename = 'service_reports'
order by policyname;

-- 4. workshop_pins i vehicle_transfers bez polityk (oczekiwane: 0 wierszy).
select tablename, policyname
from pg_policies
where schemaname = 'public'
  and tablename in ('workshop_pins', 'vehicle_transfers');

-- 5. Nowe kolumny wpisów i PT/OC/AC istnieją.
select table_name, column_name
from information_schema.columns
where table_schema = 'public'
  and ((table_name = 'service_reports'
        and column_name in ('status', 'author_type', 'workshop_name',
                            'reviewed_at', 'reviewed_by', 'disputed_reason'))
       or (table_name = 'vehicles'
        and column_name in ('inspection_date', 'insurance_oc_date',
                            'insurance_ac_date')))
order by table_name, column_name;

-- 6. Statusy istniejących wpisów (oczekiwane: wszystkie approved/owner —
--    dane testowe sprzed pilota).
select status, author_type, count(*) as wiersze
from public.service_reports
group by status, author_type
order by status, author_type;

-- 7. Publiczny podgląd: zły token zwraca NULL (oczekiwane: 1 wiersz, null).
select public.get_public_history('nieistniejacy-token-testowy') as wynik;

-- 8. Ograniczenia NOT VALID (oczekiwane: convalidated = false dla FK
--    i checków wpisów — walidacja dopiero po archiwizacji osieroconych).
select conname, convalidated
from pg_constraint
where conrelid = 'public.service_reports'::regclass
  and conname in ('service_reports_vehicle_fk',
                  'service_reports_status_check',
                  'service_reports_author_type_check',
                  'service_reports_mileage_check',
                  'service_reports_lengths_check')
order by conname;
