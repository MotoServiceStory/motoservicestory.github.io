-- 0018_workshop_plan.sql — płatny plan Warsztat 199,99 zł/rok
-- (decyzja Kuby 2026-12-31: „Dodaj platnosc dla warsztatu”).
--
-- Zasada: Zakładka dla Warsztatów (klienci, kalendarz, usługi,
-- notatki, zdjęcia, dokumenty) działa przy aktywnym planie Warsztat
-- albo pełnym dostępie właściciela aplikacji (app_admins, bez
-- płatności). Założenie warsztatu (nazwa, NIP, PIN) i wpis z PIN-em
-- po QR działają jak dotychczas — płatność odblokowuje wnętrze
-- zakładki. Bez okresu próbnego (nie istniał wcześniej).
--
-- Plan trzymamy na profilu (workshop_plan_expires_at), osobno od
-- Premium motocyklisty (plan/subscription_expires_at) — zakup
-- Warsztatu nie zmienia Premium i odwrotnie. Webhook Stripe
-- (rapid-processor) nadaje/odnawia/kończy plan po metadata
-- plan='workshop_year'; ślad płatności w subscriptions jak Premium.
--
-- Bramka w bazie: polityki RESTRICTIVE na tabelach warsztatu i
-- plikach usług dokładają warunek has_workshop_plan() do istniejących
-- polityk właściciela (RLS: permissive OR, restrictive AND).
-- Trigger na profiles chroni kolumny planów przed samodzielną
-- edycją przez zalogowanego użytkownika (zapis tylko service_role).

begin;

alter table public.profiles
  add column if not exists workshop_plan_expires_at date,
  add column if not exists workshop_stripe_subscription_id text;

comment on column public.profiles.workshop_plan_expires_at is
  'Plan Warsztat (199,99 zł/rok) ważny do tej daty włącznie. NULL = brak planu. Nadawany wyłącznie przez webhook Stripe (service_role); pełny dostęp app_admins działa bez planu.';
comment on column public.profiles.workshop_stripe_subscription_id is
  'Subskrypcja Stripe planu Warsztat, osobna od subskrypcji Premium.';

create unique index if not exists profiles_workshop_stripe_subscription_idx
  on public.profiles (workshop_stripe_subscription_id)
  where workshop_stripe_subscription_id is not null;

-- Czy zalogowane konto może używać Zakładki dla Warsztatów:
-- pełny dostęp właściciela aplikacji albo opłacony plan Warsztat.
create or replace function public.has_workshop_plan()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.app_admins a where a.user_id = auth.uid()
  ) or exists (
    select 1 from public.profiles p
    where p.id = auth.uid()
      and p.workshop_plan_expires_at is not null
      and p.workshop_plan_expires_at >= current_date
  );
$$;

revoke all on function public.has_workshop_plan() from public, anon;
grant execute on function public.has_workshop_plan() to authenticated;

comment on function public.has_workshop_plan() is
  'Czy zalogowane konto ma aktywny plan Warsztat albo pełny dostęp właściciela aplikacji. Zwraca tylko true/false dla auth.uid().';

-- Bramka RLS: wnętrze zakładki tylko z planem (polityki restrictive
-- dokładają warunek do istniejących polityk właściciela).
do $$
declare
  t text;
begin
  foreach t in array array[
    'workshop_clients',
    'workshop_appointments',
    'workshop_services',
    'workshop_service_tasks',
    'workshop_service_photos',
    'workshop_service_notes',
    'workshop_service_note_photos',
    'workshop_service_documents'
  ] loop
    execute format(
      'drop policy if exists %I on public.%I',
      t || '_requires_workshop_plan', t);
    execute format(
      'create policy %I on public.%I as restrictive for all '
      || 'to authenticated using (public.has_workshop_plan()) '
      || 'with check (public.has_workshop_plan())',
      t || '_requires_workshop_plan', t);
  end loop;
end $$;

-- Pliki usług (zdjęcia, faktury) tak samo tylko z planem.
drop policy if exists "workshop service files require plan"
  on storage.objects;
create policy "workshop service files require plan"
  on storage.objects as restrictive for all to authenticated
  using (bucket_id <> 'workshop-service-files'
         or public.has_workshop_plan())
  with check (bucket_id <> 'workshop-service-files'
              or public.has_workshop_plan());

-- Kolumny planów i Stripe zmienia tylko service_role (webhook),
-- nie zalogowany użytkownik na własnym profilu.
create or replace function public.profiles_protect_plan_columns()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if coalesce(current_setting('request.jwt.claim.role', true), '')
       = 'authenticated'
     and (new.plan is distinct from old.plan
       or new.subscription_expires_at
            is distinct from old.subscription_expires_at
       or new.stripe_customer_id is distinct from old.stripe_customer_id
       or new.stripe_subscription_id
            is distinct from old.stripe_subscription_id
       or new.workshop_plan_expires_at
            is distinct from old.workshop_plan_expires_at
       or new.workshop_stripe_subscription_id
            is distinct from old.workshop_stripe_subscription_id)
  then
    raise exception 'Plan zmienia się wyłącznie po płatności.'
      using errcode = '42501';
  end if;
  return new;
end;
$$;

drop trigger if exists profiles_protect_plan_columns on public.profiles;
create trigger profiles_protect_plan_columns
  before update on public.profiles
  for each row execute function public.profiles_protect_plan_columns();

commit;
