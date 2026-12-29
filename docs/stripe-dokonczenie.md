# Stripe — dokończenie sprzedaży Premium (kroki właściciela)

Kod płatności jest wdrożony, a konto Stripe jest połączone (live,
MotoServiceStory). Istnieje produkt „MotoServiceStory - Premium” z ceną
roczną 24,99 zł (2499 PLN, recurring year) — nie tworzyć duplikatu;
create_checkout używa jej przez sekret STRIPE_PRICE_ID w Supabase.
Webhook endpoint istnieje (rapid-processor) ze zdarzeniami
checkout.session.completed, customer.subscription.created
i customer.subscription.deleted. Kod obsługuje dodatkowo
customer.subscription.updated, invoice.paid i invoice.payment_failed —
warto dopisać je do endpointu w Stripe Dashboard, żeby odnowienia
i nieudane płatności aktualizowały Premium.

Ceny ustalone 2026-12-28: **Premium 24,99 zł/rok**, **założyciele
49,99 zł na zawsze** (pierwszych 50 — do potwierdzenia przed publiczną
sprzedażą; w aplikacji przycisk już jest).

## 1. Konto Stripe

1. Załóż / zaloguj się na konto Stripe na dane firmy, która będzie
   sprzedawcą (do ustalenia: SMADREW czy inna forma; potrzebne dane
   do wypłat i weryfikacji tożsamości).
2. Włącz metody płatności dla Polski (karta, BLIK, Przelewy24 —
   według dostępności na koncie).

## 2. Produkty i ceny (Stripe Dashboard → Product catalog)

1. Cena roczna 24,99 zł już istnieje (produkt „MotoServiceStory -
   Premium”) i jest podpięta sekretem STRIPE_PRICE_ID. Nic nie robić.
2. Lifetime 49,99 zł: ceny jeszcze NIE ma i nie tworzyć jej bez
   potwierdzenia Kuby. Po potwierdzeniu: produkt one-time 49,99 zł,
   Price ID jako sekret STRIPE_PRICE_LIFETIME, włączyć przycisk
   w aplikacji (obecnie „wkrótce”, wyłączony).

## 3. Sekrety w Supabase (Edge Functions → Secrets)

Ustaw (wartości tylko w panelu, nigdy w repo ani czacie):

- `STRIPE_SECRET_KEY` — klucz sekretny konta (już istnieje; podmienić
  na właściwy, jeśli obecny jest testowy/inny),
- `STRIPE_PRICE_PREMIUM_YEAR` — Price ID ceny 24,99 zł/rok,
- `STRIPE_PRICE_LIFETIME` — Price ID ceny 49,99 zł,
- `STRIPE_WEBHOOK_SECRET` — z kroku 4 (już istnieje; podmienić na
  sekret nowego endpointu),
- opcjonalnie `APP_URL` — domyślnie `https://motoservicestory.github.io/`.

Stary sekret `STRIPE_PRICE_ID` jest tylko fallbackiem dla ceny rocznej;
po ustawieniu `STRIPE_PRICE_PREMIUM_YEAR` można go usunąć.

## 4. Webhook (Stripe Dashboard → Developers → Webhooks)

- Endpoint URL:
  `https://thmcpoehpycqfbgpdjyf.supabase.co/functions/v1/rapid-processor`
- Zdarzenia:
  - `checkout.session.completed`
  - `invoice.paid`
  - `invoice.payment_failed`
  - `customer.subscription.updated`
  - `customer.subscription.deleted`
- Signing secret endpointu wpisz jako `STRIPE_WEBHOOK_SECRET` w Supabase.
- Funkcja działa z `verify_jwt=false`; broni ją podpis webhooka.

## 5. Test przed sprzedażą (tryb testowy Stripe)

1. Ustaw sekrety testowe (`sk_test_...`, ceny testowe, webhook testowy
   z `stripe listen` albo endpoint testowy w Dashboard).
2. Kup Premium kartą testową `4242 4242 4242 4242` z konta testowego
   w aplikacji; sprawdź: powrót `?payment=success`, status Premium
   na ekranie Premium, `profiles.plan='premium'` i datę końca +1 rok,
   wiersz w `subscriptions` ze `stripe_session_id`.
3. Kup lifetime; sprawdź `subscription_expires_at = NULL`
   i „Premium na zawsze”.
4. Wyślij ten sam webhook ponownie (Dashboard → Resend) — data końca
   nie może się przesunąć (idempotencja).
5. Anuluj subskrypcję w Stripe; Premium ma działać do końca okresu,
   potem plan wraca do free, pojazdy i historia zostają.
6. Dopiero po teście podmień sekrety na produkcyjne (live).

## Jak działa bramkowanie

- Free: 1 pojazd, maksymalnie 10 wpisów historii na pojazd
  (approved/disputed/pending; odrzucone nie liczą się), widok QR,
  naklejka do druku, akceptacja zgłoszeń, przyjęcie pojazdu.
  Limity tylko na dodawanie; triggery w bazie, migracje
  `0002_premium_gating.sql` i `0003_free_limits.sql`.
- Premium (24,99 zł/rok): pojazdy bez limitu, wpisy bez limitu, terminy
  PT/OC/AC z ostrzeżeniami, PDF historii, przekazanie pojazdu.
- Istniejące pojazdy, wpisy i daty PT/OC/AC ponad limit zostają
  dostępne/widoczne po wygaśnięciu Premium; blokowane jest tylko
  dodawanie nowych wpisów i zapis dat. Publiczny widok QR nie
  pokazuje terminów PT/OC/AC.

## Uwagi prawne przed pierwszą sprzedażą

- Dane sprzedawcy, regulamin sprzedaży, prawo odstąpienia dla usług
  cyfrowych, faktury/paragony — ustalić przed włączeniem cen live.
- Prowizje Stripe pobierane są tylko od sprzedaży; brak opłat stałych.
