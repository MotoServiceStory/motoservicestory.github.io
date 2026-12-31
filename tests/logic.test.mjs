/*
 * Testy jednostkowe assets/logic.js (czysta logika frontendu).
 * Uruchomienie: node --test tests/logic.test.mjs
 * Bez sieci, bez DOM, bez zależności.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const L = require('../assets/logic.js');

/* Stała data odniesienia, żeby testy dat nie zależały od dnia uruchomienia. */
const NOW = new Date(2026, 11, 28, 12, 0, 0); // 28.12.2026 lokalnie

/* ------------------------------------------------------------------ */
/* Escapowanie HTML                                                    */
/* ------------------------------------------------------------------ */

test('escapeHtml: zwykły tekst bez znaków specjalnych bez zmian', () => {
  assert.equal(L.escapeHtml('Wymiana oleju'), 'Wymiana oleju');
});

test('escapeHtml: < i > escapowane', () => {
  assert.equal(L.escapeHtml('<b>olej</b>'), '&lt;b&gt;olej&lt;/b&gt;');
});

test('escapeHtml: ampersand escapowany (bez podwójnego escapowania encji wejściowej)', () => {
  assert.equal(L.escapeHtml('olej & filtr'), 'olej &amp; filtr');
  assert.equal(L.escapeHtml('&lt;'), '&amp;lt;');
});

test('escapeHtml: cudzysłów podwójny escapowany (bezpieczne w atrybucie)', () => {
  assert.equal(L.escapeHtml('" onmouseover="alert(1)'), '&quot; onmouseover=&quot;alert(1)');
});

test('escapeHtml: apostrof escapowany', () => {
  assert.equal(L.escapeHtml("O'Brien"), 'O&#39;Brien');
});

test('escapeHtml: próba XSS <script> nie przechodzi jako znacznik', () => {
  const out = L.escapeHtml('<script>alert("xss")</script>');
  assert.equal(out, '&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;');
  assert.ok(!out.includes('<script>'));
});

test('escapeHtml: próba XSS przez img onerror', () => {
  const out = L.escapeHtml('<img src=x onerror=alert(1)>');
  assert.ok(!out.includes('<img'));
  assert.ok(out.startsWith('&lt;img'));
});

test('escapeHtml: null i undefined dają pusty napis', () => {
  assert.equal(L.escapeHtml(null), '');
  assert.equal(L.escapeHtml(undefined), '');
});

test('escapeHtml: liczby zamieniane na napis', () => {
  assert.equal(L.escapeHtml(24500), '24500');
  assert.equal(L.escapeHtml(0), '0');
});

/* ------------------------------------------------------------------ */
/* Transliteracja polskich znaków (PDF)                                */
/* ------------------------------------------------------------------ */

test('transliteratePolish: małe polskie znaki', () => {
  assert.equal(L.transliteratePolish('ąćęłńóśźż'), 'acelnoszz');
});

test('transliteratePolish: wielkie polskie znaki', () => {
  assert.equal(L.transliteratePolish('ĄĆĘŁŃÓŚŹŻ'), 'ACELNOSZZ');
});

test('transliteratePolish: zdanie z polskimi znakami', () => {
  assert.equal(
    L.transliteratePolish('Wymiana łańcucha i zębatek — Żoliborz'),
    'Wymiana lancucha i zebatek — Zoliborz'
  );
});

test('transliteratePolish: tekst ASCII bez zmian, null/undefined puste', () => {
  assert.equal(L.transliteratePolish('Motul 7100 10W40'), 'Motul 7100 10W40');
  assert.equal(L.transliteratePolish(null), '');
  assert.equal(L.transliteratePolish(undefined), '');
});

/* ------------------------------------------------------------------ */
/* PIN warsztatu                                                       */
/* ------------------------------------------------------------------ */

test('isValidPin: dokładnie 6 cyfr', () => {
  assert.equal(L.isValidPin('123456'), true);
  assert.equal(L.isValidPin('000000'), true);
  assert.equal(L.isValidPin(' 123456 '), true); // trim
});

test('isValidPin: odrzuca złą długość, litery i nie-napisy', () => {
  assert.equal(L.isValidPin('12345'), false);
  assert.equal(L.isValidPin('1234567'), false);
  assert.equal(L.isValidPin('12345a'), false);
  assert.equal(L.isValidPin(''), false);
  assert.equal(L.isValidPin(123456), false);
  assert.equal(L.isValidPin(null), false);
  assert.equal(L.isValidPin(undefined), false);
});

test('validatePin: poprawny PIN zwraca ok i znormalizowaną wartość', () => {
  assert.deepEqual(L.validatePin(' 482910 '), { ok: true, error: null, value: '482910' });
});

test('validatePin: pusty i błędny PIN mają komunikat po polsku', () => {
  const empty = L.validatePin('');
  assert.equal(empty.ok, false);
  assert.match(empty.error, /PIN/);
  const bad = L.validatePin('12');
  assert.equal(bad.ok, false);
  assert.match(bad.error, /6 cyfr/);
  assert.equal(L.validatePin(null).ok, false);
});

/* ------------------------------------------------------------------ */
/* Kod przekazania pojazdu                                             */
/* ------------------------------------------------------------------ */

test('kod przekazania: 10 znaków alfanumerycznych', () => {
  assert.equal(L.isValidTransferCode('AB12CD34EF'), true);
  assert.equal(L.isValidTransferCode('ab12cd34e'), false); // 9 znaków
  assert.equal(L.isValidTransferCode('AB12CD34E!'), false);
  assert.equal(L.validateTransferCode('AB12CD34EF').ok, true);
  assert.equal(L.validateTransferCode('').ok, false);
});

/* ------------------------------------------------------------------ */
/* Walidacja wpisu serwisowego                                         */
/* ------------------------------------------------------------------ */

test('validateEntry: poprawny wpis przechodzi i normalizuje wartości', () => {
  const r = L.validateEntry(
    { type: 'olej', title: ' Wymiana oleju ', note: 'Motul', mileage: '24 500', date: '2026-12-20' },
    { now: NOW }
  );
  assert.equal(r.ok, true);
  assert.deepEqual(r.errors, {});
  assert.deepEqual(r.values, {
    type: 'olej',
    category: 'olej',
    subtype: null,
    title: 'Wymiana oleju',
    note: 'Motul',
    mileage: 24500,
    date: '2026-12-20',
  });
});

test('validateEntry: pola opcjonalne puste dają null', () => {
  const r = L.validateEntry({ type: 'opony', subtype: 'komplet', title: '', note: '', mileage: '', date: '' }, { now: NOW });
  assert.equal(r.ok, true);
  assert.equal(r.values.title, null);
  assert.equal(r.values.note, null);
  assert.equal(r.values.mileage, null);
  assert.equal(r.values.date, null);
});

test('validateEntry: brak typu i typ spoza listy odrzucane', () => {
  assert.equal(L.validateEntry({ type: '' }, { now: NOW }).errors.type, 'Wybierz rodzaj usługi.');
  assert.match(L.validateEntry({ type: 'turbo' }, { now: NOW }).errors.type, /z listy/);
  assert.equal(L.validateEntry({}, { now: NOW }).ok, false);
  assert.equal(L.validateEntry(null, { now: NOW }).ok, false);
});

