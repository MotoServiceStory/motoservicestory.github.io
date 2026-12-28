# Model bezpieczeństwa i wpisów — projekt naprawy

Status: PROJEKT lokalny (2026-12-28), niewdrożony. Decyzje produktowe Kuby
z 2026-12-28; szczegóły techniczne do zatwierdzenia przed wdrożeniem.
Towarzyszy: `supabase/migrations/0001_security_redesign.sql` (szkic).

## 1. Stan obecny (eksport z panelu 2026-12-28, dokładny odczyt pg_catalog)

Korekta: pierwsza inwentaryzacja z tego dnia przeszacowała zakres publicznego
dostępu i błędnie uznała kolumnę `date` za nieistniejącą. Stan po eksporcie
backendu (`supabase/migrations/0000_baseline.sql`, kod funkcji
w `supabase/functions/`):

- RLS włączone na wszystkich 5 tabelach. `profiles`, `vehicles`,
  `service_items` i `subscriptions` mają polityki „tylko własne” dla
  zalogowanych i NIE są publicznie czytelne; `profiles` nie zawiera
  e-maila ani identyfikatorów Stripe (te są w `subscriptions`).
- KRYTYCZNE zostaje w `service_reports`: polityki `Allow public read`
  i `Allow public insert` (`USING/WITH CHECK true` dla roli public) oraz
  `Allow authenticated update` (`true`) — każdy, także anonim, czyta
  wszystkie wpisy wszystkich pojazdów i dopisuje nowe bez tokenu,
  omijając walidację i limit FREE w `add-public-entry`, a każdy zalogowany
  może edytować dowolny wpis. DELETE ma tylko właściciel pojazdu.
- Drobniejsze luki w politykach „own”: `vehicles_update_own`
  i `service_items_update_own` nie mają `WITH CHECK`, więc właściciel może
  w UPDATE przepisać `user_id`/`vehicle_id`. `profiles` nie ma polityki
  UPDATE, mimo że frontend zapisuje `terms_accepted_at` — do zweryfikowania.
- Jeden `public_token` w QR daje podgląd i dodawanie wpisów na zawsze,
  bez rotacji i odwołania. Token nie wycieka przez RLS (vehicles nie jest
  publiczne), ale link z tokenem trafia do zewnętrznego generatora QR
  (`api.qrserver.com`) i był widoczny na zrzucie ekranu — rotacja tokenów
  testowych nadal zalecana.
- Wpisy anonimowe: brak nazwy warsztatu, brak autora, `title` pusty.
  Kolumna `date` (data usługi, nullable) istnieje i jest wpisywana ręcznie;
  czas dodania to `created_at` z serwera — to zostaje.
- Pusta historia pojazdu Kuby w aplikacji i PDF: to NIE błąd kolumny.
  Frontend (`loadHistory`) i PDF (`generate-vehicle-pdf-v2`) pobierają
  wpisy po `vehicle_id` bieżącego pojazdu, sortując po `date`, bez filtra
  odrzucającego NULL-e. Z 3 wpisów 2 są osierocone (wskazują usunięty
  pojazd), a jedyny przypisany należy do innego z 3 pojazdów — pojazd
  Kuby ma po prostu 0 przypisanych wpisów. Dodatkowo PDF ignoruje błędy
  zapytań (`history ?? []`), więc ewentualny błąd też wyglądałby jak
  pusta historia.
- PDF działa bez autoryzacji po samym `vehicle_id`
  (`verify_jwt: false`, klucz service_role w funkcji) — każdy, kto pozna
  `vehicle_id`, pobierze historię; a `vehicle_id` widać w publicznie
  czytelnych `service_reports`.
- Brak FK `service_reports.vehicle_id → vehicles.id`: 2 z 3 wpisów są
  osierocone po usuniętym pojeździe. Jedyny FK w schemacie to
  `service_items.vehicle_id → vehicles.id ON DELETE CASCADE`.
