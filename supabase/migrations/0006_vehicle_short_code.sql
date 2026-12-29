-- ============================================================================
-- 0006_vehicle_short_code.sql — krótki kod pojazdu MSS-XXXXX (2026-12-29)
-- Bezkosztowa alternatywa dla naklejki: właściciel pisze kod markerem
-- pod siedzeniem, mechanik/kupujący wpisuje go na stronie albo skanuje
-- QR z ekranu właściciela. Naklejka 14,99 zł zostaje płatną opcją.
--
-- Format: MSS- + 5 znaków z alfabetu 31 znaków bez mylących 0/O, 1/I/L
-- (A-H, J, K, M, N, P-Z, 2-9). 31^5 = 28 629 151 kombinacji — celowo
-- 5 znaków zamiast 4 (31^4 = ok. 0,9 mln, za mało przy publicznym
-- wpisywaniu kodu). Kod dalej łatwy do napisania markerem i podyktowania.
--
-- Bezpieczeństwo:
-- * kod daje wyłącznie to, co token QR: minimalną historię (nazwa, model,
--   przebieg, wpisy approved+disputed) i formularze wpisu warsztatu.
--   Bez VIN, PT/OC/AC, danych właściciela i tokenu QR (tokenu nie zwracamy).
-- * odczyt po kodzie idzie przez Edge Function public-history-by-code
--   z limitem nieudanych prób per IP; RPC poniżej ma EXECUTE tylko
--   dla service_role, anon nie wywołuje go bezpośrednio.
-- * kod jest stały (marker na pojeździe) — właściciel nie może go zmienić
--   z aplikacji (trigger); zmianę robi tylko backend (service_role).
-- ============================================================================

begin;

alter table public.vehicles
  add column if not exists short_code text;

-- Generator kandydującego kodu (unikalność pilnuje UNIQUE + pętle retry).
create or replace function public.generate_short_code()
returns text
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  alphabet constant text := 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  code text := 'MSS-';
  b bytea;
  i int;
begin
  while char_length(code) < 9 loop
    b := extensions.gen_random_bytes(16);
    for i in 0 .. 15 loop
      -- Rejection sampling: 248 = 31*8, brak obciążenia modulo.
      if get_byte(b, i) < 248 and char_length(code) < 9 then
        code := code || substr(alphabet, (get_byte(b, i) % 31) + 1, 1);
      end if;
    end loop;
  end loop;
  return code;
end;
$$;

revoke all on function public.generate_short_code()
  from public, anon, authenticated;

-- Backfill istniejących pojazdów (retry przy kolizji UNIQUE).
do $$
declare
  v_id uuid;
begin
  loop
    select id into v_id from public.vehicles
     where short_code is null limit 1;
    exit when v_id is null;
    begin
      update public.vehicles
         set short_code = public.generate_short_code()
       where id = v_id;
    exception when unique_violation then
      -- kolizja: kolejna iteracja wygeneruje inny kod
      null;
    end;
  end loop;
end;
$$;

alter table public.vehicles
  alter column short_code set not null;

do $$
begin
  if not exists (
    select 1 from pg_constraint
     where conname = 'vehicles_short_code_format'
       and conrelid = 'public.vehicles'::regclass
  ) then
    alter table public.vehicles
      add constraint vehicles_short_code_format
      check (short_code ~ '^MSS-[A-HJKMNP-Z2-9]{5}$');
  end if;
  if not exists (
    select 1 from pg_constraint
     where conname = 'vehicles_short_code_key'
       and conrelid = 'public.vehicles'::regclass
  ) then
    alter table public.vehicles
      add constraint vehicles_short_code_key unique (short_code);
  end if;
end;
$$;

comment on column public.vehicles.short_code is
  'Krótki publiczny kod pojazdu MSS-XXXXX do wpisywania ręcznie / markerem pod siedzeniem. Daje tylko minimalną historię jak token QR.';

-- Nowy pojazd dostaje kod automatycznie (frontend go nie podaje).
create or replace function public.set_vehicle_short_code()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  candidate text;
  attempts int := 0;
begin
  if new.short_code is null then
    loop
      attempts := attempts + 1;
      candidate := public.generate_short_code();
      exit when not exists (
        select 1 from public.vehicles where short_code = candidate
      );
      if attempts > 50 then
        raise exception 'Nie udało się wygenerować kodu pojazdu.';
      end if;
    end loop;
    new.short_code := candidate;
  end if;
  return new;
end;
$$;

revoke all on function public.set_vehicle_short_code()
  from public, anon, authenticated;

drop trigger if exists vehicles_set_short_code on public.vehicles;
create trigger vehicles_set_short_code
  before insert on public.vehicles
  for each row execute function public.set_vehicle_short_code();

-- Kod stały: właściciel (authenticated) nie zmienia go z aplikacji,
-- bo marker/naklejka na pojeździe przestałyby działać.
create or replace function public.protect_vehicle_short_code()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if coalesce(auth.role(), '') = 'authenticated'
     and new.short_code is distinct from old.short_code then
    raise exception 'Kodu pojazdu nie można zmienić.'
      using errcode = '42501';
  end if;
  return new;
end;
$$;

revoke all on function public.protect_vehicle_short_code()
  from public, anon, authenticated;

drop trigger if exists vehicles_protect_short_code on public.vehicles;
create trigger vehicles_protect_short_code
  before update on public.vehicles
  for each row execute function public.protect_vehicle_short_code();

-- Publiczna historia po tokenie: dokładamy short_code do odpowiedzi,
-- żeby widok po QR mógł pokazać kod pojazdu.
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

-- Publiczna historia po krótkim kodzie. Normalizacja: wielkie litery,
-- opcjonalny prefiks MSS i myślnik/spacje. EXECUTE tylko service_role —
-- wywołuje ją Edge Function public-history-by-code z limitem prób per IP,
-- żeby anon nie enumerował kodów bezpośrednio przez RPC.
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