test('validateEntry: tytuł wymagany dla mechaniczne i inne', () => {
  for (const type of ['mechaniczne', 'inne']) {
    const r = L.validateEntry({ type, title: '   ' }, { now: NOW });
    assert.equal(r.ok, false, type);
    assert.match(r.errors.title, /tytuł/i);
    const ok = L.validateEntry({ type, title: 'Coś konkretnego' }, { now: NOW });
    assert.equal(ok.ok, true, type);
  }
});

test('validateEntry: tytuł niewymagany dla typów z listy (np. olej)', () => {
  assert.equal(L.validateEntry({ type: 'olej', title: '' }, { now: NOW }).ok, true);
});

test('validateEntry: kategorie z podopcjami wymagają wyboru', () => {
  assert.match(L.validateEntry({ type: 'hamulce' }, { now: NOW }).errors.subtype, /klocki/);
  assert.match(L.validateEntry({ type: 'zawieszenie' }, { now: NOW }).errors.subtype, /przód/);
  assert.match(L.validateEntry({ type: 'opony' }, { now: NOW }).errors.subtype, /komplet/);
  assert.match(L.validateEntry({ type: 'naped' }, { now: NOW }).errors.subtype, /łańcuch/);
  const brakes = L.validateEntry(
    { type: 'hamulce', subtype: 'przod', subtype2: 'klocki-tarcze' }, { now: NOW });
  assert.equal(brakes.ok, true);
  assert.equal(brakes.values.type, 'hamulce-przod-klocki-tarcze');
  assert.equal(L.validateEntry(
    { type: 'hamulce', subtype: 'tyl-tarcze' }, { now: NOW }).values.type,
    'hamulce-tyl-tarcze');
  assert.equal(L.validateEntry({ type: 'hamulce', subtype: 'przod' }, { now: NOW }).ok, false);
  assert.equal(L.validateEntry({ type: 'hamulce', subtype: 'klocki' }, { now: NOW }).ok, false);
  assert.equal(L.validateEntry(
    { type: 'opony', subtype: 'przod' }, { now: NOW }).values.type, 'opony-przod');
  assert.equal(L.validateEntry(
    { type: 'naped', subtype: 'komplet' }, { now: NOW }).values.type, 'naped-komplet');
  assert.equal(L.validateEntry(
    { type: 'zawieszenie', subtype: 'przod-tyl' }, { now: NOW }).values.type,
    'zawieszenie-przod-tyl');
});

test('typy usług: nowe kategorie i zgodność ze starymi wpisami', () => {
  for (const type of ['silnik', 'elektryka', 'diagnostyka', 'przeglad',
    'zawory', 'przygotowanie-sezonu', 'synchro-gaznikow', 'lozyska',
    'uklad-kierowniczy', 'owiewki', 'naped-lancuch', 'opony-komplet',
    'hamulce-przod-klocki', 'zawieszenie-tyl']) {
    assert.equal(L.isKnownType(type), true, type);
  }
  for (const type of ['zawory', 'przygotowanie-sezonu', 'synchro-gaznikow',
    'lozyska', 'uklad-kierowniczy', 'owiewki']) {
    assert.equal(L.validateEntry({ type }, { now: NOW }).ok, true, type);
  }
  assert.equal(L.typeLabel('hamulce-przod-klocki-tarcze'),
    'Hamulce — przód — klocki i tarcze');
  assert.equal(L.typeLabel('opony-tyl'), 'Opony — tył');
  assert.equal(L.typeLabel('naped-zebatki'), 'Napęd — zębatki');
  assert.equal(L.typeLabel('owiewki'), 'Owiewki');
  // Stare wpisy v36 i wcześniejsze nadal czytelne.
  assert.equal(L.typeLabel('hamulce-plyn'), 'Hamulce — płyn hamulcowy');
  assert.equal(L.typeLabel('hamulce-klocki'), 'Hamulce — klocki');
  assert.equal(L.typeLabel('nadwozie'), 'Nadwozie i lakier');
  assert.equal(L.typeLabel('zawieszenie-przod'), 'Serwis zawieszenia — przód');
  assert.equal(L.typeLabel('klocki'), 'Hamulce — klocki');
  assert.equal(L.typeLabel('lagi'), 'Serwis zawieszenia — olej w lagach');
  assert.equal(L.isKnownType('lagi'), true);
  assert.equal(L.isKnownType('nadwozie'), true);
  assert.equal(L.SERVICE_TYPES.some((t) => t.value === 'nadwozie'), false);
});

test('validateEntry: tytuł na granicy limitu 120 ok, 121 odrzucany', () => {
  assert.equal(
    L.validateEntry({ type: 'olej', title: 'x'.repeat(120) }, { now: NOW }).ok, true);
  const r = L.validateEntry({ type: 'olej', title: 'x'.repeat(121) }, { now: NOW });
  assert.equal(r.ok, false);
  assert.match(r.errors.title, /120/);
});

test('validateEntry: notatka na granicy limitu 1000 ok, 1001 odrzucana', () => {
  assert.equal(
    L.validateEntry({ type: 'olej', note: 'x'.repeat(1000) }, { now: NOW }).ok, true);
  const r = L.validateEntry({ type: 'olej', note: 'x'.repeat(1001) }, { now: NOW });
  assert.equal(r.ok, false);
  assert.match(r.errors.note, /1000/);
});

test('validateEntry: data z przyszłości odrzucana, dziś dopuszczalna', () => {
  const future = L.validateEntry({ type: 'olej', date: '2026-12-29' }, { now: NOW });
  assert.equal(future.ok, false);
  assert.match(future.errors.date, /przyszłości/);
  assert.equal(L.validateEntry({ type: 'olej', date: '2026-12-28' }, { now: NOW }).ok, true);
  assert.equal(L.validateEntry({ type: 'olej', date: '2027-06-01' }, { now: NOW }).ok, false);
});

test('validateEntry: nieistniejąca i źle sformatowana data odrzucane', () => {
  for (const date of ['2026-02-30', '2026-13-01', '28.12.2026', '2026/12/28', 'abc']) {
    const r = L.validateEntry({ type: 'olej', date }, { now: NOW });
    assert.equal(r.ok, false, date);
    assert.ok(r.errors.date, date);
  }
});

test('validateEntry: data sprzed 1950 odrzucana', () => {
  const r = L.validateEntry({ type: 'olej', date: '1949-12-31' }, { now: NOW });
  assert.equal(r.ok, false);
  assert.match(r.errors.date, /przeszłość/);
});

test('validateEntry: ujemny przebieg odrzucany', () => {
  const r = L.validateEntry({ type: 'olej', mileage: -1 }, { now: NOW });
  assert.equal(r.ok, false);
  assert.ok(r.errors.mileage);
  assert.equal(L.validateEntry({ type: 'olej', mileage: '-100' }, { now: NOW }).ok, false);
});

test('validateEntry: przebieg zerowy i graniczny dopuszczalne, ponad limit odrzucany', () => {
  assert.equal(L.validateEntry({ type: 'olej', mileage: 0 }, { now: NOW }).ok, true);
  assert.equal(
    L.validateEntry({ type: 'olej', mileage: L.LIMITS.mileageMax }, { now: NOW }).ok, true);
  assert.equal(
    L.validateEntry({ type: 'olej', mileage: L.LIMITS.mileageMax + 1 }, { now: NOW }).ok, false);
});