- HTML we wpisach wstawiany przez `innerHTML` bez escapowania (stored XSS)
  — przy publicznym INSERT do `service_reports` to realny wektor ataku
  na właściciela otwierającego historię.
- Płatności niedomknięte: `create_checkout` nie wiąże sesji z użytkownikiem,
  webhook `rapid-processor` tylko loguje. Poza zakresem tej naprawy;
  na pilotaż paywall wyłączamy.
- Niezgodność frontend↔schemat: `index.html` czyta/zapisuje
  `vehicles.inspection_date`, `insurance_oc_date`, `insurance_ac_date`
  (PT/OC/AC), których w odczytanym schemacie nie ma — zweryfikować,
  czy kolumny istnieją, czy PT/OC/AC jest martwe.
- W kodzie funkcji nie ma sekretów wpisanych wprost (skan 2026-12-28);
  wszystkie klucze idą przez zmienne środowiskowe.
- Publiczny podgląd QR (`public.html`) jako anonim dziś NIE działa:
  szuka pojazdu w `vehicles` po `public_token`, a polityki vehicles
  dopuszczają tylko zalogowanego właściciela, więc anonim dostaje
  „Nie znaleziono pojazdu”. Funkcja podglądu po tokenie (pkt 4) naprawia
  to przy okazji zaostrzenia `service_reports`.

## 2. Model wpisów (decyzja Kuby)

Trzy poziomy zaufania, widoczne w historii i PDF:

| Autor | Jak dodaje | Status startowy | Podpis |
|---|---|---|---|
| Warsztat z kontem i PIN-em | skan QR + PIN warsztatu, bez autoryzacji właściciela | `approved` | nazwa warsztatu |
| Właściciel | na swoim koncie | `approved` | „wpis właściciela” |
| Warsztat bez konta | skan QR + formularz zgłoszenia | `pending` → właściciel akceptuje (`approved`) albo odrzuca (`rejected`) | nazwa podana w zgłoszeniu, oznaczona jako niezweryfikowana do czasu akceptacji |

Zasady:

- QR sam w sobie daje tylko podgląd. Prawo zapisu daje PIN warsztatu
  albo konto właściciela; zgłoszenie bez konta nie publikuje się samo.
- Wpisów nie kasujemy cicho. Właściciel może oznaczyć wpis jako sporny
  (`disputed`) z powodem; wpis zostaje widoczny z oznaczeniem.
  Usunięcie tylko w uzasadnionych przypadkach (np. dane osobowe),
  z zachowaniem śladu audytu — procedura do opisania w regulaminie.
- Każdy wpis ma: autora (typ + id warsztatu/właściciela), czas dodania
  z serwera (`created_at`, nieedytowalny), datę usługi deklarowaną przez
  autora (osobna kolumna, jawnie oznaczona jako deklarowana), przebieg,
  typ, tytuł/opis, notatkę.
- Limit FREE (2 wpisy) na pilotaż wyłączony; docelowo egzekwowany
  w backendzie, nigdy tylko w przeglądarce.

## 3. Warsztaty i PIN

Nowa tabela `workshops`: `id`, `name`, `owner_user_id` (konto warsztatu),
`pin_hash`, `pin_salt` (jeśli hash tego wymaga), `is_active`,
`pin_failed_attempts`, `pin_locked_until`, `created_at`, `updated_at`.

- PIN to identyfikator warsztatu do szybkiego dodawania wpisu, nie hasło
  do konta. Długość min. 6 cyfr; generowany losowo, warsztat może zmienić.
- W bazie trzymamy tylko hash PIN-u (bcrypt/argon2 po stronie funkcji;
  alternatywnie HMAC z sekretem serwerowym — decyzja przy implementacji,
  PIN ma małą entropię, więc sam szybki hash bez soli/sekretu odpada).
- Weryfikacja PIN-u wyłącznie w Edge Function (service_role), nigdy
  w przeglądarce i nigdy przez bezpośredni SELECT do tabeli warsztatów.
