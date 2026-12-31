-- 0014_app_admin_full_access.sql — pełny dostęp właściciela aplikacji
-- (2026-12-31)
--
-- Właściciel aplikacji sprawdza Zakładkę dla Warsztatów, kalendarz,
-- klientów i profil warsztatu bez własnego warsztatu firmowego, więc
-- jego konto ma pełny dostęp i nie musi podawać NIP firmy przy
-- zakładaniu/zapisie warsztatu testowego.
--
-- Bezpieczeństwo:
-- * public.app_admins trzyma wyłącznie user_id kont z pełnym dostępem.
--   Tabela ma RLS i zero grantów dla anon/authenticated — żaden
--   użytkownik nie odczyta ani nie dopisze się sam.
-- * Wpis administratora dodaje się wyłącznie ręcznie w bazie
--   (service role / panel), nigdy z aplikacji. Celowo bez adresu
--   e-mail w migracji: repozytorium strony jest publiczne.
-- * Frontend pyta public.is_app_admin() (security definer) i dostaje
--   tylko true/false dla własnego auth.uid().
-- * Trigger workshops_enforce_tax_id wymusza NIP w bazie: warsztat
--   bez NIP może istnieć/zostać zapisany tylko, gdy właściciel jest
--   w app_admins. Błędny NIP nadal odrzuca constraint z migracji 0013.
-- * Edge Function create-workshop sprawdza app_admins po user.id
--   z JWT przy zakładaniu warsztatu.
-- * Pozostałe konta: bez zmian — zakładka otwiera się po założeniu
--   warsztatu, NIP obowiązkowy, dane broni istniejące RLS.
--
-- Wycofanie: usunąć wpis z app_admins (pełny dostęp znika od razu)
-- albo ukryć ekran we frontendzie; tabela może zostać.

begin;

create table if not exists public.app_admins (
  user_id    uuid primary key
               references auth.users (id) on delete cascade,
  created_at timestamptz not null default now()
);

comment on table public.app_admins is
  'Konta z pełnym dostępem właściciela aplikacji (Zakładka dla Warsztatów bez wymogu NIP). Wpisy dodaje wyłącznie administrator bazy; użytkownicy nie mają do tabeli żadnego dostępu.';

alter table public.app_admins enable row level security;
revoke all on table public.app_admins from public, anon, authenticated;

-- Frontend dostaje wyłącznie odpowiedź o własnym koncie.
create or replace function public.is_app_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.app_admins a where a.user_id = auth.uid()
  );
$$;

revoke all on function public.is_app_admin() from public, anon;
grant execute on function public.is_app_admin() to authenticated;

comment on function public.is_app_admin() is
  'Czy zalogowane konto ma pełny dostęp właściciela aplikacji. Zwraca tylko true/false dla auth.uid().';

-- NIP obowiązkowy w bazie dla każdego poza administratorem aplikacji.
create or replace function public.workshops_enforce_tax_id()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.tax_id is null and not exists (
    select 1 from public.app_admins a where a.user_id = new.owner_user_id
  ) then
    raise exception 'Podaj NIP firmy (10 cyfr). NIP jest niepubliczny — w historii pojazdu widać tylko nazwę warsztatu.'
      using errcode = '23514';
  end if;
  return new;
end;
$$;

drop trigger if exists workshops_enforce_tax_id on public.workshops;
create trigger workshops_enforce_tax_id
  before insert or update on public.workshops
  for each row execute function public.workshops_enforce_tax_id();

commit;