test('validateEntry: przebieg niecałkowity i nie-liczba odrzucane', () => {
  assert.equal(L.validateEntry({ type: 'olej', mileage: '12.5' }, { now: NOW }).ok, false);
  assert.equal(L.validateEntry({ type: 'olej', mileage: 'dużo' }, { now: NOW }).ok, false);
});

test('validateEntry: kilka błędów naraz raportowanych per pole', () => {
  const r = L.validateEntry(
    { type: 'mechaniczne', title: '', mileage: -5, date: '2027-01-01' }, { now: NOW });
  assert.equal(r.ok, false);
  assert.ok(r.errors.title && r.errors.mileage && r.errors.date);
});

/* ------------------------------------------------------------------ */
/* Etykiety statusów, autorów i typów                                  */
/* ------------------------------------------------------------------ */

test('statusLabel: wszystkie statusy z kontraktu', () => {
  assert.equal(L.statusLabel('approved'), 'Zatwierdzony');
  assert.equal(L.statusLabel('pending'), 'Oczekuje na akceptację');
  assert.equal(L.statusLabel('disputed'), 'Sporny');
  assert.equal(L.statusLabel('rejected'), 'Odrzucony');
});

test('statusLabel: nieznany status nie wywraca UI', () => {
  assert.equal(L.statusLabel('cokolwiek'), 'Nieznany status');
  assert.equal(L.statusLabel(null), 'Nieznany status');
  assert.equal(L.statusLabel(undefined), 'Nieznany status');
});

test('authorLabel: właściciel, warsztat z nazwą i bez', () => {
  assert.equal(L.authorLabel('owner', null), 'Wpis właściciela');
  assert.equal(L.authorLabel('workshop', 'Moto Serwis Kowalski'), 'Moto Serwis Kowalski');
  assert.equal(L.authorLabel('workshop', null), 'Warsztat');
  assert.equal(L.authorLabel('workshop', '   '), 'Warsztat');
});

test('authorLabel: warsztat niezweryfikowany oznaczony w podpisie', () => {
  assert.equal(
    L.authorLabel('workshop_unverified', 'Warsztat u Marka'),
    'Warsztat u Marka (niezweryfikowany)');
  assert.equal(
    L.authorLabel('workshop_unverified', null), 'Warsztat (niezweryfikowany)');
});

test('authorLabel: nieznany autor z nazwą i bez', () => {
  assert.equal(L.authorLabel('???', 'Ktoś'), 'Ktoś');
  assert.equal(L.authorLabel(null, null), 'Nieznany autor');
});

test('typeLabel i isKnownType: lista typów usług', () => {
  assert.equal(L.typeLabel('olej'), 'Olej i filtry');
  assert.equal(L.typeLabel('naped'), 'Napęd');
  assert.equal(L.typeLabel('mechaniczne'), 'Naprawy mechaniczne');
  assert.equal(L.typeLabel('inne'), 'Inne');
  assert.equal(L.isKnownType('olej'), true);
  assert.equal(L.isKnownType('turbo'), false);
  assert.equal(L.typeLabel(''), 'Wpis serwisowy');
  assert.equal(L.typeLabel(null), 'Wpis serwisowy');
  /* Nieznany typ wraca jako własna etykieta (stare wpisy). */
  assert.equal(L.typeLabel('stary-typ'), 'stary-typ');
});

/* ------------------------------------------------------------------ */
/* Formatowanie                                                        */
/* ------------------------------------------------------------------ */

test('formatDate: ISO na DD.MM.RRRR, błędne i puste jako —', () => {
  assert.equal(L.formatDate('2026-12-28'), '28.12.2026');
  assert.equal(L.formatDate('2026-01-05'), '05.01.2026');
  assert.equal(L.formatDate('2026-12-28T10:00:00Z'), '28.12.2026');
  assert.equal(L.formatDate(null), '—');
  assert.equal(L.formatDate(''), '—');
  assert.equal(L.formatDate('nie-data'), '—');
});

test('formatDateTime: data i godzina lokalna, błędne jako —', () => {
  assert.equal(L.formatDateTime('2026-12-28T10:05:00'), '28.12.2026, 10:05');
  assert.equal(L.formatDateTime(null), '—');
  assert.equal(L.formatDateTime('nie-data'), '—');
});

test('formatMileage: separator tysięcy spacją i jednostka km', () => {
  assert.equal(L.formatMileage(0), '0 km');
  assert.equal(L.formatMileage(999), '999 km');
  assert.equal(L.formatMileage(24500), '24 500 km');
  assert.equal(L.formatMileage(118300), '118 300 km');
  assert.equal(L.formatMileage(2000000), '2 000 000 km');
});

test('formatMileage: brak wartości jako —, zaokrąglenie', () => {
  assert.equal(L.formatMileage(null), '—');
  assert.equal(L.formatMileage(undefined), '—');
  assert.equal(L.formatMileage(''), '—');
  assert.equal(L.formatMileage('abc'), '—');
  assert.equal(L.formatMileage(1234.6), '1 235 km');
});

test('isValidDateString i isFutureDate', () => {
  assert.equal(L.isValidDateString('2026-12-28'), true);
  assert.equal(L.isValidDateString('2024-02-29'), true); // rok przestępny
  assert.equal(L.isValidDateString('2026-02-29'), false);
  assert.equal(L.isValidDateString('2026-2-8'), false);
  assert.equal(L.isValidDateString(20261228), false);
  assert.equal(L.isFutureDate('2026-12-29', NOW), true);
  assert.equal(L.isFutureDate('2026-12-28', NOW), false);
  assert.equal(L.isFutureDate('zła', NOW), false);
  assert.equal(L.todayString(NOW), '2026-12-28');
});

/* ------------------------------------------------------------------ */
/* Terminy PT / OC / AC                                                */
/* ------------------------------------------------------------------ */

test('deadlineState: brak daty i błędna data to none', () => {
  for (const v of [null, undefined, '', 'nie-data']) {
    const s = L.deadlineState(v, NOW);
    assert.equal(s.state, 'none');
    assert.equal(s.daysLeft, null);
    assert.equal(s.label, 'Brak daty');
  }
});

test('deadlineState: termin miniony to overdue z ujemnymi dniami', () => {
  const s = L.deadlineState('2026-12-23', NOW); // AC z demo: 5 dni po terminie
  assert.equal(s.state, 'overdue');
  assert.equal(s.daysLeft, -5);
  assert.match(s.label, /Po terminie \(23\.12\.2026\)/);
});

test('deadlineState: termin dziś to soon, 0 dni', () => {
  const s = L.deadlineState('2026-12-28', NOW);
  assert.equal(s.state, 'soon');
  assert.equal(s.daysLeft, 0);
  assert.match(s.label, /Termin dziś/);
});

test('deadlineState: termin za 12 dni (PT z demo) to soon', () => {
  const s = L.deadlineState('2027-01-09', NOW);
  assert.equal(s.state, 'soon');
  assert.equal(s.daysLeft, 12);
  assert.match(s.label, /za 12 dni/);
});

