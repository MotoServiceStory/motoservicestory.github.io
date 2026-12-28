# Wdrożenie pilota — dokładne kroki dla wykonawcy

Kuba zatwierdził demo 2026-12-28 („Jest super. Możemy wprowadzać full
opcje.”). Ten dokument to lista kroków do wykonania w panelach Supabase
i GitHub, w podanej kolejności, w jednym oknie wdrożeniowym. Kontekst
i rollback: `docs/wdrozenie.md`. Kod źródłowy: gałąź `pilot` tego repo.

## Decyzje przyjęte do wdrożenia (Kuba może zmienić)

- **Osierocone wpisy archiwizujemy, nie kasujemy** (krok 9, po smoke
  teście; dopiero potem walidacja FK).
- **Pilot darmowy**: paywall i limit FREE wyłączone, Stripe poza pilotem
  (`create_checkout`, `rapid-processor` bez zmian).
- **Brak kasowania wpisów w aplikacji**: właściciel oznacza wpis jako
  sporny z powodem; usunięcie to ręczna procedura z audytem.
- Zakres publicznego podglądu bez zmian: nazwa/model, przebieg, wpisy
  approved+disputed z notatkami i podpisami; bez VIN, PT/OC/AC i danych
  właściciela.

## Zasady bezpieczeństwa wykonawcy

- Sekretów (`PIN_PEPPER`, service_role, klucze Stripe, hasła) nie
  wpisywać do czatu, repo ani raportów — tylko do panelu Supabase.
- Backup z kroku 1 zawiera dane osobowe — zapisać poza repo, nie
  commitować.
- Przy błędzie na którymkolwiek kroku: STOP, zapisać dokładny komunikat
  błędu i nie improwizować kolejnych kroków. Migracja działa w transakcji
  (`begin`/`commit`), więc błąd = brak zmian w bazie.

## Krok 1. Backup i kontrola stanu (Supabase → SQL Editor)

1. Otworzyć projekt „Moto Service” → SQL Editor → New query.
2. Wykonać po kolei zapytania z `docs/sql/backup-przed-migracja.sql`:
   liczniki wierszy (zapisać liczby), eksport JSON tabel (pobrać wynik,
   zapisać poza Supabase z datą w nazwie), lista polityk, lista kolumn,
   liczba osieroconych wpisów (oczekiwane 2).
3. **Kontrola polityk**: wynik zapytania 3 ma odpowiadać baseline
   z 2026-12-28 (15 polityk; publiczne tylko na `service_reports`:
   „Allow public read”, „Allow public insert”). Jeśli jest polityka
   spoza baseline — STOP i zgłosić, migracja jej nie zdejmie.
4. Zapisać obecne ustawienia Auth (Authentication → URL Configuration:
   Site URL i Redirect URLs; Providers: Email, Google) oraz listę
   Edge Functions z ich ustawieniem verify_jwt. Kod obecnych funkcji
   jest już wyeksportowany w repo (`supabase/functions/`).

## Krok 2. Sekret PIN_PEPPER (Supabase → Edge Functions → Secrets)

1. Wygenerować losowy sekret min. 32 znaki (zalecane 48, znaki
   alfanumeryczne) w menedżerze haseł / generatorze — nie wymyślać ręcznie.
2. Dodać sekret o nazwie dokładnie `PIN_PEPPER` z tą wartością.
   Wartości nigdzie nie zapisywać poza panelem; w raporcie tylko
   potwierdzić ustawienie.
3. Pamiętać: późniejsza zmiana `PIN_PEPPER` unieważnia wszystkie PIN-y
   warsztatów i kody przekazania pojazdu.

## Krok 3. Migracja bazy (Supabase → SQL Editor)

1. New query, wkleić **całą** zawartość pliku
   `supabase/migrations/0001_security_redesign.sql` (580 linii) i wykonać
   (Run). **Nie wykonywać** `0000_baseline.sql` — to rekonstrukcja stanu.
2. Oczekiwany wynik: sukces bez błędów. Przy błędzie: STOP (transakcja
   cofa zmiany), zapisać komunikat i zgłosić.
3. Od tego momentu stary frontend i stara funkcja `add-public-entry`
   przestają działać poprawnie — to celowe, kroki 4–6 wykonać od razu.

## Krok 4. Weryfikacja bazy (SQL Editor)

