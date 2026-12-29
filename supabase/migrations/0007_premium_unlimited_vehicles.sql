-- 0007_premium_unlimited_vehicles.sql — Premium bez limitu pojazdów (2026-12-29)
-- Decyzja Kuby 2026-12-29: „Premium mają byc nielimitowane pojazdy”.
-- Free dalej 1 pojazd. Wcześniej (0002): Free 1, Premium 5.
-- Limit tylko na DODAWANIE nowych pojazdów (trigger BEFORE INSERT):
-- istniejące pojazdy zostają dostępne także po wygaśnięciu Premium,
-- a przyjęcie pojazdu przy sprzedaży (UPDATE user_id) nie jest blokowane.
-- Idempotentna, jedna transakcja, nie kasuje danych.
-- Backup przed wdrożeniem: hidden_files/backup-2026-12-29-premium-unlimited/

begin;

-- Limit pojazdów przy dodawaniu: Free 1, Premium bez limitu.
create or replace function public.enforce_vehicle_limit()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_count integer;
begin
  -- Premium: bez limitu pojazdów (decyzja Kuby 2026-12-29).
  if public.is_premium(new.user_id) then
    return new;
  end if;
  -- Free: limit 1 pojazd. Blokada wiersza profilu serializuje
  -- równoległe dodawanie pojazdów.
  perform 1 from public.profiles where id = new.user_id for update;
  select count(*) into v_count
    from public.vehicles where user_id = new.user_id;
  if v_count >= 1 then
    raise exception 'PREMIUM_LIMIT: limit planu darmowego to 1 pojazd. Włącz Premium (24,99 zł/rok), aby dodać kolejny pojazd bez limitu.'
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