test('deadlineState: granica soon to 30 dni, 31 dni to już ok', () => {
  assert.equal(L.deadlineState('2027-01-27', NOW).state, 'soon'); // +30
  assert.equal(L.deadlineState('2027-01-27', NOW).daysLeft, 30);
  assert.equal(L.deadlineState('2027-01-28', NOW).state, 'ok'); // +31
});

test('deadlineState: odległy termin OC/AC to ok z datą ważności', () => {
  const s = L.deadlineState('2027-07-26', NOW); // OC z demo: +210 dni
  assert.equal(s.state, 'ok');
  assert.equal(s.daysLeft, 210);
  assert.equal(s.label, 'Ważne do 26.07.2027');
});

/* ------------------------------------------------------------------ */
/* Pozostałe walidacje formularzy                                      */
/* ------------------------------------------------------------------ */

test('validateVehicle: poprawny pojazd, VIN normalizowany do wielkich liter', () => {
  const r = L.validateVehicle(
    { name: 'Mój motocykl', model: 'Yamaha MT-07', vin: 'jyarn53e', mileage: '24500' });
  assert.equal(r.ok, true);
  assert.equal(r.values.vin, 'JYARN53E');
  assert.equal(r.values.current_mileage, 24500);
});

test('validateVehicle: nazwa wymagana, limity długości, zły VIN i przebieg', () => {
  assert.ok(L.validateVehicle({ name: '' }).errors.name);
  assert.ok(L.validateVehicle({ name: 'x'.repeat(81) }).errors.name);
  assert.ok(L.validateVehicle({ name: 'Auto', model: 'x'.repeat(81) }).errors.model);
  assert.ok(L.validateVehicle({ name: 'Auto', vin: 'x'.repeat(18) }).errors.vin);
  assert.ok(L.validateVehicle({ name: 'Auto', vin: 'ABC-123' }).errors.vin);
  assert.ok(L.validateVehicle({ name: 'Auto', mileage: -1 }).errors.mileage);
});

test('validateVehicle: typ pojazdu domyślnie motocykl, samochód do wyboru', () => {
  assert.equal(L.validateVehicle({ name: 'R6' }).values.vehicle_type, 'motorcycle');
  assert.equal(
    L.validateVehicle({ name: 'Auto', vehicle_type: 'car' }).values.vehicle_type,
    'car');
  assert.ok(L.validateVehicle({ name: 'X', vehicle_type: 'rower' }).errors.vehicle_type);
  assert.equal(L.normalizeVehicleType('car'), 'car');
  assert.equal(L.normalizeVehicleType(null), 'motorcycle');
  assert.equal(L.normalizeVehicleType('cokolwiek'), 'motorcycle');
  assert.equal(L.vehicleTypeLabel('car'), 'Samochód');
  assert.equal(L.vehicleTypeLabel(undefined), 'Motocykl');
});

test('validateWorkshop: nazwa 2–120 i PIN 6 cyfr', () => {
  assert.equal(L.validateWorkshop({ name: 'Moto Serwis', pin: '482910' }).ok, true);
  assert.ok(L.validateWorkshop({ name: 'M', pin: '482910' }).errors.name);
  assert.ok(L.validateWorkshop({ name: 'x'.repeat(121), pin: '482910' }).errors.name);
  assert.ok(L.validateWorkshop({ name: 'Moto Serwis', pin: '123' }).errors.pin);
});

test('validateWorkshopName: zgłoszenie bez konta', () => {
  assert.equal(L.validateWorkshopName('Warsztat u Marka').ok, true);
  assert.equal(L.validateWorkshopName('').ok, false);
  assert.equal(L.validateWorkshopName('x'.repeat(121)).ok, false);
});

test('godziny warsztatu: lista co 30 minut i zapis jako czytelny tekst', () => {
  assert.deepEqual(L.WORKSHOP_HOUR_GROUPS.map((g) => g.label), ['pon-pt', 'sob', 'niedz']);
  assert.equal(L.workshopHourOptions()[0], '0:00');
  assert.equal(L.workshopHourOptions().includes('9:30'), true);
  assert.equal(L.workshopHourOptions().at(-1), '24:00');
  const result = L.validateWorkshopHoursSelection({
    weekdays: { from: '9:00', to: '17:00' },
    saturday: { from: '9:00', to: '13:00' },
    sunday: { from: 'closed', to: 'closed' }
  });
  assert.equal(result.ok, true);
  assert.equal(result.value, 'pon-pt 9:00-17:00, sob 9:00-13:00, niedz zamknięte');
  assert.deepEqual(L.parseWorkshopHours(result.value), {
    weekdays: { closed: false, from: '9:00', to: '17:00' },
    saturday: { closed: false, from: '9:00', to: '13:00' },
    sunday: { closed: true, from: 'closed', to: 'closed' }
  });
});

test('godziny warsztatu: dawny ręczny zapis i walidacja zakresu', () => {
  assert.deepEqual(L.parseWorkshopHours('pn–pt 8–17, sob. 9–13'), {
    weekdays: { closed: false, from: '8:00', to: '17:00' },
    saturday: { closed: false, from: '9:00', to: '13:00' },
    sunday: null
  });
  assert.equal(L.parseWorkshopHours('po umówieniu telefonicznym'), null);
  assert.equal(L.parseWorkshopHours('pon-pt 8:15-17:00'), null);
  assert.equal(L.validateWorkshopHoursSelection({
    weekdays: { from: '17:00', to: '9:00' },
    saturday: { from: 'closed', to: 'closed' },
    sunday: { from: 'closed', to: 'closed' }
  }).ok, false);
  assert.equal(L.validateWorkshopHoursSelection({
    weekdays: { from: '9:00', to: '17:00' },
    saturday: { from: '', to: '' },
    sunday: { from: 'closed', to: 'closed' }
  }).ok, false);
  assert.deepEqual(L.validateWorkshopHoursSelection({}), { ok: true, error: null, value: null });
});

test('validateDisputeReason: powód wymagany, limit 500', () => {
  assert.equal(L.validateDisputeReason('Klocki nie były wymieniane.').ok, true);
  assert.equal(L.validateDisputeReason('   ').ok, false);
  assert.equal(L.validateDisputeReason('x'.repeat(501)).ok, false);
  assert.equal(L.validateDisputeReason('x'.repeat(500)).ok, true);
});

test('isValidEmail: podstawowy format', () => {
  assert.equal(L.isValidEmail('jan@example.pl'), true);
  assert.equal(L.isValidEmail('jan@'), false);
  assert.equal(L.isValidEmail('nie-email'), false);
  assert.equal(L.isValidEmail(null), false);
});

test('LIMITS zgodne z kontraktem pilota', () => {
  assert.equal(L.LIMITS.titleMax, 120);
  assert.equal(L.LIMITS.noteMax, 1000);
  assert.equal(L.LIMITS.pinLength, 6);
  assert.equal(L.LIMITS.transferCodeLength, 10);
});

/* ------------------------------------------------------------------ */
/* Nawigator ekranów (jeden ekran = jedno zadanie)                     */
/* ------------------------------------------------------------------ */

