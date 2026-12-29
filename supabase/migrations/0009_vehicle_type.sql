-- 0009_vehicle_type.sql — typ pojazdu: motocykl albo samochód
-- (2026-12-29, Kuba: ikona motocykla lub samochodu przy pojeździe,
-- jak na reklamie; użytkownik wybiera typ przy dodawaniu/edycji).
--
-- Istniejące pojazdy dostają 'motorcycle' (domyślny typ aplikacji).
-- RLS bez zmian: kolumna dziedziczy polityki tabeli vehicles.
-- Widok publiczny po kodzie/QR pokazuje typ pojazdu (ikona),
-- nadal bez VIN, PT/OC/AC, danych właściciela i tokenu QR.

begin;

alter table public.vehicles
  add column if not exists vehicle_type text not null default 'motorcycle';

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'vehicles_vehicle_type_check'
      and conrelid = 'public.vehicles'::regclass
  ) then
    alter table public.vehicles
      add constraint vehicles_vehicle_type_check
      check (vehicle_type in ('motorcycle', 'car'));
  end if;
end $$;

comment on column public.vehicles.vehicle_type is
  'Typ pojazdu: motorcycle (domyślny) albo car. Ikona przy pojeździe w aplikacji i widoku publicznym.';

-- Publiczna historia po tokenie: dokładamy vehicle_type do odpowiedzi.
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
      'vehicle_type', v.vehicle_type,
      'current_mileage', v.current_mileage,
      'short_code', v.short_code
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
    and v.public_token = p_token
$$;

revoke all on function public.get_public_history(text) from public;
grant execute on function public.get_public_history(text)
  to anon, authenticated, service_role;

-- Publiczna historia po krótkim kodzie: jak wyżej, EXECUTE tylko
-- service_role (Edge Function public-history-by-code z limitem prób).
create or replace function public.get_public_history_by_code(p_code text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with norm as (
    select case
      when upper(regexp_replace(coalesce(p_code, ''), '[^A-Za-z0-9]', '', 'g'))
             ~ '^MSS[A-HJKMNP-Z2-9]{5}$'
        then 'MSS-' || substr(
               upper(regexp_replace(p_code, '[^A-Za-z0-9]', '', 'g')), 4)
      when upper(regexp_replace(coalesce(p_code, ''), '[^A-Za-z0-9]', '', 'g'))
             ~ '^[A-HJKMNP-Z2-9]{5}$'
        then 'MSS-' || upper(regexp_replace(p_code, '[^A-Za-z0-9]', '', 'g'))
      else null
    end as code
  )
  select jsonb_build_object(
    'vehicle', jsonb_build_object(
      'name', v.name,
      'model', v.model,
      'vehicle_type', v.vehicle_type,
      'current_mileage', v.current_mileage,
      'short_code', v.short_code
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
  from public.vehicles v, norm
  where norm.code is not null
    and v.short_code = norm.code
$$;

revoke all on function public.get_public_history_by_code(text)
  from public, anon, authenticated;
grant execute on function public.get_public_history_by_code(text)
  to service_role;

commit;
