-- ============================================================================
-- Backup przed migracją 0001 — Moto Service Story
-- Wykonać w Supabase SQL Editor PRZED migracją. Każde zapytanie osobno,
-- wynik pobrać (Download CSV / kopiuj) i zapisać POZA Supabase i poza repo
-- (zawiera dane osobowe: e-maile, VIN, tokeny QR), z datą w nazwie pliku,
-- np. backup-2026-12-28-profiles.json. Nie commitować do GitHuba.
-- ============================================================================

-- 1. Liczniki wierszy (zapisać liczby — do porównania po migracji).
select 'profiles' as tabela, count(*) as wiersze from public.profiles
union all select 'vehicles', count(*) from public.vehicles
union all select 'service_reports', count(*) from public.service_reports
union all select 'service_items', count(*) from public.service_items
union all select 'subscriptions', count(*) from public.subscriptions
union all select 'auth.users', count(*) from auth.users;

-- 2. Pełne dane tabel jako JSON (jeden wiersz wyniku = jeden plik backupu).
select jsonb_build_object(
  'exported_at', now(),
  'profiles',        (select coalesce(jsonb_agg(to_jsonb(t)), '[]'::jsonb) from public.profiles t),
  'vehicles',        (select coalesce(jsonb_agg(to_jsonb(t)), '[]'::jsonb) from public.vehicles t),
  'service_reports', (select coalesce(jsonb_agg(to_jsonb(t)), '[]'::jsonb) from public.service_reports t),
  'service_items',   (select coalesce(jsonb_agg(to_jsonb(t)), '[]'::jsonb) from public.service_items t),
  'subscriptions',   (select coalesce(jsonb_agg(to_jsonb(t)), '[]'::jsonb) from public.subscriptions t),
  'auth_users',      (select coalesce(jsonb_agg(jsonb_build_object(
                        'id', u.id, 'email', u.email, 'created_at', u.created_at)), '[]'::jsonb)
                      from auth.users u)
) as backup_json;

-- 3. Polityki RLS przed migracją (migracja zdejmuje polityki o nazwach
--    z baseline 2026-12-28; jeśli tu jest coś więcej, zatrzymać wdrożenie
--    i zgłosić — inaczej publiczny dostęp mógłby zostać).
select tablename, policyname, cmd, roles, qual, with_check
from pg_policies
where schemaname = 'public'
order by tablename, policyname;

-- 4. Kolumny tabel przed migracją (kontrola zgodności z baseline).
select table_name, column_name, data_type, is_nullable, column_default
from information_schema.columns
where table_schema = 'public'
order by table_name, ordinal_position;

-- 5. Osierocone wpisy (oczekiwane: 2 na 2026-12-28; decyzja: archiwizacja,
--    nie kasowanie — patrz docs/wdrozenie-kroki.md).
select count(*) as osierocone_wpisy
from public.service_reports r
where r.vehicle_id is not null
  and not exists (select 1 from public.vehicles v where v.id = r.vehicle_id);
