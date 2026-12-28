-- 0003_free_limits.sql — decyzja Kuby 2026-12-28: Free ma mniej.
-- Free: max 10 wpisów historii na pojazd (approved/disputed/pending;
-- odrzucone nie liczą się), terminy PT/OC/AC tylko Premium.
-- Premium: wpisy bez limitu, PT/OC/AC z ostrzeżeniami.
-- Limity tylko na DODAWANIE nowych wpisów i ZAPIS dat: istniejące
-- wpisy i daty zostają, historia ponad limit dalej jest widoczna,
-- akceptacja istniejącego pending (UPDATE statusu) nie jest blokowana.
-- Idempotentna, jedna transakcja, nie kasuje danych.

begin;

-- Limit wpisów Free przy dodawaniu (właściciel, warsztat z PIN-em,
-- zgłoszenie bez konta — wszystkie ścieżki to INSERT do service_reports).
create or replace function public.enforce_entry_limit()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_owner uuid;
  v_count integer;
begin
  if new.status = 'rejected' then
    return new;
  end if;
  -- Blokada wiersza pojazdu serializuje równoległe dodawanie wpisów.
  select user_id into v_owner
    from public.vehicles where id = new.vehicle_id for update;
  if v_owner is null then
    return new; -- brak pojazdu obsłuży klucz obcy
  end if;
  if public.is_premium(v_owner) then
    return new;
  end if;
  select count(*) into v_count
    from public.service_reports
    where vehicle_id = new.vehicle_id
      and status in ('approved', 'disputed', 'pending');
  if v_count >= 10 then
    raise exception 'ENTRY_LIMIT: limit planu darmowego to 10 wpisów na pojazd. Włącz Premium (24,99 zł/rok), aby dodawać wpisy bez limitu.'
      using errcode = 'P0001';
  end if;
  return new;
end;
$$;

revoke all on function public.enforce_entry_limit() from public, anon, authenticated;

drop trigger if exists service_reports_enforce_entry_limit on public.service_reports;
create trigger service_reports_enforce_entry_limit
  before insert on public.service_reports
  for each row execute function public.enforce_entry_limit();

-- Terminy PT/OC/AC tylko Premium: blokada zapisu dat dla Free.
-- Istniejące daty nie są kasowane; UPDATE innych kolumn (np. nazwa,
-- przekazanie pojazdu) nie jest blokowany.
create or replace function public.enforce_deadlines_premium()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'INSERT' then
    if (new.inspection_date is not null
        or new.insurance_oc_date is not null
        or new.insurance_ac_date is not null)
       and not public.is_premium(new.user_id) then
      raise exception 'PREMIUM_DEADLINES: terminy PT/OC/AC są dostępne w Premium (24,99 zł/rok).'
        using errcode = 'P0001';
    end if;
    return new;
  end if;
  if (new.inspection_date is distinct from old.inspection_date
      or new.insurance_oc_date is distinct from old.insurance_oc_date
      or new.insurance_ac_date is distinct from old.insurance_ac_date)
     and not public.is_premium(new.user_id) then
    raise exception 'PREMIUM_DEADLINES: terminy PT/OC/AC są dostępne w Premium (24,99 zł/rok).'
      using errcode = 'P0001';
  end if;
  return new;
end;
$$;

revoke all on function public.enforce_deadlines_premium() from public, anon, authenticated;

drop trigger if exists vehicles_enforce_deadlines_premium on public.vehicles;
create trigger vehicles_enforce_deadlines_premium
  before insert or update of inspection_date, insurance_oc_date, insurance_ac_date
  on public.vehicles
  for each row execute function public.enforce_deadlines_premium();

commit;