Wykonać zapytania z `docs/sql/weryfikacja-po-migracji.sql` i porównać
z oczekiwanymi wynikami opisanymi w komentarzach: liczniki bez zmian,
zero polityk dla `public`/`anon`, `service_reports` tylko SELECT/INSERT
właściciela, nowe tabele puste, zły token podglądu zwraca NULL.
Niezgodność = STOP przed publikacją frontendu.

## Krok 5. Edge Functions (Supabase → Edge Functions)

Dla każdej funkcji z tabeli: Deploy a new function → Via Editor
(nowa) albo otworzyć istniejącą i podmienić kod (aktualizacja),
nazwa dokładnie jak w tabeli, wkleić **całą** zawartość pliku
jednoplikowego z `supabase/functions-panel/`, ustawić
**Verify JWT = OFF** (`verify_jwt=false`), Deploy.

| Funkcja | Plik do wklejenia | Nowa / aktualizacja | verify_jwt |
|---|---|---|---|
| `add-workshop-entry` | `supabase/functions-panel/add-workshop-entry.ts` | nowa | OFF |
| `submit-entry` | `supabase/functions-panel/submit-entry.ts` | nowa | OFF |
| `review-entry` | `supabase/functions-panel/review-entry.ts` | nowa | OFF |
| `create-workshop` | `supabase/functions-panel/create-workshop.ts` | nowa | OFF |
| `vehicle-transfer` | `supabase/functions-panel/vehicle-transfer.ts` | nowa | OFF |
| `generate-vehicle-pdf-v2` | `supabase/functions-panel/generate-vehicle-pdf-v2.ts` | aktualizacja istniejącej | OFF |

Uwagi:

- Pliki panelowe są generowane z `supabase/functions/<nazwa>/index.ts`
  + `_shared/helpers.ts` komendą `node tools/build-panel-functions.mjs`.
  Nie edytować ich ręcznie; poprawki tylko w źródłach i regeneracja.
- `verify_jwt=false` jest celowe: mechanik bez konta nie ma JWT,
  a funkcje zalogowane weryfikują JWT i własność w kodzie
  (`supabase/functions/README.md`). Po deployu sprawdzić w ustawieniach
  każdej funkcji, że Verify JWT jest faktycznie wyłączone.
- Zmienne `SUPABASE_URL` i `SUPABASE_SERVICE_ROLE_KEY` wstrzykuje
  Supabase; ręcznie ustawiany jest tylko `PIN_PEPPER` (krok 2).
- Po deployu każdej funkcji: brak błędów w logach funkcji przy
  wywołaniu testowym z kroku 7.

## Krok 6. Frontend i Auth URL (GitHub + Supabase)

1. GitHub: wypchnąć gałąź `pilot` do repozytorium
   `MotoServiceStory/motoservicestory.github.io` i scalić do `main`
   (GitHub Pages serwuje z `main`, katalog główny). Publikowane pliki
   aplikacji: `index.html`, `public.html`, `regulamin.html`,
   `polityka-prywatnosci.html`, `assets/` — ścieżki względne, bez kroku
   budowania. Reszta repo (docs/, supabase/, tests/, tools/) może zostać
   w repo; nie zawiera sekretów (anon key w HTML jest kluczem publicznym).
2. Poczekać na przebudowę GitHub Pages i otworzyć
   https://motoservicestory.github.io/ — ma pokazać nowy ekran logowania.
3. Supabase → Authentication → URL Configuration:
   - Site URL: `https://motoservicestory.github.io/`
     (uwaga: wcześniej był wpisany wariant ze ścieżką `/MotoServiceStory/`,
     który nie pasuje do adresu aplikacji — poprawić),
   - Redirect URLs: dodać `https://motoservicestory.github.io/**`.
4. Tryb demo (`?demo=1`) zostaje w kodzie, ale nie jest wymuszony —
   bez parametru aplikacja łączy się z produkcją.

## Krok 7. Smoke test na produkcji (telefon, dane testowe)

1. Logowanie magic linkiem i Google; lista pojazdów Kuby widoczna.
2. Pojazd testowy: historia, terminy PT/OC/AC, kod QR generowany
   w aplikacji.
3. Zeskanować QR telefonem bez logowania: publiczna historia widoczna,
   bez VIN i terminów.
4. Utworzyć warsztat testowy z PIN-em (sekcja „Warsztat i PIN”),
   dodać wpis przez formularz PIN z widoku QR — wpis od razu
   w historii, podpisany nazwą warsztatu. Błędny PIN = generyczny błąd.
5. Zgłosić wpis bez konta — u właściciela pojawia się w „Akceptacja”,
   akceptacja przenosi go do historii; odrzucenie usuwa z oczekujących.
