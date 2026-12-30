# Moto Service Story

Historia serwisowa pojazdu pod kodem QR. Właściciel pojazdu ma konto
i naklejkę z kodem QR (np. pod siedzeniem motocykla); po zeskanowaniu
kodu widać publiczną historię pojazdu, a warsztat dopisuje wpis
serwisowy — z PIN-em warsztatu od razu do historii, bez konta jako
zgłoszenie do akceptacji właściciela. Działa dla motocykli i samochodów.

Status: pilot zbudowany lokalnie 2026-12-28, **niewdrożony**.
Wdrożenie wyłącznie wg `docs/wdrozenie.md`, po zgodzie właściciela
projektu i teście na kopii bazy.

## Jak to działa (model wpisów)

| Autor | Jak dodaje | Status startowy | Podpis w historii |
|---|---|---|---|
| Warsztat z kontem i PIN-em | skan QR + 6-cyfrowy PIN, bez autoryzacji właściciela | `approved` | nazwa warsztatu |
| Właściciel | na swoim koncie | `approved` | „Wpis właściciela” |
| Warsztat bez konta | skan QR + formularz zgłoszenia | `pending` → właściciel akceptuje albo odrzuca | nazwa z zgłoszenia, oznaczona jako niezweryfikowana |

Zasady: sam QR daje tylko podgląd; wpisów nie kasuje się po cichu
(właściciel może oznaczyć wpis jako sporny z powodem); publiczny
podgląd nie pokazuje VIN, terminów PT/OC/AC ani danych właściciela;
przy sprzedaży pojazd wraz z historią przechodzi na konto kupującego
jednorazowym kodem przekazania. Szczegóły: `docs/model-bezpieczenstwa.md`
i `docs/kontrakt-pilot.md`.

## Struktura repozytorium

```
index.html                  aplikacja właściciela (pojazdy, PT/OC/AC, QR,
                            historia, akceptacje, warsztat/PIN, przekazanie)
public.html                 publiczny podgląd po tokenie QR + formularz wpisu
                            (warsztat z PIN-em / zgłoszenie bez konta)
regulamin.html              regulamin
polityka-prywatnosci.html   polityka prywatności
assets/app.css              wspólne style (mobile-first)
assets/logic.js             czysta logika: escapowanie HTML, walidacja,
                            etykiety statusów/autorów, formatowanie,
                            terminy PT/OC/AC, transliteracja do PDF
                            (działa w przeglądarce i w Node, testowana)
assets/qrcode.js            generowanie kodu QR lokalnie w przeglądarce
docs/kontrakt-pilot.md      kontrakt pilota: dane, API, frontend, testy
docs/model-bezpieczenstwa.md  model bezpieczeństwa i wpisów, stan obecny
docs/wdrozenie.md           kolejność wdrożenia pilota i cofnięcia
docs/wdrozenie-kroki.md     dokładne kroki wdrożenia w panelach Supabase/GitHub
docs/sql/                   backup przed migracją i weryfikacja po migracji
supabase/functions-panel/   jednoplikowe funkcje do wklejenia w panelu
                            (generowane: node tools/build-panel-functions.mjs)
docs/instrukcja-mechanika.md  jedna strona dla mechanika warsztatu pilotażowego
supabase/migrations/        0000_baseline.sql (rekonstrukcja stanu z panelu,
                            NIE wykonywać na produkcji),
                            0001_security_redesign.sql (migracja pilota)
supabase/functions/         Edge Functions pilota + stare funkcje z eksportu;
                            opis, zmienne środowiskowe i verify_jwt
                            w supabase/functions/README.md
tests/logic.test.mjs        testy jednostkowe assets/logic.js (node --test)
tests/migration-check.mjs   weryfikacja migracji na lokalnym Postgresie (PGlite)
```

Backend: Supabase (Postgres + Auth + Edge Functions). Frontend jest
statyczny, bez kroku budowania; konfiguracja Supabase (URL + anon key)
jest w plikach HTML, a dostępu bronią polityki RLS i Edge Functions.
Sekrety (service_role, `PIN_PEPPER`, klucze Stripe) żyją wyłącznie
w panelu Supabase — nigdy w repo.

## Uruchomienie lokalne

Wystarczy dowolny serwer statyczny w korzeniu repo, np.:

```bash
python3 -m http.server 8000
# albo: npx serve .
```

Tryb demo (dane przykładowe, zero sieci, bez logowania — do podglądu
i zrzutów ekranu):

- http://localhost:8000/index.html?demo=1 — aplikacja właściciela
  (lista pojazdów, widok pojazdu z historią i wpisem oczekującym),
- http://localhost:8000/public.html?demo=1 — publiczny podgląd
  i formularz wpisu warsztatu.

Bez `?demo=1` strony łączą się z prawdziwym projektem Supabase
z konfiguracji w HTML — lokalnie nie testuj na produkcji.

## Testy

Testy jednostkowe logiki (bez zależności, Node ≥ 18):

```bash
node --test tests/logic.test.mjs
```

Weryfikacja migracji na lokalnym silniku Postgres (PGlite — Postgres
w WASM; instalujemy poza repo, żeby nie dokładać zależności do projektu):

```bash
mkdir -p /tmp/mss-pglite && cd /tmp/mss-pglite
npm init -y && npm install @electric-sql/pglite
cd <repo> && node tests/migration-check.mjs
```

Skrypt odtwarza minimalny stub środowiska Supabase (role
anon/authenticated/service_role, schemat `auth`), wykonuje
`0000_baseline.sql`, dokłada dane testowe (pojazd, wpis przypisany,
wpis osierocony), wykonuje `0001_security_redesign.sql` i sprawdza
m.in. `get_public_history` (tylko approved+disputed, NULL dla złego
tokenu), polityki RLS, granty, limit 10 wpisów pending i idempotentność.
Kod wyjścia 0 = wszystko przeszło. To test na silniku Postgres, ale nie
na prawdziwym Supabase — przed wdrożeniem i tak obowiązuje test na kopii
bazy (patrz `docs/wdrozenie.md`).

## Poza pilotem

Płatności Stripe (`create_checkout`, `rapid-processor`) i limit FREE są
w pilocie wyłączone; stara funkcja `add-public-entry` jest do wyłączenia
przy wdrożeniu (zastępują ją `add-workshop-entry` i `submit-entry`).
PDF historii transliteruje polskie znaki do ASCII (standardowy font PDF
ich nie ma) — docelowo font z polskimi znakami.

