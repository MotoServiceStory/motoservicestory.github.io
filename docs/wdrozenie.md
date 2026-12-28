# Wdrożenie pilota Moto Service Story

Status: procedura przygotowana lokalnie 2026-12-28. **Nic z pilota nie
zostało jeszcze wdrożone.** Kuba zatwierdził demo i wdrożenie
2026-12-28 („Jest super. Możemy wprowadzać full opcje.”). Dokładna
lista kroków dla wykonawcy w panelach: `docs/wdrozenie-kroki.md`
(backup/weryfikacja SQL w `docs/sql/`, jednoplikowe funkcje do
wklejenia w panelu w `supabase/functions-panel/`). Migrację, funkcje i frontend wdrażamy
razem, w jednym oknie — zaostrzenie RLS celowo wyłącza stary frontend
i starą funkcję `add-public-entry`.

Kontekst: `docs/kontrakt-pilot.md`, `docs/model-bezpieczenstwa.md`,
`supabase/functions/README.md`, nagłówki migracji
`supabase/migrations/0001_security_redesign.sql`.

## Kolejność wdrożenia

### 0. Przygotowanie (lokalnie, bez produkcji)

- [ ] Testy logiki: `node --test tests/logic.test.mjs` — wszystkie zielone.
- [ ] Weryfikacja migracji na lokalnym Postgresie:
      `node tests/migration-check.mjs` (PGlite w `/tmp`, instrukcja
      w README) — wszystkie sprawdzenia OK.
- [ ] `deno check` dla funkcji pilota (w środowisku budowy nie było
      deno; składnia była sprawdzana tylko esbuildem).
- [ ] Podgląd frontendu w trybie demo (`?demo=1`) na telefonie.

### 1. Backup

- [ ] Eksport bazy produkcyjnej (pg_dump albo eksport tabel z panelu)
      i zapisanie kopii **poza Supabase**, z datą w nazwie.
- [ ] Eksport kodu obecnych Edge Functions i ustawień Auth (Site URL,
      Redirect URLs, providerzy) — na wypadek cofnięcia.
- [ ] Zapisanie obecnej listy polityk (`pg_policies` dla schematu
      `public`): migracja zdejmuje polityki o nazwach z baseline
      2026-12-28; jeśli w panelu doszło coś później, trzeba to zdjąć
      ręcznie, inaczej publiczny dostęp może zostać.

### 2. Test na kopii bazy

- [ ] Odtworzyć kopię bazy w osobnym projekcie Supabase (albo lokalnie)
      z danymi zbliżonymi do produkcji — w tym z osieroconymi wpisami.
- [ ] Wykonać `0001_security_redesign.sql` na kopii (nie
      `0000_baseline.sql` — to rekonstrukcja, na istniejącej bazie
      skończy się błędami „already exists”).
- [ ] Scenariusze na kopii: anonim (podgląd po tokenie, brak dostępu
      do tabel), właściciel (pojazdy, wpisy, akceptacja/odrzucenie/
      sporny), warsztat z PIN-em (poprawny i błędny PIN, blokada),
      zgłoszenie bez konta (limit 10 pending), przekazanie pojazdu,
      PDF (approved+disputed), próba zmiany `profiles.plan` z konta
      użytkownika, próba odczytu cudzych pojazdów i wpisów.

### 3. Sekret PIN_PEPPER

- [ ] Wygenerować losowy sekret min. 32 znaki i ustawić jako
      `PIN_PEPPER` w Edge Functions → Secrets (tylko panel, nigdy repo,
      nigdy czat).
- [ ] Pamiętać: zmiana `PIN_PEPPER` unieważnia wszystkie PIN-y
      warsztatów i kody przekazania. Bez sekretu funkcje PIN/kodu
      zwracają błąd konfiguracji (500).

### 4. Migracja na produkcji

- [ ] Wykonać `0001_security_redesign.sql` w SQL Editorze / przez CLI,
      w oknie wdrożeniowym razem z krokami 5–6.
- [ ] Migracja nie kasuje danych; FK do pojazdów i ograniczenia
      zakładane są jako `NOT VALID`, więc osierocone wpisy nie blokują
      wdrożenia. `VALIDATE CONSTRAINT` dopiero po decyzji o nich (pkt 9).
- [ ] Po migracji sprawdzić `pg_policies`: żadna polityka nie dopuszcza
      roli `public`/`anon`, `service_reports` ma tylko SELECT/INSERT
      właściciela.

### 5. Edge Functions pilota

Wdrożyć funkcje: `add-workshop-entry`, `submit-entry`, `review-entry`,
`create-workshop`, `vehicle-transfer`, `generate-vehicle-pdf-v2`
(wspólny kod `_shared/helpers.ts`).

- [ ] Dla każdej funkcji pilota ustawić `verify_jwt=false` w panelu
      (i/lub `supabase/config.toml`) i zweryfikować po wdrożeniu —
      same pliki `deno.json` w katalogach funkcji mogą nie wystarczyć.
      Uzasadnienie: mechanik bez konta nie ma JWT, a funkcje zalogowane
      weryfikują JWT i własność w kodzie (szczegóły:
      `supabase/functions/README.md`).
- [ ] Sprawdzić zmienne środowiskowe: `SUPABASE_URL`,
      `SUPABASE_SERVICE_ROLE_KEY` (wstrzykiwane), `PIN_PEPPER` (krok 3).
- [ ] Smoke test każdej funkcji na produkcji danymi testowymi
      (błędny PIN zwraca generyczny 401, zgłoszenie ląduje jako pending).