- Limit prób: po 5 błędnych próbach blokada PIN-u na 15 minut
  (licznik w bazie, nie w pamięci funkcji); dodatkowo rate limit per IP/token
  pojazdu w funkcji. Błędny PIN nie ujawnia, czy warsztat istnieje.
- Odwołanie: warsztat (albo admin) ustawia `is_active = false` lub rotuje
  PIN; stary PIN przestaje działać natychmiast. Wpisy historyczne zachowują
  nazwę warsztatu z chwili dodania (snapshot `workshop_name` na wpisie),
  więc odwołanie nie kasuje historii.
- Jeden warsztat może mieć jeden aktywny PIN na pilotaż; PIN-y per mechanik
  to późniejsze rozszerzenie.

## 4. Publiczny podgląd po tokenie

- Podgląd historii bez logowania zostaje (wartość przy sprzedaży),
  ale tylko przez funkcję/widok zwracający minimalne pola po dokładnym
  tokenie: nazwa/model pojazdu, aktualny przebieg, zatwierdzone wpisy
  (data usługi, typ, tytuł, przebieg, autor/podpis, status sporny).
- Publicznie NIE pokazujemy: danych właściciela (e-mail, id), VIN,
  rejestracji, dat PT/OC/AC, identyfikatorów Stripe, wpisów `pending`
  i `rejected`, notatek oznaczonych jako prywatne (jeśli wprowadzimy).
- Bezpośredni SELECT anonima do tabel wyłączony (RLS bez polityk
  publicznych); podgląd realizuje Edge Function albo funkcja SQL
  `security definer` przyjmująca token i zwracająca tylko powyższe pola.
- Token: losowy, długi (min. 128 bitów), porównywany w całości;
  brak listowania pojazdów przez API. Rotacja tokenu przez właściciela
  w każdej chwili (stary QR przestaje działać; nowa naklejka).
  Rotacja zalecana po sprzedaży i po ujawnieniu linku.
- QR generujemy lokalnie w przeglądarce (biblioteka JS w repo),
  bez wysyłania linku z tokenem do zewnętrznych serwisów.

## 5. RLS — kierunek docelowy

- `profiles`: SELECT własny wiersz już działa; dodać UPDATE własnego
  wiersza tylko dla pól regulaminowych (`terms_*`) — `plan`
  i `subscription_expires_at` zmienia tylko backend (service_role/webhook).
  RLS nie ogranicza kolumn, więc egzekwować funkcją/widokiem.
- `vehicles`: polityki właściciela już istnieją; dodać brakujące
  `WITH CHECK (user_id = auth.uid())` w UPDATE.
  Publiczny podgląd wyłącznie przez funkcję z tokenem (pkt 4).
- `service_reports`: SELECT właściciel pojazdu; INSERT właściciel
  (wpis własny) albo backend (warsztat z PIN-em / zgłoszenie);
  UPDATE tylko zmiana statusu przez właściciela (akceptacja/odrzucenie/
  sporny) i tylko w dozwolonych przejściach — egzekwowane funkcją,
  nie swobodnym UPDATE z przeglądarki. Brak anonimowego INSERT.
- `workshops`: SELECT/UPDATE tylko konto warsztatu; `pin_hash` nigdy
  nie wychodzi do przeglądarki (osobna tabela `workshop_pins` bez polityk
  dla authenticated, dostęp tylko service_role — rekomendowane).
- `service_items`: polityki właściciela już istnieją; dodać `WITH CHECK`
  w UPDATE. `subscriptions`: SELECT własnej zostaje, zapis tylko backend.
- Granty dla `anon`/`authenticated` zawężamy do minimum; o dostępie
  decyduje RLS, ale szerokie granty (TRUNCATE itd.) zdejmujemy.

## 6. Escapowanie i walidacja

