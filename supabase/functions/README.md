# Edge Functions — backend pilota Moto Service Story

Status: kod pilota zbudowany lokalnie 2026-12-28 wg
`docs/kontrakt-pilot.md`. **Nic nie zostało wdrożone** — wdrożenie razem
z migracją `0001_security_redesign.sql` i nowym frontendem, w jednym
oknie, po zgodzie Kuby i teście na kopii bazy.

Do wdrożenia z panelu Supabase służą jednoplikowe wersje
`supabase/functions-panel/<nazwa>.ts` (helpery wbudowane, generowane
komendą `node tools/build-panel-functions.mjs`); kroki deployu:
`docs/wdrozenie-kroki.md`.

Wszystkie funkcje pilota: POST, JSON, CORS `*`, błędy
`{error: "komunikat po polsku"}` bez szczegółów bazy. Wspólny kod:
`_shared/helpers.ts` (CORS, odpowiedzi, walidacja pól wpisu, HMAC
PIN/kodu przez WebCrypto, klient service_role, weryfikacja JWT).

## Funkcje pilota

| Funkcja | Wejście | Autoryzacja | Wynik |
|---|---|---|---|
| `add-workshop-entry` | `{token|code, pin?, type, title, note, mileage, date}` | JWT właściciela warsztatu (bez PIN-u) albo token QR pojazdu + PIN mechanika bez konta | 201 `{ok, workshop_name}`; wpis `approved`/`workshop` ze snapshotem nazwy. Błędny PIN 401 generycznie; blokada po 5 błędach na 15 min + limit prób per IP/token |
| `submit-entry` | `{token, workshop_name, type, title, note, mileage, date}` | token QR pojazdu | 201 `{ok}`; wpis `pending`/`workshop_unverified`. Maks. 10 pending na pojazd (429) |
| `review-entry` | `{report_id, action: approve\|reject\|dispute, reason?}` | JWT właściciela pojazdu | 200 `{ok, status}`; przejścia pending→approved/rejected, approved→disputed z powodem |
| `create-workshop` | `{name, pin}` | JWT | 201 `{ok, workshop_id}`; zakłada warsztat albo rotuje PIN istniejącego warsztatu konta. PIN zajęty 409 |
| `vehicle-transfer` | `{action: create\|cancel, vehicle_id}` albo `{action: accept, code}` | JWT (create/cancel: właściciel) | create: 201 `{code, expires_at}` (10 znaków, 7 dni); accept: 200 `{ok, vehicle_name}`, zmiana właściciela, token QR bez zmian |
| `generate-vehicle-pdf-v2` | `{vehicle_id}` albo `{token}` | JWT właściciela albo token QR | PDF tylko z wpisami approved+disputed (sporne oznaczone z powodem), podpis autora/warsztatu. Błędy zapytań → 500 JSON, nigdy cicha pusta lista |

Publiczny podgląd historii to nie Edge Function, tylko RPC
`get_public_history(p_token)` z migracji 0001 (tylko approved+disputed,
minimalne pola, bez VIN i PT/OC/AC).

Walidacja wspólna (helpers): typ usługi z listy
(`olej, naped, opony, tarcze, klocki, plyn, lagi, mechaniczne`),
tytuł ≤ 120 znaków, notatka ≤ 1000, nazwa warsztatu 2–120,
przebieg całkowity ≥ 0, data usługi `YYYY-MM-DD` nie z przyszłości
(tolerancja 1 dzień, strefa Europe/Warsaw). Data usługi zapisuje się
do istniejącej kolumny `service_reports.date`.

PIN warsztatu: 6 cyfr, unikalny. W bazie `pin_lookup` =
HMAC-SHA256(`PIN_PEPPER`, `pin-lookup:v1:` + PIN) do wyszukania oraz
`pin_hash` = HMAC-SHA256(`PIN_PEPPER`, `pin-verify:v1:` + sól + `:` + PIN)
do weryfikacji. Kod przekazania analogicznie (`transfer-code:v1:`),
w bazie tylko hash.

PDF: polskie znaki są transliterowane do ASCII (ą→a, ł→l, ż→z itd.),
bo standardowy font PDF (Helvetica w pdf-lib) nie ma polskich znaków
diakrytycznych i rysowanie ich kończy się błędem. Informacja o tym
jest też w treści PDF. Docelowo osadzić font z polskimi znakami.

## Zmienne środowiskowe (tylko nazwy)