### 6. Frontend

- [ ] Opublikować nowy frontend (`index.html`, `public.html`, `assets/`,
      strony prawne) w tym samym oknie co migrację i funkcje.
- [ ] Sprawdzić na telefonie: logowanie, lista pojazdów, QR (generowany
      lokalnie, bez zewnętrznego serwisu), podgląd publiczny, formularz
      warsztatu, PDF.

### 7. Wyłączenie starych funkcji i Stripe poza pilotem

- [ ] Wyłączyć/usunąć `add-public-entry` (zastąpiona przez
      `add-workshop-entry` + `submit-entry`) oraz starą zaślepkę
      `generate-vehicle-pdf`.
- [ ] Stripe poza pilotem: `create_checkout` i `rapid-processor` bez
      zmian, paywall i limit FREE wyłączone; zmienne Stripe zostają
      tylko w panelu.

### 8. Rotacja tokenów testowych i warsztat pilotażowy

- [ ] Zrotować `public_token` pojazdów testowych (link z tokenem
      trafiał wcześniej do zewnętrznego generatora QR i był widoczny
      na zrzucie ekranu): w aplikacji „Wygeneruj nowy kod QR”, wydrukować
      nowe naklejki. Stare naklejki przestają działać.
- [ ] Utworzenie warsztatu pilotażowego: właściciel warsztatu zakłada
      konto w aplikacji, w sekcji „Warsztat i PIN” podaje nazwę
      warsztatu i 6-cyfrowy PIN (nie trywialny: nie `123456`, nie
      powtórzona cyfra; PIN musi być unikalny w systemie — zajęty PIN
      zwraca 409, wtedy wybrać inny).
- [ ] Rotacja PIN-u: ten sam formularz z nowym PIN-em aktualizuje
      istniejący warsztat konta; stary PIN przestaje działać od razu.
- [ ] Przekazać mechanikowi `docs/instrukcja-mechanika.md` i zrobić
      jeden wpis próbny na pojeździe testowym.

## Cofnięcie (rollback)

- **Frontend**: wrócić do poprzedniego commita/wersji plików HTML
  i opublikować ponownie. Uwaga: stary frontend na nowych politykach
  RLS nie zadziała w pełni (publiczny podgląd i dodawanie wpisów
  anonimowo są celowo wyłączone) — cofnięcie samego frontendu nie
  przywraca starego zachowania.
- **Edge Functions**: wdrożyć poprzednie wersje funkcji z eksportu
  z kroku 1. Funkcje pilota można wyłączyć niezależnie; wyłączenie
  `add-workshop-entry`/`submit-entry` zamyka dopisywanie wpisów przez
  warsztaty, podgląd i konto właściciela działają dalej.
- **Migracja**: nie ma skryptu cofającego. Część da się cofnąć ręcznie
  osobną migracją (zdjęcie nowych polityk/triggerów, przywrócenie
  starych polityk z baseline, usunięcie nowych tabel/kolumn) — ale
  przywrócenie publicznych polityk `service_reports` oznacza powrót
  krytycznej luki, więc to ostateczność. Danych migracja nie kasuje,
  więc wpisy dodane po wdrożeniu (statusy, podpisy warsztatów, PIN-y
  jako hashe) po ręcznym cofnięciu schematu trzeba zachować albo
  świadomie porzucić. **Pełny powrót do stanu sprzed wdrożenia =
  restore z backupu z kroku 1** i utrata danych zapisanych po backupie.
- **`PIN_PEPPER`**: usunięcie/zmiana sekretu unieważnia PIN-y i kody
  przekazania — to nie jest sposób na rollback, tylko awaryjne
  odwołanie wszystkich PIN-ów naraz (potem każdy warsztat ustawia PIN
  od nowa).

## Decyzje przyjęte do wdrożenia (Kuba może zmienić)

1. **Osierocone wpisy archiwizujemy, nie kasujemy** — po smoke teście
   przenosimy je do `service_reports_archive` i dopiero potem
   `VALIDATE CONSTRAINT` (dokładny SQL w `docs/wdrozenie-kroki.md`,
   krok 9). Pozostałe wpisy testowe (`approved`/`owner`) zostają.
2. **Brak kasowania wpisów**: właściciel oznacza wpis jako sporny
   z powodem; usunięcie (np. dane osobowe we wpisie) to ręczna
   procedura z audytem. Do opisania w regulaminie.
3. **Zakres publicznego podglądu**: dziś po tokenie QR widać nazwę
   i model pojazdu, przebieg oraz wpisy approved+disputed z notatkami
   i podpisami warsztatów; nie widać VIN, PT/OC/AC, danych właściciela
   ani wpisów pending/rejected. Czy notatki mają być publiczne, czy
   część ma być prywatna? Czy podgląd ma zostać bez logowania także
   po pilotażu?
4. **Plan Free / backup**: Free nie ma automatycznych backupów,
   a projekt usypia po długiej bezczynności. Decyzja: plan płatny,
   cykliczny eksport poza Supabase, czy akceptacja ryzyka na pilotaż
   z jednym warsztatem — i kto robi kopie oraz jak często.
5. **Nazwa**: „Moto Service Story” — zostaje, czy zmieniamy przed
   pokazaniem warsztatowi/klientom (nazwa wpływa na naklejki, regulamin
   i ewentualną domenę).
6. **Pilot darmowy**: paywall i limit FREE wyłączone; powrót płatności
   Stripe to osobna decyzja po pilotażu.