- Wszystkie dane użytkownika renderowane jako tekst (`textContent`),
  nigdy `innerHTML` bez escapowania — dotyczy nazwy pojazdu, tytułu,
  notatki, nazwy warsztatu, w aplikacji, podglądzie publicznym i PDF.
- Walidacja w backendzie: długość pól, przebieg jako liczba nieujemna,
  typ usługi z listy, data usługi nie z przyszłości (z tolerancją),
  limit zgłoszeń `pending` na pojazd (antyspam).
- Komunikaty błędów po polsku, bez ujawniania szczegółów bazy.

## 7. Naprawa PDF i osierocone wpisy

- `generate-vehicle-pdf-v2`: kolumna `date` istnieje, więc naprawa to nie
  podmiana kolumny, tylko: tylko wpisy `approved` (sporne z oznaczeniem),
  autoryzacja właściciel albo ważny token podglądu (nie samo `vehicle_id`,
  nie `verify_jwt: false`), obsługa błędów zapytań zamiast cichego
  `history ?? []` oraz sortowanie po `created_at` z datą usługi jako
  deklarowaną. Istniejącą kolumnę `date` można przejąć jako datę usługi
  zamiast dodawać `service_date` — decyzja przy migracji.
- Dodać FK `service_reports.vehicle_id → vehicles.id`
  (`ON DELETE RESTRICT` rekomendowane: pojazdu z historią nie kasujemy
  po cichu; alternatywa `SET NULL` wymaga kolumny nullable i decyzji).
- Osierocone wpisy (2): najpierw eksport, potem decyzja Kuby —
  przypisać do właściwego pojazdu, zarchiwizować poza historią albo
  usunąć. Migracja ich nie kasuje automatycznie.

## 8. Przeniesienie pojazdu przy sprzedaży (na później, projekt przepływu)

1. Sprzedający w aplikacji wybiera „Przekaż pojazd”, dostaje jednorazowy
   kod/link przekazania ważny np. 7 dni (hash kodu w bazie, jak PIN).
2. Kupujący zakłada konto, wpisuje kod, widzi podsumowanie pojazdu
   i historii, potwierdza przyjęcie.
3. W jednej transakcji: `vehicles.user_id` zmienia się na kupującego,
   zapis w tabeli `vehicle_transfers` (kto, komu, kiedy), kod unieważniony,
   opcjonalna rotacja tokenu QR (naklejka może zostać, jeśli token bez zmian;
   rekomendowana rotacja i nowa naklejka).
4. Sprzedający traci dostęp do pojazdu; historia, wpisy i podpisy
   warsztatów zostają przy pojeździe. Wpisy właściciela sprzedającego
   zachowują oznaczenie „poprzedni właściciel”.
5. Zabezpieczenia: przekazanie tylko przez zalogowanego właściciela,
   potwierdzenie kupującego, limit prób kodu, powiadomienie obu stron,
   możliwość anulowania przez sprzedającego przed przyjęciem.

## 9. Kolejność wdrożenia (po zgodach)

1. Eksport backendu do lokalnej kopii ZROBIONY 2026-12-28 (funkcje,
   baseline schematu); eksport danych i publikacja do repo po odzyskaniu
   dostępu do GitHuba i zgodzie Kuby.
2. Test migracji `0001` na kopii bazy + nowy frontend pod model wpisów.
3. Wdrożenie RLS i funkcji razem z frontendem (stary frontend przestanie
   działać na nowych politykach — to celowe, wdrażamy w jednym oknie).
4. Rotacja tokenów pojazdów testowych, wyłączenie limitów na pilotaż.
5. Pilotaż z jednym warsztatem; grupy lokalne dopiero po pilotażu.

Ryzyka: PIN o małej entropii wymaga limitów prób i blokad; zaostrzenie RLS
bez jednoczesnej zmiany frontendu zepsuje aplikację; plan Free bez backupów
i z usypianiem projektu nie nadaje się na pilotaż z klientami bez decyzji
o kopiach zewnętrznych albo planie płatnym.