test('createNavigator: start na ekranie początkowym, go/back po stosie', () => {
  const nav = L.createNavigator(['home', 'menu', 'history', 'pin'], 'home');
  assert.equal(nav.current(), 'home');
  assert.equal(nav.canBack(), false);
  assert.equal(nav.go('menu'), true);
  assert.equal(nav.go('history'), true);
  assert.equal(nav.current(), 'history');
  assert.equal(nav.depth(), 3);
  assert.equal(nav.back(), 'menu');
  assert.equal(nav.back(), 'home');
  assert.equal(nav.back(), 'home'); // powrót z korzenia zostaje w miejscu
  assert.equal(nav.canBack(), false);
});

test('createNavigator: nieznany ekran odrzucony, ten sam ekran bez dublowania', () => {
  const nav = L.createNavigator(['home', 'menu'], 'home');
  assert.equal(nav.go('nie-ma'), false);
  assert.equal(nav.current(), 'home');
  assert.equal(nav.go('home'), true);
  assert.equal(nav.depth(), 1);
  nav.go('menu');
  assert.equal(nav.go('menu'), true);
  assert.equal(nav.depth(), 2);
});

test('createNavigator: reset czyści stos do jednego ekranu', () => {
  const nav = L.createNavigator(['home', 'menu', 'history'], 'home');
  nav.go('menu');
  nav.go('history');
  assert.equal(nav.reset('home'), true);
  assert.equal(nav.current(), 'home');
  assert.equal(nav.depth(), 1);
  assert.equal(nav.reset('nie-ma'), false);
  assert.equal(nav.current(), 'home');
});

test('createNavigator: zły ekran startowy spada na pierwszy z listy', () => {
  const nav = L.createNavigator(['history', 'pin'], 'brak');
  assert.equal(nav.current(), 'history');
});


/* ------------------------------------------------------------------ */
/* Plan Free / Premium i ceny                                          */
/* ------------------------------------------------------------------ */

test('PRICING: Premium 24,99 zł/rok, założyciele 49,99 zł, naklejki 14,99 zł/2 szt., Free 1 pojazd, Premium bez limitu', () => {
  assert.equal(L.PRICING.premiumYearPln, 24.99);
  assert.equal(L.PRICING.lifetimePln, 49.99);
  assert.equal(L.PRICING.stickersPln, 14.99);
  assert.equal(L.PRICING.stickersCount, 2);
  assert.equal(L.PRICING.freeVehicleLimit, 1);
  assert.equal(L.PRICING.premiumVehicleLimit, Infinity);
  assert.equal(L.PRICING.freeEntryLimit, 10);
});

test('isPremium: free, premium aktywne, wygasłe i lifetime', () => {
  const now = new Date(2026, 11, 28);
  assert.equal(L.isPremium(null, now), false);
  assert.equal(L.isPremium({ plan: 'free', subscription_expires_at: null }, now), false);
  assert.equal(L.isPremium({ plan: 'premium', subscription_expires_at: '2027-12-28' }, now), true);
  assert.equal(L.isPremium({ plan: 'premium', subscription_expires_at: '2026-12-28' }, now), true);
  assert.equal(L.isPremium({ plan: 'premium', subscription_expires_at: '2026-12-27' }, now), false);
  assert.equal(L.isPremium({ plan: 'premium', subscription_expires_at: null }, now), true);
});

test('canAddVehicle: Free 1 pojazd, Premium bez limitu, istniejące ponad limit zostają', () => {
  const now = new Date(2026, 11, 28);
  const free = { plan: 'free' };
  const premium = { plan: 'premium', subscription_expires_at: null };
  assert.equal(L.canAddVehicle(free, 0, now), true);
  assert.equal(L.canAddVehicle(free, 1, now), false);
  assert.equal(L.canAddVehicle(free, 3, now), false); // nie dodaje, ale nic nie traci
  assert.equal(L.canAddVehicle(premium, 4, now), true);
  assert.equal(L.canAddVehicle(premium, 5, now), true);
  assert.equal(L.vehicleLimit(free, now), 1);
  assert.equal(L.vehicleLimit(premium, now), Infinity);
  assert.equal(L.canAddVehicle(premium, 50, now), true);
});

test('premiumFeatureAllowed: PDF, przekazanie i PT/OC/AC tylko Premium', () => {
  const now = new Date(2026, 11, 28);
  const free = { plan: 'free' };
  const premium = { plan: 'premium', subscription_expires_at: '2027-01-01' };
  assert.equal(L.premiumFeatureAllowed('pdf', free, now), false);
  assert.equal(L.premiumFeatureAllowed('transfer', free, now), false);
  assert.equal(L.premiumFeatureAllowed('pdf', premium, now), true);
  assert.equal(L.premiumFeatureAllowed('transfer', premium, now), true);
  assert.equal(L.premiumFeatureAllowed('deadlines', free, now), false);
  assert.equal(L.premiumFeatureAllowed('deadlines', premium, now), true);
  assert.equal(L.premiumFeatureAllowed('entry', free, now), true);
  assert.equal(L.premiumFeatureAllowed('qr', free, now), true);
  assert.equal(L.premiumFeatureAllowed('sticker', free, now), true);
  assert.equal(L.premiumFeatureAllowed('accept', free, now), true);
});

test('canAddEntry/countEntries: Free max 10 wpisów, Premium bez limitu', () => {
  const now = new Date(2026, 11, 28);
  const free = { plan: 'free' };
  const premium = { plan: 'premium', subscription_expires_at: null };
  const expired = { plan: 'premium', subscription_expires_at: '2026-12-27' };
  assert.equal(L.canAddEntry(free, 0, now), true);
  assert.equal(L.canAddEntry(free, 9, now), true);
  assert.equal(L.canAddEntry(free, 10, now), false);
  assert.equal(L.canAddEntry(free, 15, now), false); // ponad limit: historia zostaje, nowych brak
  assert.equal(L.canAddEntry(premium, 100, now), true);
  assert.equal(L.canAddEntry(expired, 10, now), false);
  assert.equal(L.countEntries([
    { status: 'approved' }, { status: 'disputed' }, { status: 'pending' },
    { status: 'rejected' }, { status: 'rejected' }
  ]), 3);
  assert.equal(L.countEntries([]), 0);
  assert.equal(L.entryCountLabel(free, 7, now), 'Wpisy: 7/10 (Free)');
  assert.equal(L.entryCountLabel(premium, 7, now), 'Wpisy: 7 (Premium, bez limitu)');
});

test('planLabel: opis planu dla użytkownika', () => {
  const now = new Date(2026, 11, 28);
  assert.equal(L.planLabel({ plan: 'free' }, now), 'Plan darmowy (Free)');
  assert.equal(L.planLabel({ plan: 'premium', subscription_expires_at: null }, now), 'Premium na zawsze');
  assert.equal(
    L.planLabel({ plan: 'premium', subscription_expires_at: '2027-12-28' }, now),
    'Premium do 28.12.2027');
});

