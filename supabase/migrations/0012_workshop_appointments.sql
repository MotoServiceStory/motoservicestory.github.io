-- 0012_workshop_appointments.sql — kalendarz warsztatu, etap 2 (2026-12-30)
--
-- Wizyty warsztatu budowane OBOK obecnego systemu: osobna tabela
-- workshop_appointments, obecne tabele kont, pojazdów, wpisów,
-- warsztatów i klientów bez zmian. Wizyta wiąże się z warsztatem
-- i opcjonalnie z klientem z bazy (workshop_clients); imię klienta
-- zapisujemy też wprost przy wizycie, żeby dało się umówić kogoś
-- spoza bazy i żeby wizyta przetrwała usunięcie klienta.
--
-- Prywatność: wizyty widzi wyłącznie właściciel warsztatu
-- (workshops.owner_user_id = auth.uid()). RLS na
-- workshop_appointments: select/insert/update/delete tylko dla
-- właściciela; granty tylko authenticated, anon bez dostępu.
-- Przypomnienie e-mailem wysyła mechanik ręcznie (mailto po jego
-- kliknięciu) — baza trzyma tylko opcjonalny e-mail klienta
-- i znacznik reminder_sent_at, nic nie wysyła się samo.
--
-- Wycofanie: ukryć ekran „Kalendarz” we frontendzie; tabela może
-- zostać (pusta albo z danymi) — aplikacja działa dalej bez niej.

begin;

create table if not exists public.workshop_appointments (
  id               uuid primary key default gen_random_uuid(),
  workshop_id      uuid not null
                     references public.workshops (id) on delete cascade,
  client_id        uuid
                     references public.workshop_clients (id) on delete set null,
  client_name      text not null
                     check (char_length(trim(client_name)) between 1 and 120),
  client_email     text
                     check (client_email is null
                            or (char_length(client_email) <= 200
                                and client_email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$')),
  appointment_date date not null,
  start_time       time not null,
  service_type     text not null
                     check (char_length(trim(service_type)) between 1 and 80),
  note             text
                     check (note is null or char_length(note) <= 1000),
  status           text not null default 'scheduled'
                     check (status in ('scheduled', 'confirmed', 'done', 'cancelled')),
  reminder_sent_at timestamptz,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);

comment on table public.workshop_appointments is
  'Wizyty warsztatu (kalendarz, etap 2 konta mechanika). Widoczne wyłącznie dla właściciela warsztatu (RLS). client_id opcjonalnie wiąże wizytę z klientem z bazy; client_name trzyma imię także dla osób spoza bazy.';

create index if not exists workshop_appointments_workshop_date_idx
  on public.workshop_appointments (workshop_id, appointment_date, start_time);

-- updated_at utrzymywane przez bazę, nie przez frontend.
create or replace function public.workshop_appointments_set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists workshop_appointments_updated_at
  on public.workshop_appointments;
create trigger workshop_appointments_updated_at
  before update on public.workshop_appointments
  for each row execute function public.workshop_appointments_set_updated_at();

alter table public.workshop_appointments enable row level security;

-- Właściciel warsztatu zarządza wyłącznie swoimi wizytami.
drop policy if exists workshop_appointments_select_own
  on public.workshop_appointments;
create policy workshop_appointments_select_own on public.workshop_appointments
  for select to authenticated
  using (exists (select 1 from public.workshops w
                 where w.id = workshop_id
                   and w.owner_user_id = auth.uid()));

drop policy if exists workshop_appointments_insert_own
  on public.workshop_appointments;
create policy workshop_appointments_insert_own on public.workshop_appointments
  for insert to authenticated
  with check (exists (select 1 from public.workshops w
                      where w.id = workshop_id
                        and w.owner_user_id = auth.uid()));

drop policy if exists workshop_appointments_update_own
  on public.workshop_appointments;
create policy workshop_appointments_update_own on public.workshop_appointments
  for update to authenticated
  using (exists (select 1 from public.workshops w
                 where w.id = workshop_id
                   and w.owner_user_id = auth.uid()))
  with check (exists (select 1 from public.workshops w
                      where w.id = workshop_id
                        and w.owner_user_id = auth.uid()));

drop policy if exists workshop_appointments_delete_own
  on public.workshop_appointments;
create policy workshop_appointments_delete_own on public.workshop_appointments
  for delete to authenticated
  using (exists (select 1 from public.workshops w
                 where w.id = workshop_id
                   and w.owner_user_id = auth.uid()));

-- Granty tylko authenticated; anon i public bez dostępu.
revoke all on table public.workshop_appointments from public, anon, authenticated;
grant select, insert, update, delete
  on table public.workshop_appointments to authenticated;

commit;