| Nazwa | Skąd | Uwagi |
|---|---|---|
| `SUPABASE_URL` | wstrzykiwana przez Supabase | — |
| `SUPABASE_SERVICE_ROLE_KEY` | wstrzykiwana przez Supabase | funkcje działają na service_role i omijają RLS; autoryzacja jest w kodzie |
| `PIN_PEPPER` | ustawić ręcznie (Edge Functions → Secrets) | min. 32 znaki losowe. **Zmiana unieważnia wszystkie PIN-y warsztatów i kody przekazania.** Bez niej funkcje PIN/kodu zwracają 500 |

Wartości sekretów nigdy nie trafiają do repo.

## verify_jwt=false — dlaczego

Wszystkie funkcje pilota wdrażamy z `verify_jwt=false`
(w katalogach funkcji leżą pliki `deno.json` z tą intencją, jak
w eksporcie z panelu; przy wdrożeniu ustawić to też w panelu /
`supabase/config.toml` i zweryfikować, bo sam `deno.json` może nie
wystarczyć):

- funkcje publiczne (`add-workshop-entry`, `submit-entry`, wariant
  tokenowy PDF) woła mechanik bez konta — nie ma JWT użytkownika,
  autoryzacją jest token QR + PIN, sprawdzane w kodzie;
- funkcje zalogowane (`review-entry`, `create-workshop`,
  `vehicle-transfer`, wariant właścicielski PDF) weryfikują JWT
  w kodzie przez `supabase.auth.getUser(token)` (helpers.requireUser),
  a potem sprawdzają własność pojazdu/wpisu. Jeden model autoryzacji
  w kodzie zamiast mieszania bramki platformy z logiką;
- nagłówek `apikey` (anon key) nadal jest wymagany przez bramkę
  Supabase — to nie jest sekret, jest w frontendzie.

Konsekwencja: funkcja z `verify_jwt=false` jest osiągalna dla każdego,
więc walidacja wejścia i autoryzacja w kodzie są krytyczne — nie wolno
dodawać funkcji pilota bez nich.

## Stare funkcje (eksport z panelu 2026-12-28)

| Funkcja | Status |
|---|---|
| `add-public-entry` | **Do wyłączenia przy wdrożeniu pilota.** Zastąpiona przez `add-workshop-entry` + `submit-entry`. Stara wersja: wpis po samym tokenie, limit FREE 2 wpisy, bez nazwy warsztatu i statusów |
| `generate-vehicle-pdf` | Stara zaślepka („PDF backend is alive”). Poza pilotem, do usunięcia |
| `create_checkout` | Stripe Checkout, sesja niepowiązana z użytkownikiem. **Poza pilotem** — paywall i limit FREE wyłączone, nie wdrażamy zmian |
| `rapid-processor` | Webhook Stripe (weryfikuje podpis, tylko loguje, nie nadaje Premium). **Poza pilotem** |

Zmienne Stripe (`STRIPE_SECRET_KEY`, `STRIPE_PRICE_ID`,
`STRIPE_WEBHOOK_SECRET`) zostają tylko w panelu; pilot ich nie używa.

## Ograniczenia znane przy budowie

- Blokada PIN-u: błędny PIN nie trafia w żaden warsztat (wyszukiwanie
  idzie po PIN-ie), więc licznik `failed_attempts` w `workshop_pins`
  rośnie tylko przy niezgodności hasha dla znalezionego PIN-u
  (np. po zmianie `PIN_PEPPER`). Realną ochronę przed zgadywaniem daje
  w pilocie limit prób per (IP, token pojazdu) w pamięci izolatu
  funkcji — ulotny przy restarcie izolatu. Docelowo rate limit
  na poziomie platformy/API.
- Przyjęcie przekazania pojazdu to sekwencja warunkowych UPDATE-ów
  z wycofaniem rezerwacji kodu przy błędzie, nie jedna transakcja SQL.
  Docelowo funkcja RPC w bazie.
- Limit 10 pending egzekwuje też trigger `enforce_pending_limit`
  z migracji 0001, więc wyścig COUNT/INSERT nie przekroczy limitu.
- Składnia TS sprawdzona lokalnie esbuildem (bundle z zewnętrznymi
  importami URL); brak deno w środowisku budowy, więc bez type-checka
  Deno i bez uruchomienia funkcji. Przed wdrożeniem: `deno check`
  i test na kopii projektu Supabase.