test('normalizePromoCode: kod testera MSS-TESTER-XXXXXX', () => {
  assert.equal(L.normalizePromoCode('MSS-TESTER-ABC234'), 'MSS-TESTER-ABC234');
  assert.equal(L.normalizePromoCode('  mss-tester-abc234 '), 'MSS-TESTER-ABC234');
  assert.equal(L.normalizePromoCode('MSS-TESTER-ABC23'), null);
  assert.equal(L.normalizePromoCode('MSS-TESTER-ABC2345'), null);
  assert.equal(L.normalizePromoCode('MSS-TESTER-ABO234'), null); // mylące O
  assert.equal(L.normalizePromoCode('MSS-TESTER-AB1234'), null); // mylące 1
  assert.equal(L.normalizePromoCode(''), null);
  assert.equal(L.normalizePromoCode(null), null);
  assert.equal(L.normalizePromoCode(123456), null);
});

test('normalizeVehicleCode: kod pojazdu MSS-XXXXX', () => {
  assert.equal(L.normalizeVehicleCode('MSS-7K2P9'), 'MSS-7K2P9');
  assert.equal(L.normalizeVehicleCode('mss-7k2p9'), 'MSS-7K2P9');
  assert.equal(L.normalizeVehicleCode('7K2P9'), 'MSS-7K2P9');
  assert.equal(L.normalizeVehicleCode('MSS 7K2P9'), 'MSS-7K2P9');
  assert.equal(L.normalizeVehicleCode('  MSS7K2P9 '), 'MSS-7K2P9');
  assert.equal(L.normalizeVehicleCode('MSS-7K2P'), null);
  assert.equal(L.normalizeVehicleCode('MSS-7K2P99'), null);
  assert.equal(L.normalizeVehicleCode('MSS-OK2P9'), null); // mylące O
  assert.equal(L.normalizeVehicleCode('MSS-1K2P9'), null); // mylące 1
  assert.equal(L.normalizeVehicleCode('MSS-LK2P9'), null); // mylące L
  assert.equal(L.normalizeVehicleCode(''), null);
  assert.equal(L.normalizeVehicleCode(null), null);
});

test('extractVehicleCodeFromText: kod z tekstu OCR', () => {
  assert.equal(L.extractVehicleCodeFromText('MSS-7K2P9'), 'MSS-7K2P9');
  assert.equal(L.extractVehicleCodeFromText('mss-7k2p9'), 'MSS-7K2P9');
  assert.equal(L.extractVehicleCodeFromText('MSS7K2P9'), 'MSS-7K2P9');
  assert.equal(L.extractVehicleCodeFromText('MSS 7K2P9'), 'MSS-7K2P9');
  assert.equal(L.extractVehicleCodeFromText('M S S - 7 K 2 P 9'), 'MSS-7K2P9');
  assert.equal(L.extractVehicleCodeFromText('kod: MSS-7K2P9 pod siedzeniem'), 'MSS-7K2P9');
  assert.equal(L.extractVehicleCodeFromText('...@@ MSS_7K2P9 !!'), 'MSS-7K2P9');
  assert.equal(L.extractVehicleCodeFromText('MSS-7K2P'), null);
  assert.equal(L.extractVehicleCodeFromText('MSS-7K2P99'), null);
  assert.equal(L.extractVehicleCodeFromText('MSS-OK2P9'), null); // mylące O
  assert.equal(L.extractVehicleCodeFromText('MSS-1K2P9'), null); // mylące 1
  assert.equal(L.extractVehicleCodeFromText('MSS-LK2P9'), null); // mylące L
  assert.equal(L.extractVehicleCodeFromText('sam napis bez kodu'), null);
  assert.equal(L.extractVehicleCodeFromText(''), null);
  assert.equal(L.extractVehicleCodeFromText(null), null);
});

/* ------------------------------------------------------------------ */
/* Kalendarz warsztatu (etap 2)                                        */
/* ------------------------------------------------------------------ */

test('appointmentStatusLabel: cztery statusy wizyty', () => {
  assert.equal(L.appointmentStatusLabel('scheduled'), 'Umówiona');
  assert.equal(L.appointmentStatusLabel('confirmed'), 'Potwierdzona');
  assert.equal(L.appointmentStatusLabel('done'), 'Wykonana');
  assert.equal(L.appointmentStatusLabel('cancelled'), 'Odwołana');
  assert.equal(L.appointmentStatusLabel('nieznany'), 'Umówiona');
  assert.equal(L.isAppointmentStatus('done'), true);
  assert.equal(L.isAppointmentStatus('nieznany'), false);
});

test('appointmentTimeOptions: godziny z listy co 30 minut', () => {
  const options = L.appointmentTimeOptions();
  assert.equal(options[0], '6:00');
  assert.equal(options[1], '6:30');
  assert.equal(options[options.length - 1], '20:00');
  assert.equal(L.normalizeAppointmentTime('9:30'), '9:30');
  assert.equal(L.normalizeAppointmentTime('09:30:00'), '9:30');
  assert.equal(L.normalizeAppointmentTime('9:15'), null);
  assert.equal(L.normalizeAppointmentTime(''), null);
});

test('validateAppointment: poprawna wizyta w 30 sekund', () => {
  const check = L.validateAppointment({
    clientName: ' Jan Kowalski ', clientEmail: 'jan@example.pl',
    date: '2026-12-31', time: '9:30', serviceType: 'olej', note: 'Filtr HF204'
  });
  assert.equal(check.ok, true);
  assert.equal(check.values.clientName, 'Jan Kowalski');
  assert.equal(check.values.time, '9:30');
});

test('validateAppointment: braki i błędy pól', () => {
  const check = L.validateAppointment({
    clientName: '', clientEmail: 'nie-email',
    date: '2026-02-31', time: '9:15', serviceType: 'nieznana'
  });
  assert.equal(check.ok, false);
  assert.ok(check.errors.clientName);
  assert.ok(check.errors.clientEmail);
  assert.ok(check.errors.date);
  assert.ok(check.errors.time);
  assert.ok(check.errors.serviceType);
});
test('workshopTabState: wnętrze z planem Warsztat albo pełnym dostępem', () => {
  assert.equal(L.workshopTabState(null, false), 'loading');
  assert.equal(L.workshopTabState({ id: 'w1' }, false), 'loading');
  assert.equal(L.workshopTabState(null, true), 'locked');
  assert.equal(L.workshopTabState(null, true, false, false), 'locked');
  assert.equal(L.workshopTabState(null, true, false, true), 'locked');
  assert.equal(L.workshopTabState({ id: 'w1' }, true, false, false), 'pay');
  assert.equal(L.workshopTabState({ id: 'w1' }, true, false, true), 'inside');
  assert.equal(L.workshopTabState(null, true, true, false), 'inside');
  assert.equal(L.workshopTabState({ id: 'w1' }, true, true, false), 'inside');
});

test('workshopPlanActive: data końca włącznie, brak planu = false', () => {
  assert.equal(L.workshopPlanActive(null, '2026-12-31'), false);
  assert.equal(L.workshopPlanActive({}, '2026-12-31'), false);
  assert.equal(L.workshopPlanActive(
    { workshop_plan_expires_at: '2027-12-31' }, '2026-12-31'), true);
  assert.equal(L.workshopPlanActive(
    { workshop_plan_expires_at: '2026-12-31' }, '2026-12-31'), true);
  assert.equal(L.workshopPlanActive(
    { workshop_plan_expires_at: '2026-12-30' }, '2026-12-31'), false);
});

