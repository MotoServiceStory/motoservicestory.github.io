# Supabase — backend Moto Service Story

Status: eksport lokalny ZROBIONY 2026-12-28 (kod funkcji + baseline schematu).
Nic z tego katalogu nie zostało wdrożone ani opublikowane. Dostęp do GitHuba
jest w trakcie odzyskiwania; pliki czekają lokalnie na publikację po zgodzie Kuby.

## Dlaczego ten katalog istnieje

Dziś repozytorium zawiera wyłącznie frontend (4 pliki HTML na GitHub Pages).
Cały backend żyje tylko w panelu Supabase (projekt „Moto Service”, plan Free,
eu-west-1) i nie da się go odtworzyć z repo:

- schemat bazy: `profiles`, `vehicles`, `service_reports`, `service_items`,
  `subscriptions` — odtworzony w `migrations/0000_baseline.sql`;
- polityki RLS — odtworzone w baseline; publiczne są tylko polityki
  `service_reports` (anonim czyta i dopisuje wpisy bez tokenu, zalogowany
  edytuje dowolny wpis), pozostałe tabele mają polityki „tylko własne”;
- Edge Functions: `add-public-entry`, `generate-vehicle-pdf-v2`,
  `generate-vehicle-pdf` (stara wersja), `create_checkout`,
  `rapid-processor` (webhook Stripe, na razie tylko loguje);
- ustawienia Auth: Email + Google, Site URL i Redirect URLs;
- zmienne środowiskowe funkcji (m.in. klucze Stripe) — **sekrety nigdy nie
  trafiają do repo**, w repo trzymamy tylko nazwy zmiennych.

Konsekwencja: utrata konta Supabase albo projektu = utrata backendu.
Na planie Free nie ma automatycznych backupów, a projekt po ok. 10 miesiącach
bezczynności zasnął (obudzony 2026-12-28). Backend musi trafić do repo,
żeby dało się go odtworzyć, przeglądać i testować jak kod, a nie jak
ustawienia w panelu.

## Zawartość i co jeszcze ma trafić do repo

1. `supabase/migrations/` — migracje schematu w kolejności zastosowania:
   - `0000_baseline.sql` — ZROBIONE: obecny schemat odtworzony z panelu
     (tabele, kolumny, klucze, 15 polityk RLS, funkcje i triggery),
     rekonstrukcja stanu na 2026-12-28, nie do wykonywania na produkcji;
   - `0001_security_redesign.sql` — szkic naprawy bezpieczeństwa
     (patrz `docs/model-bezpieczenstwa.md`); **nie wykonywać** przed testem
     na kopii bazy.
2. `supabase/functions/<nazwa>/` — ZROBIONE: kod 5 Edge Functions pobrany
   z panelu („Download as ZIP”), przeskanowany — brak sekretów wprost;
   lista zmiennych środowiskowych (tylko nazwy) w `functions/README.md`.
3. `supabase/config.toml` (lub opis w README) — ustawienia Auth: providerzy,
   Site URL, Redirect URLs; bez kluczy.
4. Procedura odtworzenia projektu od zera: nowy projekt Supabase → migracje →
   funkcje → zmienne środowiskowe → ustawienia Auth → test logowania, QR, PDF.
5. Procedura kopii zapasowej: eksport danych (pg_dump / eksport CSV tabel)
   przed każdą migracją i cyklicznie w pilotażu; miejsce przechowywania kopii
   poza Supabase (decyzja Kuby).

## Zasady

- Żadnych sekretów, kluczy service_role, tokenów pojazdów ani danych
  osobowych w repo — także w commitach „tymczasowych”.
- Każda zmiana schematu/RLS jako nowa migracja, nigdy edycja wdrożonej.
- Migracje testujemy najpierw na kopii bazy (lokalnie lub osobny projekt),
  dopiero potem na produkcji, po zgodzie Kuby.
- Kasowanie danych (w tym osieroconych wpisów i danych testowych) wymaga
  osobnego „tak” Kuby i wcześniejszego eksportu.
- Po odzyskaniu dostępu do GitHuba: publikacja tego katalogu jako osobny
  commit/PR, bez zmian w plikach aplikacji w tym samym kroku.
