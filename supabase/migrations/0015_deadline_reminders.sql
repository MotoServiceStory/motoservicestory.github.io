-- 0015_deadline_reminders.sql — przypomnienia mailem PT/OC/AC
-- (2026-12-31)
--
-- Premium dostaje przypomnienie na e-mail konta 2 miesiące, 1 miesiąc
-- i tydzień przed terminem PT, OC albo AC wpisanym przy pojeździe.
-- Ustawienie w koncie (profiles.deadline_reminders_enabled) jest
-- domyślnie włączone i można je wyłączyć; wyłączenie zatrzymuje
-- kolejne wysyłki od razu, bo RPC sprawdza je przy każdym przebiegu.
--
-- Bezpieczeństwo / idempotencja:
-- * public.deadline_reminders ma RLS i zero grantów dla
--   anon/authenticated. Jedyna droga to Edge Function
--   deadline-reminders (service_role) przez RPC poniżej.
-- * Unikalność (vehicle_id, reminder_type, lead_key, deadline_date)
--   daje dokładnie jedno przypomnienie na pojazd, typ, wyprzedzenie
--   i termin. Ponowny przebieg harmonogramu nie tworzy dubla.
-- * Okna wysyłki: 2m = [termin-2 mies., termin-1 mies.),
--   1m = [termin-1 mies., termin-7 dni), 7d = [termin-7 dni, termin).
--   Dzięki temu spóźniony przebieg albo późne wpisanie daty wysyła
--   jedno aktualne przypomnienie z bieżącego okna, a nie zaległe trzy.
-- * Claim jest atomowy (status sending + attempts), więc dwa równoległe
--   przebiegi nie wyślą tego samego maila. Błąd SMTP wraca do failed
--   i może zostać ponowiony w kolejnym przebiegu (maks. 3 próby).
-- * Harmonogram: pg_cron woła Edge Function codziennie o 07:00 i
--   08:00 UTC; funkcja wysyła tylko, gdy w Europe/Warsaw jest 09:xx,
--   więc mail wychodzi ok. 9:00 czasu polskiego przez cały rok.
--   Sekret nagłówka x-cron-secret leży w Supabase Vault i w sekretach
--   Edge Function — celowo nie ma go w tej migracji (repo publiczne).
--   Job cron i wpis Vault zakładane są przy wdrożeniu poza repo.
--
-- Wycofanie: wyłączyć job cron / funkcję; kolumna i tabela mogą zostać.

begin;

alter table public.profiles
  add column if not exists deadline_reminders_enabled boolean not null default true;

comment on column public.profiles.deadline_reminders_enabled is
  'Przypomnienia mailem o terminach PT/OC/AC dla Premium (2 mies., 1 mies. i tydzień przed). Domyślnie włączone; użytkownik wyłącza w koncie.';

create table if not exists public.deadline_reminders (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid not null references auth.users (id) on delete cascade,
  vehicle_id    uuid not null references public.vehicles (id) on delete cascade,
  reminder_type text not null check (reminder_type in ('pt', 'oc', 'ac')),
  lead_key      text not null check (lead_key in ('2m', '1m', '7d')),
  deadline_date date not null,
  scheduled_for date not null,
  status        text not null default 'pending'
                  check (status in ('pending', 'sending', 'sent', 'failed')),
  attempts      integer not null default 0 check (attempts >= 0),
  last_error    text,
  sent_at       timestamptz,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  unique (vehicle_id, reminder_type, lead_key, deadline_date)
);

comment on table public.deadline_reminders is
  'Wysłane i zaplanowane przypomnienia mailem PT/OC/AC (Premium). Jedno na pojazd, typ, wyprzedzenie i termin. Dostęp tylko service_role przez RPC claim/complete.';

create index if not exists deadline_reminders_due_idx
  on public.deadline_reminders (status, scheduled_for);

alter table public.deadline_reminders enable row level security;
revoke all on table public.deadline_reminders from public, anon, authenticated;