test('validateWorkshopTaxId: NIP wymagany poza administratorem aplikacji', () => {
  assert.equal(L.validateWorkshopTaxId('', false).ok, false);
  assert.equal(L.validateWorkshopTaxId('', undefined).ok, false);
  assert.deepEqual(L.validateWorkshopTaxId('', true), { ok: true, value: null });
  assert.deepEqual(L.validateWorkshopTaxId('  ', true), { ok: true, value: null });
  assert.deepEqual(L.validateWorkshopTaxId('123-456-78-83', true),
    { ok: true, value: '1234567883' });
  assert.equal(L.validateWorkshopTaxId('1234567884', true).ok, false);
  assert.deepEqual(L.validateWorkshopTaxId('1234567883', false),
    { ok: true, value: '1234567883' });
});

test('validateTaxId: format i suma kontrolna NIP', () => {
  assert.deepEqual(L.validateTaxId('1234567883'), { ok: true, value: '1234567883' });
  assert.deepEqual(L.validateTaxId('123-456-78-83'), { ok: true, value: '1234567883' });
  assert.deepEqual(L.validateTaxId(' 123 456 78 83 '), { ok: true, value: '1234567883' });
  assert.equal(L.validateTaxId('').ok, false);
  assert.equal(L.validateTaxId('123456788').ok, false);
  assert.equal(L.validateTaxId('12345678830').ok, false);
  assert.equal(L.validateTaxId('1234567884').ok, false);
  assert.equal(L.validateTaxId('abcdefghij').ok, false);
  assert.equal(L.formatTaxId('1234567883'), '123-456-78-83');
});


test('deadlineReminderLead: okna 2 mies., 1 mies. i tydzień przed terminem', () => {
  const at = (iso) => new Date(iso + 'T12:00:00');
  assert.equal(L.deadlineReminderLead('2026-12-31', at('2026-10-30')), null);
  assert.equal(L.deadlineReminderLead('2026-12-31', at('2026-10-31')), '2m');
  assert.equal(L.deadlineReminderLead('2026-12-31', at('2026-11-29')), '2m');
  assert.equal(L.deadlineReminderLead('2026-12-31', at('2026-11-30')), '1m');
  assert.equal(L.deadlineReminderLead('2026-12-31', at('2026-12-23')), '1m');
  assert.equal(L.deadlineReminderLead('2026-12-31', at('2026-12-24')), '7d');
  assert.equal(L.deadlineReminderLead('2026-12-31', at('2026-12-30')), '7d');
  assert.equal(L.deadlineReminderLead('2026-12-31', at('2026-12-31')), null);
  assert.equal(L.deadlineReminderLead('2026-12-31', at('2027-01-05')), null);
  assert.equal(L.deadlineReminderLead(null, at('2026-12-24')), null);
  // Koniec miesiąca: termin 31.03, miesiąc wcześniej to 28.02.
  assert.equal(L.deadlineReminderLead('2027-03-31', at('2027-02-27')), '2m');
  assert.equal(L.deadlineReminderLead('2027-03-31', at('2027-02-28')), '1m');
});

test('deadlineRemindersEnabled: domyślnie włączone, wyłączenie w koncie', () => {
  assert.equal(L.deadlineRemindersEnabled(null), true);
  assert.equal(L.deadlineRemindersEnabled({}), true);
  assert.equal(L.deadlineRemindersEnabled({ deadline_reminders_enabled: true }), true);
  assert.equal(L.deadlineRemindersEnabled({ deadline_reminders_enabled: false }), false);
});

/* Usługa warsztatu */
test('workshopServiceStatusLabel: statusy usługi', () => {
  assert.equal(L.workshopServiceStatusLabel('accepted'), 'Przyjęta');
  assert.equal(L.workshopServiceStatusLabel('in_progress'), 'W trakcie');
  assert.equal(L.workshopServiceStatusLabel('ready'), 'Gotowa');
  assert.equal(L.workshopServiceStatusLabel('picked_up'), 'Odebrana');
  assert.equal(L.isWorkshopServiceStatus('ready'), true);
  assert.equal(L.isWorkshopServiceStatus('x'), false);
});
test('validateWorkshopService: kod opcjonalny, przebieg i data', () => {
  const ok = L.validateWorkshopService({ vehicleCode: 'mss7k2p9', receivedDate: '2026-12-31', mileage: '24500' });
  assert.equal(ok.ok, true);
  assert.equal(ok.values.vehicleCode, 'MSS-7K2P9');
  assert.equal(L.validateWorkshopService({ vehicleCode: 'zly', receivedDate: '2026-12-31' }).ok, false);
  assert.equal(L.validateWorkshopService({ receivedDate: '31.12.2026' }).ok, false);
});
test('validateServiceTask: kategoria z listy, tytuł domyślny', () => {
  const ok = L.validateServiceTask({ category: 'olej', title: '' });
  assert.equal(ok.ok, true);
  assert.equal(ok.values.title, 'Olej i filtry');
  assert.equal(L.validateServiceTask({ category: 'x', title: 'Coś' }).ok, false);
});
test('parseInvoiceItems: pozycje z kwotą i bez, suma', () => {
  const r = L.parseInvoiceItems('Olej i filtr | 250,50\nRobocizna | 300\nKontrola');
  assert.equal(r.ok, true);
  assert.equal(r.items.length, 3);
  assert.equal(r.total, 550.5);
  assert.equal(L.parseInvoiceItems('').total, null);
  assert.equal(L.parseInvoiceItems('X | abc').ok, false);
});
test('buildServiceCloseNote: tylko zrobione, bez notatek wewnętrznych', () => {
  const note = L.buildServiceCloseNote([
    { category: 'olej', title: 'Wymiana oleju', done: true },
    { category: 'opony', title: 'Opony', done: false }
  ], true);
  assert.ok(note.includes('Wymiana oleju'));
  assert.ok(!note.includes('Opony ('));
  assert.ok(note.includes('Zdjęcia przed/po'));
});
test('validateServiceFile: typ i limit 5 MB', () => {
  assert.equal(L.validateServiceFile({ type: 'image/jpeg', size: 1000 }, 'photo').ok, true);
  assert.equal(L.validateServiceFile({ type: 'application/pdf', size: 1000 }, 'photo').ok, false);
  assert.equal(L.validateServiceFile({ type: 'application/pdf', size: 1000 }, 'invoice').ok, true);
  assert.equal(L.validateServiceFile({ type: 'image/png', size: 6 * 1024 * 1024 }, 'photo').ok, false);
});
test('stickerPrintData: naklejka mechanika po kodzie pojazdu', () => {
  const ok = L.stickerPrintData('Yamaha MT-07', 'mss7k2p9');
  assert.equal(ok.ok, true);
  assert.equal(ok.code, 'MSS-7K2P9');
  assert.equal(ok.path, 'public.html?code=MSS-7K2P9');
  assert.equal(L.stickerPrintData('Yamaha', '').ok, false);
  assert.equal(L.stickerPrintData('', 'MSS-7K2P9').name, 'Pojazd');
});