6. PDF historii pobiera się dla właściciela i z widoku QR.
7. Przekazanie pojazdu: wygenerować kod, przyjąć na drugim koncie
   testowym (historia zostaje), potem przekazać z powrotem.
8. Logi Edge Functions bez błędów 500 podczas powyższych.

## Krok 8. Wyłączenie starych funkcji i rotacja tokenów

1. Edge Functions: usunąć/wyłączyć `add-public-entry` oraz zaślepkę
   `generate-vehicle-pdf`. `create_checkout` i `rapid-processor`
   zostawić bez zmian (Stripe poza pilotem).
2. Rotacja tokenów QR pojazdów testowych: w aplikacji przy pojeździe
   „Wygeneruj nowy kod QR” dla każdego pojazdu testowego, wydrukować
   nowe naklejki. Stary link z tokenem (zewnętrzny generator QR,
   zrzut ekranu) przestaje działać — sprawdzić starym linkiem.
3. Warsztat pilotażowy: konto właściciela warsztatu, nazwa + PIN
   (6 cyfr, nietrywialny, unikalny), wpis próbny, przekazanie
   `docs/instrukcja-mechanika.md`.

## Krok 9. Archiwizacja osieroconych wpisów (po smoke teście)

Decyzja: archiwizujemy, nie kasujemy. Wykonać w SQL Editor dopiero,
gdy backup z kroku 1 jest zapisany, a smoke test przeszedł:

```sql
begin;
create table if not exists public.service_reports_archive
  (like public.service_reports including all);
insert into public.service_reports_archive
  select r.* from public.service_reports r
  where r.vehicle_id is not null
    and not exists (select 1 from public.vehicles v where v.id = r.vehicle_id);
delete from public.service_reports r
  where r.vehicle_id is not null
    and not exists (select 1 from public.vehicles v where v.id = r.vehicle_id);
alter table public.service_reports
  validate constraint service_reports_vehicle_fk;
alter table public.service_reports
  validate constraint service_reports_status_check;
alter table public.service_reports
  validate constraint service_reports_author_type_check;
alter table public.service_reports
  validate constraint service_reports_mileage_check;
alter table public.service_reports
  validate constraint service_reports_lengths_check;
commit;
```

Po wykonaniu: licznik `service_reports` mniejszy o liczbę osieroconych
(oczekiwane 2), `service_reports_archive` ma te wiersze, ograniczenia
mają `convalidated = true` (zapytanie 8 z weryfikacji). Tabela archiwum:
włączyć RLS bez polityk (dostęp tylko service_role/panel), jeśli panel
o to zapyta.

## Rollback (skrót; szczegóły w docs/wdrozenie.md)

- Frontend: powrót do poprzedniego commita na `main` — ale stary
  frontend na nowych politykach RLS nie działa w pełni.
- Funkcje: poprzednie wersje z eksportu w repo; funkcje pilota można
  wyłączyć niezależnie.
- Baza: brak skryptu cofającego; pełny powrót = restore z backupu
  kroku 1 z utratą danych zapisanych po backupie. Dlatego backup
  i weryfikacja przed publikacją są obowiązkowe.
- `PIN_PEPPER`: zmiana/usunięcie = awaryjne odwołanie wszystkich
  PIN-ów i kodów, nie rollback.

## Ryzyka znane przed wdrożeniem

- Migracja przetestowana na lokalnym Postgresie (PGlite, 30/30)
  i idempotentna, ale nie na kopii prawdziwego projektu Supabase;
  różnice środowiska (role, rozszerzenia, Auth) mogą wyjść dopiero
  w kroku 3 — transakcja chroni przed częściowym wdrożeniem.
- Funkcje sprawdzone składniowo (bundle) i testami logiki (60/60),
  bez `deno check` i bez uruchomienia na Supabase; smoke test z kroku 7
  jest pierwszą próbą na żywo, zwłaszcza PDF (import pdf-lib z esm.sh).
- Limit prób PIN-u częściowo w pamięci izolatu funkcji — docelowo
  rate limit platformy.
- Plan Free: brak automatycznych backupów i usypianie projektu po
  bezczynności. Przed pilotem z klientami warsztatu zdecydować:
  plan płatny albo cykliczny eksport poza Supabase.
- Supabase JS ładowany z CDN (jsdelivr) — awaria CDN = brak logowania;
  docelowo zwendorować jak bibliotekę QR.
