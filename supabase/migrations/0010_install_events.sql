-- 0010_install_events.sql — anonimowy licznik instalacji PWA
-- (2026-12-29, Kuba: „Ok” na licznik kliknięć przycisku pobierania
-- i przyjętych instalacji w monitoringu, bez kosztów i bez danych
-- osobowych).
--
-- Zapisujemy WYŁĄCZNIE: typ zdarzenia, platformę, źródło (który
-- przycisk) i dzień. Żadnych danych osobowych, żadnego IP, żadnego
-- identyfikatora urządzenia ani użytkownika — wiersza nie da się
-- powiązać z osobą. Zdarzenia:
--   install_click      — kliknięcie „Pobierz/Zainstaluj aplikację”,
--   install_accepted   — przyjęta instalacja (prompt / appinstalled),
--   standalone_launch  — uruchomienie jako zainstalowana PWA
--                        (frontend wysyła maks. raz dziennie z urządzenia).
--
-- RLS włączone i CELOWO bez polityk dla anon/authenticated: bezpośredni
-- zapis i odczyt z przeglądarki są zablokowane. Jedyna droga zapisu to
-- Edge Function install-stats (service_role), która waliduje wartości
-- z list poniżej, limituje spam per IP w pamięci izolatu (IP nie jest
-- zapisywane) i ma dzienny limit łączny. Odczyt tylko service_role /
-- panel / monitoring przez Management API.

begin;

create table if not exists public.install_events (
  id bigint generated always as identity primary key,
  event_type text not null
    check (event_type in ('install_click', 'install_accepted', 'standalone_launch')),
  platform text not null
    check (platform in ('android', 'ios', 'desktop', 'other')),
  source text not null
    check (source in ('login', 'offer', 'home', 'standalone', 'test')),
  day date not null default (now() at time zone 'Europe/Warsaw')::date
);

comment on table public.install_events is
  'Anonimowy licznik instalacji PWA: tylko typ zdarzenia, platforma, źródło i dzień. Bez danych osobowych i bez IP. Zapis wyłącznie przez Edge Function install-stats (service_role), odczyt tylko service_role/monitoring.';

create index if not exists install_events_day_type_idx
  on public.install_events (day, event_type);

alter table public.install_events enable row level security;

-- Brak polityk = brak dostępu dla anon i authenticated.
-- Dodatkowo odbieramy uprawnienia tabelowe, żeby PostgREST nie
-- wystawiał tabeli publicznie nawet przy zmianie polityk w przyszłości.
revoke all on table public.install_events from public, anon, authenticated;
grant select, insert on table public.install_events to service_role;
grant usage, select on sequence public.install_events_id_seq to service_role;

commit;