test('findWorkshopClientsByCode: stary klient po kodzie MSS/QR', () => {
  const clients = [
    { id: '1', name: 'Jan Kowalski', vehicle_code: 'MSS-7K2P9' },
    { id: '2', name: 'Anna Nowak', vehicle_code: null }
  ];
  const found = L.findWorkshopClientsByCode(clients, 'mss7k2p9');
  assert.equal(found.code, 'MSS-7K2P9');
  assert.equal(found.matches.length, 1);
  assert.equal(found.matches[0].name, 'Jan Kowalski');
  assert.equal(L.findWorkshopClientsByCode(clients, 'MSS-3M8XD').matches.length, 0);
  assert.equal(L.findWorkshopClientsByCode(clients, 'zly').code, null);
});
test('validateNewClientService: nowy klient i usługa w jednym flow', () => {
  const ok = L.validateNewClientService({
    name: ' Jan Kowalski ', phone: '600 100 200', vehicleName: 'Yamaha MT-07',
    vehicleCode: 'mss7k2p9', receivedDate: '2026-12-31', mileage: '24500'
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.values.name, 'Jan Kowalski');
  assert.equal(ok.values.vehicleCode, 'MSS-7K2P9');
  assert.equal(ok.values.mileage, 24500);
  const noCode = L.validateNewClientService({ name: 'Anna Nowak', receivedDate: '2026-12-31' });
  assert.equal(noCode.ok, true);
  assert.equal(noCode.values.vehicleCode, null);
  const bad = L.validateNewClientService({ name: '', vehicleCode: 'zly', receivedDate: '31.12.2026' });
  assert.equal(bad.ok, false);
  assert.ok(bad.errors.name);
  assert.ok(bad.errors.vehicleCode);
  assert.ok(bad.errors.receivedDate);
});
test('photoResizePlan: zdjęcie z aparatu zmniejszane do 1920 px', () => {
  const big = L.photoResizePlan(4032, 3024);
  assert.equal(big.resized, true);
  assert.equal(big.width, 1920);
  assert.equal(big.height, 1440);
  const portrait = L.photoResizePlan(3024, 4032);
  assert.equal(portrait.width, 1440);
  assert.equal(portrait.height, 1920);
  const small = L.photoResizePlan(1200, 900);
  assert.deepEqual(small, { width: 1200, height: 900, resized: false });
  assert.equal(L.photoResizePlan(0, 900), null);
  assert.equal(L.SERVICE_PHOTO_MAX_EDGE, 1920);
});

test('validateServiceNote: wiele notatek, tytuł opcjonalny', () => {
  const ok = L.validateServiceNote({ title: ' Łańcuch ', body: ' Do kontroli po 500 km. ' });
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.values, { title: 'Łańcuch', body: 'Do kontroli po 500 km.' });
  assert.equal(L.validateServiceNote({ body: 'Sama treść' }).values.title, null);
  assert.equal(L.validateServiceNote({ title: 'x', body: '' }).ok, false);
  assert.equal(L.validateServiceNote({ body: 'x'.repeat(4001) }).ok, false);
});
test('serviceTileSummary: liczniki kafli usługi', () => {
  const summary = L.serviceTileSummary(
    [{ done: true }, { done: false }], [{}, {}], [{}], [{}, {}, {}]);
  assert.equal(summary.tasks, '1/2 zrobione');
  assert.equal(summary.notes, '2 notatek');
  assert.equal(summary.photos, '1 zdjęć');
  assert.equal(summary.documents, '3 dokumentów');
  assert.equal(L.serviceTileSummary([], [], [], []).tasks, 'Brak zadań');
});

test('searchWorkshopClients: lista mechanika po nazwisku, telefonie, motocyklu i kodzie', () => {
  const clients = [
    { id: '1', name: 'Jan Łukasiewicz', phone: '600 100 200', vehicle_name: 'Yamaha MT-07', vehicle_code: 'MSS-7K2P9' },
    { id: '2', name: 'Anna Nowak', phone: '512-345-678', vehicle_name: 'Honda CB500', vehicle_code: 'MSS-3M8XD' }
  ];
  assert.equal(L.searchWorkshopClients(clients, '').length, 2);
  assert.equal(L.searchWorkshopClients(clients, 'lukasiewicz')[0].id, '1');
  assert.equal(L.searchWorkshopClients(clients, '512345')[0].id, '2');
  assert.equal(L.searchWorkshopClients(clients, 'mt-07')[0].id, '1');
  assert.equal(L.searchWorkshopClients(clients, 'mss3m8')[0].id, '2');
  assert.equal(L.searchWorkshopClients(clients, 'nie ma').length, 0);
});

test('openWorkshopServices: tylko otwarte, najnowsze najpierw', () => {
  const open = L.openWorkshopServices([
    { id: 'closed', closed_at: '2026-12-31T10:00:00Z', created_at: '2026-12-31T09:00:00Z' },
    { id: 'old', closed_at: null, created_at: '2026-12-30T09:00:00Z' },
    { id: 'new', closed_at: null, created_at: '2026-12-31T08:00:00Z' }
  ]);
  assert.deepEqual(open.map((s) => s.id), ['new', 'old']);
});
test('serviceClosePlan: bez MSS lokalnie, z MSS do historii', () => {
  assert.deepEqual(L.serviceClosePlan({ vehicleCode: '', tasks: [] }),
    { ok: true, mode: 'local', code: null, error: null });
  const history = L.serviceClosePlan({
    vehicleCode: 'mss7k2p9', tasks: [{ done: true }] });
  assert.equal(history.ok, true);
  assert.equal(history.mode, 'history');
  assert.equal(history.code, 'MSS-7K2P9');
  assert.equal(L.serviceClosePlan({ vehicleCode: 'zly', tasks: [{ done: true }] }).ok, false);
  assert.equal(L.serviceClosePlan({ vehicleCode: 'MSS-7K2P9', tasks: [] }).ok, false);
  assert.equal(L.serviceClosePlan({ closedAt: '2026-12-31', vehicleCode: '' }).ok, false);
});

test('parseInvoiceItems: kwota na końcu linii bez kreski', () => {
  const r = L.parseInvoiceItems('Olej 200\nFiltr 50\nKranik 80\nZestaw naprawczy 40\nRobocizna 300');
  assert.equal(r.ok, true);
  assert.deepEqual(r.items.map((i) => i.amount), [200, 50, 80, 40, 300]);
  assert.equal(r.total, 670);
  assert.equal(L.parseInvoiceItems('Kontrola\nMycie').total, null);
});
test('buildServiceReceiptHtml: logo na górze i suma 670 zł', () => {
  const parsed = L.parseInvoiceItems('Olej 200\nFiltr 50\nKranik 80\nZestaw naprawczy 40\nRobocizna 300');
  const html = L.buildServiceReceiptHtml({
    logoUrl: 'data:image/png;base64,LOGO', workshopName: 'Warsztat Test',
    clientName: 'Jan Kowalski', vehicleName: 'Yamaha MT-07',
    receivedDate: '2026-12-31', items: parsed.items, total: parsed.total
  });
  assert.ok(html.indexOf('class="logo"') < html.indexOf('<h1>'));
  assert.ok(html.includes('670,00 zł'));
  assert.ok(!html.includes('<strong>bez kwoty</strong>'));
  assert.ok(html.includes('Jan Kowalski'));
  assert.ok(html.includes('Moto Service Story'));
});