-- Atomowy claim przypomnień należnych na dany dzień (Europe/Warsaw
-- ustala Edge Function i podaje p_today). Tworzy brakujące wiersze
-- z bieżącego okna, przejmuje pending/failed (attempts < 3) i zwraca
-- dane potrzebne do maila. Limit chroni limit Brevo 100 maili/godz.
create or replace function public.claim_due_deadline_reminders(
  p_today date,
  p_limit integer default 50
)
returns table (
  reminder_id uuid,
  user_id uuid,
  vehicle_id uuid,
  vehicle_name text,
  vehicle_model text,
  reminder_type text,
  lead_key text,
  deadline_date date,
  email text
)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
begin
  if p_today is null then
    raise exception 'Brak daty przebiegu.';
  end if;

  insert into public.deadline_reminders (
    user_id, vehicle_id, reminder_type, lead_key, deadline_date, scheduled_for
  )
  select
    v.user_id,
    v.id,
    t.reminder_type,
    d.lead_key,
    t.deadline_date,
    d.scheduled_for
  from public.vehicles v
  join public.profiles p on p.id = v.user_id
  join auth.users u on u.id = v.user_id
  cross join lateral (
    values
      ('pt', v.inspection_date),
      ('oc', v.insurance_oc_date),
      ('ac', v.insurance_ac_date)
  ) as t(reminder_type, deadline_date)
  cross join lateral (
    select
      case
        when p_today >= t.deadline_date - interval '7 days' then '7d'
        when p_today >= t.deadline_date - interval '1 month' then '1m'
        else '2m'
      end as lead_key,
      case
        when p_today >= t.deadline_date - interval '7 days'
          then (t.deadline_date - interval '7 days')::date
        when p_today >= t.deadline_date - interval '1 month'
          then (t.deadline_date - interval '1 month')::date
        else (t.deadline_date - interval '2 months')::date
      end as scheduled_for
  ) d
  where t.deadline_date is not null
    and t.deadline_date > p_today
    and p_today >= t.deadline_date - interval '2 months'
    and coalesce(p.deadline_reminders_enabled, true)
    and p.plan = 'premium'
    and (p.subscription_expires_at is null
         or p.subscription_expires_at >= p_today)
    and u.email is not null
    and btrim(u.email) <> ''
  on conflict (vehicle_id, reminder_type, lead_key, deadline_date) do nothing;

  return query
  with claimed as (
    update public.deadline_reminders r
       set status = 'sending',
           attempts = r.attempts + 1,
           updated_at = now()
     where r.id in (
       select r2.id
         from public.deadline_reminders r2
         join public.profiles p2 on p2.id = r2.user_id
        where r2.status in ('pending', 'failed')
          and r2.attempts < 3
          and r2.scheduled_for <= p_today
          and r2.deadline_date > p_today
          and coalesce(p2.deadline_reminders_enabled, true)
          and p2.plan = 'premium'
          and (p2.subscription_expires_at is null
               or p2.subscription_expires_at >= p_today)
        order by r2.scheduled_for, r2.created_at
        limit greatest(1, least(coalesce(p_limit, 50), 50))
        for update of r2 skip locked
     )
    returning r.*
  )
  select
    c.id,
    c.user_id,
    c.vehicle_id,
    v.name,
    v.model,
    c.reminder_type,
    c.lead_key,
    c.deadline_date,
    u.email::text
  from claimed c
  join public.vehicles v on v.id = c.vehicle_id
  join auth.users u on u.id = c.user_id
  where u.email is not null and btrim(u.email) <> '';
end;
$$;

revoke all on function public.claim_due_deadline_reminders(date, integer)
  from public, anon, authenticated;
grant execute on function public.claim_due_deadline_reminders(date, integer)
  to service_role;

comment on function public.claim_due_deadline_reminders(date, integer) is
  'Atomowy claim należnych przypomnień PT/OC/AC dla Edge Function deadline-reminders. Tylko service_role.';

create or replace function public.complete_deadline_reminder(
  p_reminder_id uuid,
  p_sent boolean,
  p_error text default null
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_rows integer;
begin
  update public.deadline_reminders
     set status = case when p_sent then 'sent' else 'failed' end,
         sent_at = case when p_sent then now() else sent_at end,
         last_error = case when p_sent then null
                           else left(coalesce(p_error, 'Błąd wysyłki'), 500) end,
         updated_at = now()
   where id = p_reminder_id
     and status = 'sending';
  get diagnostics v_rows = row_count;
  return v_rows = 1;
end;
$$;

revoke all on function public.complete_deadline_reminder(uuid, boolean, text)
  from public, anon, authenticated;
grant execute on function public.complete_deadline_reminder(uuid, boolean, text)
  to service_role;

comment on function public.complete_deadline_reminder(uuid, boolean, text) is
  'Zamyka claim przypomnienia PT/OC/AC jako sent albo failed. Tylko service_role.';

commit;
