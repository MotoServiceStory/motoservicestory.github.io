# Kontrakt pilota — Moto Service Story (lokalny, 2026-12-28)

Decyzje koordynatora na czas budowy. Obowiązują frontend, backend i testy.

## Dane
- Data usługi = istniejąca kolumna `service_reports.date` (nullable).
  NIE dodajemy `service_date`; API zwraca ją jako `service_date`.
- PT/OC/AC działają: migracja dodaje `vehicles.inspection_date`,
  `insurance_oc_date`, `insurance_ac_date` (date, nullable).
- FK `service_reports.vehicle_id -> vehicles.id ON DELETE RESTRICT`
  zakładamy jako `NOT VALID` (nowe wiersze egzekwowane od razu, 2 istniejące
  osierocone wpisy nie blokują migracji i nie są kasowane; `VALIDATE`
  dopiero po decyzji Kuby o osieroconych wpisach).
- Statusy wpisu: `pending | approved | rejected | disputed`.
  Autorzy: `owner | workshop | workshop_unverified`.
  Istniejące wpisy: `approved`/`owner` (dane testowe, decyzja Kuby później).
- PIN warsztatu: 6 cyfr, unikalny w systemie. Mechanik podaje tylko PIN
  (bez kodu warsztatu). W bazie: `pin_lookup` = HMAC-SHA256(sekret
  `PIN_PEPPER`, PIN) z indeksem unikalnym do wyszukania oraz `pin_hash`
  = HMAC-SHA256(`PIN_PEPPER`, sól + PIN) z solą per warsztat do weryfikacji.
  Sekret tylko w zmiennych środowiskowych funkcji, nigdy w repo.
- Kod przekazania pojazdu: 10 znaków alfanumerycznych, w bazie tylko hash
  HMAC jak PIN, ważność 7 dni, jednorazowy.

## API (Edge Functions, JSON, błędy `{error: "komunikat po polsku"}`)
Wszystkie POST, CORS `*`, nagłówki `apikey` + opcjonalnie `Authorization`.
Funkcje publiczne działają z `verify_jwt=false`, autoryzacja w kodzie.

1. `add-workshop-entry` {token, pin, type, title, note, mileage, date}
   → 201 {ok:true, workshop_name}; wpis `approved`/`workshop`, snapshot nazwy.
   Błędny PIN: 401 generyczny komunikat; po 5 błędach blokada warsztatu 15 min
   (licznik w `workshop_pins`); nieistniejący PIN nie ujawnia niczego.
2. `submit-entry` {token, workshop_name, type, title, note, mileage, date}
   → 201 {ok:true}; wpis `pending`/`workshop_unverified`.
   Limit: maks. 10 wpisów pending na pojazd (429), walidacja pól.
3. `review-entry` (JWT właściciela) {report_id, action: approve|reject|dispute, reason?}
   → 200 {ok:true, status}. Tylko właściciel pojazdu; przejścia:
   pending→approved/rejected, approved→disputed (z powodem).
4. `create-workshop` (JWT) {name, pin} → 201 {ok:true, workshop_id}.
   PIN zajęty → 409. Konto może mieć warsztat; rotacja PIN-u tym samym
   wywołaniem z nowym PIN-em (aktualizuje istniejący warsztat konta).
5. `vehicle-transfer` (JWT) {action:create, vehicle_id} → {code, expires_at};
   {action:cancel, vehicle_id}; {action:accept, code} → {ok:true, vehicle_name}.
   Przyjęcie: zmiana `vehicles.user_id`, wpis w `vehicle_transfers`,
   kod unieważniony, token QR bez zmian (rotacja osobno przez właściciela).
6. `generate-vehicle-pdf-v2` {vehicle_id} z JWT właściciela ALBO {token}.
   Tylko wpisy approved+disputed (sporne oznaczone), błędy zapytań → 500
   z komunikatem, nigdy cicha pusta lista. Polskie znaki transliterowane
   (font standardowy PDF nie ma ą/ł/ż) — jawnie w dokumentacji.
7. Publiczny podgląd: RPC `get_public_history(p_token)` → jsonb
   {vehicle:{name,model,current_mileage}, reports:[{type,title,note,mileage,
   service_date,created_at,author_type,workshop_name,status}]} albo NULL.
   Tylko approved+disputed. Bez VIN, PT/OC/AC, danych właściciela.

`add-public-entry` (stara) zastąpiona przez 1+2 — w dokumentacji wdrożenia
oznaczona do wyłączenia. Stripe (`create_checkout`, `rapid-processor`)
poza pilotem: nie wdrażamy zmian, paywall/limit FREE wyłączone.

## Frontend
- Statyczny: `index.html` (aplikacja właściciela), `public.html` (podgląd QR
  + formularz warsztatu), wspólne `assets/app.css`, `assets/logic.js`
  (czysta logika: escapowanie, walidacja, etykiety statusów — testowana
  w Node), `assets/qrcode.js` (biblioteka QR z licencją, generowanie lokalne).
- Konfiguracja Supabase URL + anon key bez zmian z obecnego frontendu.
- Tryb demo: `?demo=1` — dane mock, baner „Tryb demo”, do zrzutów i testów
  bez logowania. Demo nie woła sieci.
- Cały HTML z danych użytkownika escapowany; render przez textContent
  albo escapeHtml z logic.js.
- Błędy po polsku, stany ładowania, mobile-first (max-width, duże cele dotyku).

## Testy
- `tests/logic.test.mjs` (node --test): escapowanie, walidacja PIN/formularzy,
  etykiety statusów/autorów, transliteracja PDF jeśli współdzielona.
- Migracja: test na lokalnym Postgresie jeśli dostępny; w przeciwnym razie
  statyczna weryfikacja + lista ryzyk. Środowisko: brak docker/psql/deno
  (sprawdzone 2026-12-28) — składnia TS sprawdzana przez esbuild/tsc z npm
  albo node --check po transpilacji; zaznaczyć ograniczenia w raporcie.
