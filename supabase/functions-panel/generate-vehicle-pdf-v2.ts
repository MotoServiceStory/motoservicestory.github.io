// generate-vehicle-pdf-v2 — wersja jednoplikowa do wklejenia w panelu Supabase.
// GENEROWANE przez tools/build-panel-functions.mjs z supabase/functions/generate-vehicle-pdf-v2/index.ts
// + supabase/functions/_shared/helpers.ts. Nie edytować ręcznie.
// verify_jwt=false (ustawić w panelu przy deployu).

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

// ---- _shared/helpers.ts (wbudowane) ----
// Wspólne helpery Edge Functions pilota Moto Service Story.
// Kontrakt: docs/kontrakt-pilot.md. Błędy API: { error: "komunikat po polsku" }.
// Sekrety wyłącznie ze zmiennych środowiskowych — nigdy w repo.


// deno-lint-ignore no-explicit-any
type SupabaseClient = any;

const corsHeaders: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers":
    "authorization, apikey, content-type, x-client-info",
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function errorResponse(message: string, status: number): Response {
  return jsonResponse({ error: message }, status);
}

/** Obsługa OPTIONS; zwraca Response albo null, gdy żądanie idzie dalej. */
function handleOptions(req: Request): Response | null {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders });
  }
  return null;
}

/** Tylko POST (kontrakt); zwraca Response 405 albo null. */
function requirePost(req: Request): Response | null {
  if (req.method !== "POST") {
    return errorResponse("Metoda niedozwolona.", 405);
  }
  return null;
}

/** Parsuje ciało JSON; null przy błędnym JSON-ie albo ciele nie-obiekcie. */
async function parseJsonBody(
  req: Request,
): Promise<Record<string, unknown> | null> {
  try {
    const body = await req.json();
    if (body === null || typeof body !== "object" || Array.isArray(body)) {
      return null;
    }
    return body as Record<string, unknown>;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Klient service_role i weryfikacja JWT użytkownika
// ---------------------------------------------------------------------------

function createServiceClient(): SupabaseClient {
  const url = Deno.env.get("SUPABASE_URL");
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) {
    throw new Error("Brak konfiguracji Supabase w zmiennych środowiskowych");
  }
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

interface AuthUser {
  id: string;
  email?: string;
}

/**
 * Weryfikuje JWT z nagłówka Authorization przez Supabase Auth.
 * Funkcje pilota działają z verify_jwt=false (część jest publiczna),
 * więc autoryzacja zalogowanego użytkownika odbywa się tutaj, w kodzie.
 * Zwraca użytkownika albo null (brak/nieprawidłowy token).
 */
async function requireUser(
  req: Request,
  supabase: SupabaseClient,
): Promise<AuthUser | null> {
  const header = req.headers.get("Authorization") ?? "";
  const match = header.match(/^Bearer\s+(.+)$/i);
  if (!match) return null;
  const token = match[1].trim();
  if (!token) return null;
  const { data, error } = await supabase.auth.getUser(token);
  if (error || !data?.user?.id) return null;
  return { id: data.user.id, email: data.user.email ?? undefined };
}

// ---------------------------------------------------------------------------
// HMAC dla PIN-u warsztatu i kodu przekazania (WebCrypto)
// PIN_PEPPER: sekret serwerowy, min. 32 znaki, tylko w env funkcji.
// Zmiana PIN_PEPPER unieważnia wszystkie PIN-y i kody przekazania.
// ---------------------------------------------------------------------------

function getPepper(): string {
  const pepper = Deno.env.get("PIN_PEPPER");
  if (!pepper || pepper.length < 32) {
    throw new Error("Brak lub za krótki PIN_PEPPER w zmiennych środowiskowych");
  }
  return pepper;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

async function hmacHex(message: string): Promise<string> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(getPepper()),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign(
    "HMAC",
    key,
    encoder.encode(message),
  );
  return bytesToHex(new Uint8Array(signature));
}

/** Do wyszukania warsztatu po PIN-ie (indeks unikalny workshop_pins.pin_lookup). */
function pinLookup(pin: string): Promise<string> {
  return hmacHex(`pin-lookup:v1:${pin}`);
}

/** Do weryfikacji PIN-u z solą per warsztat (workshop_pins.pin_hash). */
function pinHash(salt: string, pin: string): Promise<string> {
  return hmacHex(`pin-verify:v1:${salt}:${pin}`);
}

/** Hash kodu przekazania pojazdu (vehicle_transfers.code_hash). */
function transferCodeHash(code: string): Promise<string> {
  return hmacHex(`transfer-code:v1:${normalizeTransferCode(code)}`);
}

function randomSaltHex(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return bytesToHex(bytes);
}

const TRANSFER_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";

/** Kod przekazania: 10 znaków alfanumerycznych (kontrakt). */
function randomTransferCode(): string {
  let code = "";
  while (code.length < 10) {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    for (const b of bytes) {
      // Odrzucamy wartości >= 252, żeby rozkład był równomierny (252 = 7*36).
      if (b < 252 && code.length < 10) {
        code += TRANSFER_ALPHABET[b % TRANSFER_ALPHABET.length];
      }
    }
  }
  return code;
}

function normalizeTransferCode(code: string): string {
  return code.trim().toUpperCase().replace(/[\s-]/g, "");
}

/** Porównanie w stałym czasie dla hex-ów tej samej długości. */
function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

// ---------------------------------------------------------------------------
// Walidacja pól
// ---------------------------------------------------------------------------

const SERVICE_TYPES = [
  "olej",
  "przygotowanie-sezonu",
  "naped",
  "naped-lancuch",
  "naped-zebatki",
  "naped-komplet",
  "opony",
  "opony-przod",
  "opony-tyl",
  "opony-komplet",
  "hamulce",
  "hamulce-przod-klocki",
  "hamulce-przod-tarcze",
  "hamulce-przod-klocki-tarcze",
  "hamulce-tyl-klocki",
  "hamulce-tyl-tarcze",
  "hamulce-tyl-klocki-tarcze",
  "zawieszenie",
  "zawieszenie-przod",
  "zawieszenie-tyl",
  "zawieszenie-przod-tyl",
  "silnik",
  "zawory",
  "synchro-gaznikow",
  "sprzeglo-skrzynia",
  "elektryka",
  "chlodzenie",
  "wydech",
  "rozrzad",
  "lozyska",
  "uklad-kierowniczy",
  "klimatyzacja",
  "diagnostyka",
  "przeglad",
  "owiewki",
  "mechaniczne",
  "inne",
  // Wartości historyczne sprzed v37 — stare wpisy i starsze formularze.
  "hamulce-klocki",
  "hamulce-tarcze",
  "hamulce-plyn",
  "hamulce-przewody",
  "hamulce-zaciski",
  "hamulce-inne",
  "nadwozie",
  "tarcze",
  "klocki",
  "plyn",
  "lagi",
] as const;

const LIMITS = {
  title: 120,
  note: 1000,
  workshopNameMin: 2,
  workshopNameMax: 120,
  disputedReasonMin: 3,
  disputedReasonMax: 500,
  mileageMax: 2_000_000,
} as const;

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_RE.test(value.trim());
}

function isValidPin(value: unknown): value is string {
  return typeof value === "string" && /^\d{6}$/.test(value);
}

/** PIN-y trywialne odrzucamy przy zakładaniu/rotacji (create-workshop). */
function isTrivialPin(pin: string): boolean {
  if (/^(\d)\1{5}$/.test(pin)) return true; // 000000, 111111, ...
  if (pin === "123456" || pin === "654321") return true;
  return false;
}

function isValidToken(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.trim().length >= 16 &&
    value.trim().length <= 256 &&
    !/\s/.test(value.trim())
  );
}

type ValidationResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: string };

function optionalTrimmedString(
  value: unknown,
  maxLength: number,
  fieldLabel: string,
): ValidationResult<string | null> {
  if (value === undefined || value === null) return { ok: true, value: null };
  if (typeof value !== "string") {
    return { ok: false, error: `Pole „${fieldLabel}” ma nieprawidłowy format.` };
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) return { ok: true, value: null };
  if (trimmed.length > maxLength) {
    return {
      ok: false,
      error: `Pole „${fieldLabel}” może mieć maks. ${maxLength} znaków.`,
    };
  }
  return { ok: true, value: trimmed };
}

function validateWorkshopName(
  value: unknown,
): ValidationResult<string> {
  if (typeof value !== "string") {
    return { ok: false, error: "Podaj nazwę warsztatu." };
  }
  const name = value.trim();
  if (
    name.length < LIMITS.workshopNameMin ||
    name.length > LIMITS.workshopNameMax
  ) {
    return {
      ok: false,
      error:
        `Nazwa warsztatu musi mieć od ${LIMITS.workshopNameMin} do ${LIMITS.workshopNameMax} znaków.`,
    };
  }
  return { ok: true, value: name };
}

/**
 * NIP firmy warsztatu: 10 cyfr i suma kontrolna (wagi 6,5,7,2,3,4,5,6,7,
 * reszta z dzielenia przez 11 równa ostatniej cyfrze; reszta 10 = błąd).
 * Bez płatnych baz. NIP jest niepubliczny — widzi go tylko właściciel.
 */
function validateTaxId(value: unknown): ValidationResult<string> {
  if (typeof value !== "string" || !value.trim()) {
    return { ok: false, error: "Podaj NIP firmy (10 cyfr)." };
  }
  const digits = value.replace(/[\s-]/g, "");
  if (!/^\d{10}$/.test(digits)) {
    return { ok: false, error: "NIP musi mieć 10 cyfr." };
  }
  const weights = [6, 5, 7, 2, 3, 4, 5, 6, 7];
  let sum = 0;
  for (let i = 0; i < 9; i++) sum += weights[i] * Number(digits[i]);
  const check = sum % 11;
  if (check === 10 || check !== Number(digits[9])) {
    return {
      ok: false,
      error: "Ten NIP ma błędną sumę kontrolną. Sprawdź cyfry.",
    };
  }
  return { ok: true, value: digits };
}

/** Dzisiejsza data w strefie Europe/Warsaw jako YYYY-MM-DD. */
function todayWarsaw(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Warsaw",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

function addDaysIso(isoDate: string, days: number): string {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

interface EntryFields {
  type: string;
  title: string | null;
  note: string | null;
  mileage: number | null;
  /** Data usługi (kolumna service_reports.date), YYYY-MM-DD albo null. */
  date: string | null;
}

/**
 * Walidacja pól wpisu serwisowego wspólna dla add-workshop-entry
 * i submit-entry: typ z listy, limity długości, przebieg >= 0,
 * data usługi nie z przyszłości (tolerancja 1 dzień na strefy/czas).
 */
function validateEntryFields(
  body: Record<string, unknown>,
): ValidationResult<EntryFields> {
  const type = body.type;
  if (
    typeof type !== "string" ||
    !(SERVICE_TYPES as readonly string[]).includes(type)
  ) {
    return { ok: false, error: "Wybierz prawidłowy typ usługi." };
  }

  const title = optionalTrimmedString(body.title, LIMITS.title, "tytuł");
  if (!title.ok) return title;
  if ((type === "mechaniczne" || type === "inne") && !title.value) {
    return { ok: false, error: "Podaj tytuł usługi." };
  }

  const note = optionalTrimmedString(body.note, LIMITS.note, "notatka");
  if (!note.ok) return note;

  let mileage: number | null = null;
  const rawMileage = body.mileage;
  if (rawMileage !== undefined && rawMileage !== null && rawMileage !== "") {
    const parsed = typeof rawMileage === "number"
      ? rawMileage
      : typeof rawMileage === "string" && /^\d+$/.test(rawMileage.trim())
      ? Number(rawMileage.trim())
      : NaN;
    if (
      !Number.isInteger(parsed) || parsed < 0 ||
      parsed > LIMITS.mileageMax
    ) {
      return {
        ok: false,
        error: "Przebieg musi być liczbą całkowitą nieujemną.",
      };
    }
    mileage = parsed;
  }

  let date: string | null = null;
  const rawDate = body.date;
  if (rawDate !== undefined && rawDate !== null && rawDate !== "") {
    if (typeof rawDate !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(rawDate)) {
      return { ok: false, error: "Data usługi ma nieprawidłowy format." };
    }
    const parsed = new Date(`${rawDate}T00:00:00Z`);
    if (
      Number.isNaN(parsed.getTime()) ||
      parsed.toISOString().slice(0, 10) !== rawDate
    ) {
      return { ok: false, error: "Data usługi jest nieprawidłowa." };
    }
    if (rawDate < "1950-01-01") {
      return { ok: false, error: "Data usługi jest zbyt odległa." };
    }
    if (rawDate > addDaysIso(todayWarsaw(), 1)) {
      return { ok: false, error: "Data usługi nie może być z przyszłości." };
    }
    date = rawDate;
  }

  return {
    ok: true,
    value: { type, title: title.value, note: note.value, mileage, date },
  };
}

// ---------------------------------------------------------------------------
// Pojazd po tokenie QR
// ---------------------------------------------------------------------------

interface VehicleRow {
  id: string;
  user_id: string;
  name: string;
  model: string | null;
  current_mileage: number | null;
}

type VehicleLookup =
  | { ok: true; vehicle: VehicleRow }
  | { ok: false; status: number; error: string };

/** Krótki kod pojazdu MSS-XXXXX (5 znaków, alfabet bez 0/O/1/I/L).
 *  Akceptuje zapis z prefiksem i myślnikiem albo samych 5 znaków,
 *  małe/wielkie litery. Zwraca znormalizowany kod albo null. */
function normalizeVehicleCode(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const compact = value.toUpperCase().replace(/[^A-Z0-9]/g, "");
  const body = compact.startsWith("MSS") ? compact.slice(3) : compact;
  return /^[A-HJKMNP-Z2-9]{5}$/.test(body) ? `MSS-${body}` : null;
}

async function findVehicleByCode(
  supabase: SupabaseClient,
  code: string,
): Promise<VehicleLookup> {
  const { data, error } = await supabase
    .from("vehicles")
    .select("id, user_id, name, model, current_mileage")
    .eq("short_code", code)
    .maybeSingle();
  if (error) {
    console.error("findVehicleByCode error:", error.message);
    return { ok: false, status: 500, error: "Błąd serwera. Spróbuj ponownie." };
  }
  if (!data) {
    return { ok: false, status: 404, error: "Nie znaleziono pojazdu." };
  }
  return { ok: true, vehicle: data as VehicleRow };
}

/** Pojazd po tokenie QR (body.token) albo krótkim kodzie (body.code).
 *  Tokenu QR nigdy nie zwracamy w odpowiedzi — kod nie ujawnia tokenu. */
async function findVehicleByTokenOrCode(
  supabase: SupabaseClient,
  body: Record<string, unknown>,
): Promise<VehicleLookup> {
  if (body.token !== undefined && body.token !== null && body.token !== "") {
    if (!isValidToken(body.token)) {
      return { ok: false, status: 400, error: "Brak prawidłowego kodu QR pojazdu." };
    }
    return findVehicleByToken(supabase, (body.token as string).trim());
  }
  const code = normalizeVehicleCode(body.code);
  if (!code) {
    return { ok: false, status: 400, error: "Wpisz prawidłowy kod pojazdu, np. MSS-7K2P9." };
  }
  return findVehicleByCode(supabase, code);
}

async function findVehicleByToken(
  supabase: SupabaseClient,
  token: string,
): Promise<VehicleLookup> {
  const { data, error } = await supabase
    .from("vehicles")
    .select("id, user_id, name, model, current_mileage")
    .eq("public_token", token.trim())
    .maybeSingle();
  if (error) {
    console.error("findVehicleByToken error:", error.message);
    return { ok: false, status: 500, error: "Błąd serwera. Spróbuj ponownie." };
  }
  if (!data) {
    return { ok: false, status: 404, error: "Nie znaleziono pojazdu." };
  }
  return { ok: true, vehicle: data as VehicleRow };
}

// ---------------------------------------------------------------------------
// Transliteracja polskich znaków (PDF: font standardowy nie ma ą/ł/ż)
// ---------------------------------------------------------------------------

const PL_MAP: Record<string, string> = {
  ą: "a", ć: "c", ę: "e", ł: "l", ń: "n", ó: "o", ś: "s", ź: "z", ż: "z",
  Ą: "A", Ć: "C", Ę: "E", Ł: "L", Ń: "N", Ó: "O", Ś: "S", Ź: "Z", Ż: "Z",
  "–": "-", "—": "-", "•": "-", "„": '"', "”": '"', "‚": "'",
  "‘": "'", "’": "'", "…": "...",
};

/**
 * Zamienia polskie znaki diakrytyczne na odpowiedniki ASCII, a pozostałe
 * znaki spoza ASCII na „?”. Potrzebne, bo standardowe fonty PDF
 * (Helvetica) nie zawierają ą/ł/ż i pdf-lib rzuca przy ich rysowaniu.
 */
function transliteratePolish(text: string): string {
  let out = "";
  for (const ch of text) {
    if (PL_MAP[ch] !== undefined) {
      out += PL_MAP[ch];
    } else if (ch === "\n" || ch === "\t") {
      out += " ";
    } else if (ch.charCodeAt(0) >= 32 && ch.charCodeAt(0) <= 126) {
      out += ch;
    } else {
      out += "?";
    }
  }
  return out;
}

/** Podpis autora wpisu do PDF i podglądu. */
function authorLabel(report: {
  author_type?: string | null;
  workshop_name?: string | null;
}): string {
  if (report.author_type === "owner") return "Właściciel";
  if (report.workshop_name) return report.workshop_name;
  if (report.author_type === "workshop_unverified") {
    return "Warsztat (bez konta)";
  }
  return "Warsztat";
}

// ---------------------------------------------------------------------------
// Plan Premium (sprzedaż B2C: 24,99 zł/rok, założyciele 49,99 zł na zawsze)
// Premium aktywne: plan='premium' i (brak daty końca = lifetime albo
// data końca >= dziś). Data końca jest datą (kolumna date), więc Premium
// działa do końca tego dnia włącznie.
// ---------------------------------------------------------------------------

interface ProfilePlan {
  plan: string | null;
  subscription_expires_at: string | null;
}

function isPremiumProfile(
  profile: ProfilePlan | null | undefined,
  now: Date = new Date(),
): boolean {
  if (!profile || profile.plan !== "premium") return false;
  if (!profile.subscription_expires_at) return true; // lifetime
  const today = now.toISOString().slice(0, 10);
  return String(profile.subscription_expires_at).slice(0, 10) >= today;
}

/** Czy użytkownik ma aktywne Premium (odczyt profilu przez service_role). */
async function userIsPremium(
  supabase: SupabaseClient,
  userId: string,
): Promise<boolean> {
  const { data, error } = await supabase
    .from("profiles")
    .select("plan, subscription_expires_at")
    .eq("id", userId)
    .maybeSingle();
  if (error) {
    console.error("userIsPremium error:", error.message);
    return false;
  }
  return isPremiumProfile(data as ProfilePlan | null);
}

const PREMIUM_REQUIRED_MESSAGE =
  "Ta funkcja jest dostępna w Premium (24,99 zł/rok). Włącz Premium w aplikacji, aby kontynuować.";

// ---- generate-vehicle-pdf-v2/index.ts ----
// generate-vehicle-pdf-v2 — PDF historii pojazdu (kontrakt pkt 6).
// POST {vehicle_id} z JWT właściciela ALBO POST {token} (token QR).
// Tylko wpisy approved+disputed, sporne oznaczone wraz z powodem.
// Błędy zapytań -> 500 z komunikatem JSON po polsku, nigdy cicha pusta
// lista. Polskie znaki transliterowane do ASCII (font standardowy PDF
// Helvetica nie ma ą/ł/ż) — jawnie też w treści PDF i w README.
// verify_jwt=false, bo wariant z tokenem QR jest publiczny; JWT
// właściciela weryfikowany w kodzie (requireUser).

import { serve } from "https://deno.land/std@0.224.0/http/server.ts";
import {
  PDFDocument,
  rgb,
  StandardFonts,
} from "https://esm.sh/pdf-lib@1.17.1?target=deno";

const TYPE_LABELS: Record<string, string> = {
  olej: "Olej i filtry",
  "przygotowanie-sezonu": "Przygotowanie do sezonu",
  naped: "Napęd",
  "naped-lancuch": "Napęd — łańcuch",
  "naped-zebatki": "Napęd — zębatki",
  "naped-komplet": "Napęd — komplet",
  opony: "Opony",
  "opony-przod": "Opony — przód",
  "opony-tyl": "Opony — tył",
  "opony-komplet": "Opony — komplet",
  hamulce: "Hamulce",
  "hamulce-przod-klocki": "Hamulce — przód, klocki",
  "hamulce-przod-tarcze": "Hamulce — przód, tarcze",
  "hamulce-przod-klocki-tarcze": "Hamulce — przód, klocki i tarcze",
  "hamulce-tyl-klocki": "Hamulce — tył, klocki",
  "hamulce-tyl-tarcze": "Hamulce — tył, tarcze",
  "hamulce-tyl-klocki-tarcze": "Hamulce — tył, klocki i tarcze",
  zawieszenie: "Serwis zawieszenia",
  "zawieszenie-przod": "Serwis zawieszenia — przód",
  "zawieszenie-tyl": "Serwis zawieszenia — tył",
  "zawieszenie-przod-tyl": "Serwis zawieszenia — przód i tył",
  silnik: "Silnik",
  zawory: "Zawory",
  "synchro-gaznikow": "Synchro gaźników",
  "sprzeglo-skrzynia": "Sprzęgło i skrzynia",
  elektryka: "Elektryka i akumulator",
  chlodzenie: "Układ chłodzenia",
  wydech: "Układ wydechowy",
  rozrzad: "Rozrząd",
  lozyska: "Łożyska",
  "uklad-kierowniczy": "Układ kierowniczy",
  klimatyzacja: "Klimatyzacja",
  diagnostyka: "Diagnostyka",
  przeglad: "Przegląd techniczny",
  owiewki: "Owiewki",
  mechaniczne: "Naprawy mechaniczne",
  inne: "Inne",
  "hamulce-klocki": "Hamulce — klocki",
  "hamulce-tarcze": "Hamulce — tarcze",
  "hamulce-plyn": "Hamulce — płyn hamulcowy",
  "hamulce-przewody": "Hamulce — przewody",
  "hamulce-zaciski": "Hamulce — zaciski",
  "hamulce-inne": "Hamulce — inne",
  nadwozie: "Nadwozie i lakier",
  tarcze: "Hamulce — tarcze",
  klocki: "Hamulce — klocki",
  plyn: "Hamulce — płyn hamulcowy",
  lagi: "Serwis zawieszenia — olej w lagach",
};

interface ReportRow {
  date: string | null;
  type: string | null;
  title: string | null;
  note: string | null;
  mileage: number | null;
  status: string;
  author_type: string | null;
  workshop_name: string | null;
  disputed_reason: string | null;
  created_at: string | null;
}

serve(async (req) => {
  const options = handleOptions(req);
  if (options) return options;
  const methodError = requirePost(req);
  if (methodError) return methodError;

  try {
    const body = await parseJsonBody(req);
    if (!body) return errorResponse("Nieprawidłowe dane żądania.", 400);

    const supabase = createServiceClient();

    // --- Autoryzacja: token QR albo JWT właściciela -----------------------
    let vehicle: VehicleRow;

    if ((body.token !== undefined && body.token !== null && body.token !== "") ||
        normalizeVehicleCode(body.code)) {
      const result = await findVehicleByTokenOrCode(supabase, body);
      if (!result.ok) return errorResponse(result.error, result.status);
      vehicle = result.vehicle;
    } else {
      if (!isUuid(body.vehicle_id)) {
        return errorResponse(
          "Podaj pojazd albo kod QR pojazdu.",
          400,
        );
      }
      const user = await requireUser(req, supabase);
      if (!user) {
        return errorResponse("Zaloguj się, aby pobrać historię pojazdu.", 401);
      }
      const { data, error } = await supabase
        .from("vehicles")
        .select("id, user_id, name, model, current_mileage")
        .eq("id", (body.vehicle_id as string).trim())
        .maybeSingle();
      if (error) {
        console.error("pdf vehicle error:", error.message);
        return errorResponse("Błąd serwera. Spróbuj ponownie.", 500);
      }
      // Cudzy pojazd wygląda tak samo jak nieistniejący.
      if (!data || data.user_id !== user.id) {
        return errorResponse("Nie znaleziono pojazdu.", 404);
      }
      vehicle = data as VehicleRow;
    }

    // PDF historii to funkcja Premium właściciela pojazdu (także przez QR:
    // kupujący pobiera PDF, gdy sprzedający ma Premium).
    if (!(await userIsPremium(supabase, vehicle.user_id))) {
      return errorResponse(PREMIUM_REQUIRED_MESSAGE, 403);
    }

    // --- Historia: tylko approved+disputed, błędy jawne -------------------
    const { data: history, error: historyError } = await supabase
      .from("service_reports")
      .select(
        "date, type, title, note, mileage, status, author_type, workshop_name, disputed_reason, created_at",
      )
      .eq("vehicle_id", vehicle.id)
      .in("status", ["approved", "disputed"])
      .order("date", { ascending: false, nullsFirst: false })
      .order("created_at", { ascending: false });
    if (historyError) {
      console.error("pdf history error:", historyError.message);
      return errorResponse(
        "Nie udało się pobrać historii pojazdu. Spróbuj ponownie.",
        500,
      );
    }
    const reports = (history ?? []) as ReportRow[];

    // --- Generowanie PDF ---------------------------------------------------
    const pdfDoc = await PDFDocument.create();
    const font = await pdfDoc.embedFont(StandardFonts.Helvetica);
    const fontBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);

    const pageWidth = 595.28; // A4
    const pageHeight = 841.89;
    const margin = 60;
    const contentWidth = pageWidth - margin * 2;
    const fontSize = 10;
    const lineHeight = 13;
    const bottomLimit = 80;

    // deno-lint-ignore no-explicit-any
    const pages: any[] = [];
    // deno-lint-ignore no-explicit-any
    let page: any;
    let y = 0;

    const t = (text: string) => transliteratePolish(text);

    function wrapText(
      text: string,
      maxWidth: number,
      // deno-lint-ignore no-explicit-any
      useFont: any = font,
      size: number = fontSize,
    ): string[] {
      const lines: string[] = [];
      for (const paragraph of t(text).split("\n")) {
        const words = paragraph.split(/\s+/).filter(Boolean);
        if (words.length === 0) continue;
        let current = "";
        for (const word of words) {
          // Bardzo długie słowo dzielimy na kawałki mieszczące się w kolumnie.
          let rest = word;
          while (useFont.widthOfTextAtSize(rest, size) > maxWidth) {
            let cut = rest.length;
            while (
              cut > 1 &&
              useFont.widthOfTextAtSize(rest.slice(0, cut), size) > maxWidth
            ) {
              cut--;
            }
            if (current) {
              lines.push(current);
              current = "";
            }
            lines.push(rest.slice(0, cut));
            rest = rest.slice(cut);
          }
          const test = current ? `${current} ${rest}` : rest;
          if (useFont.widthOfTextAtSize(test, size) > maxWidth) {
            if (current) lines.push(current);
            current = rest;
          } else {
            current = test;
          }
        }
        if (current) lines.push(current);
      }
      return lines.length > 0 ? lines : [""];
    }

    function truncate(
      text: string,
      maxWidth: number,
      // deno-lint-ignore no-explicit-any
      useFont: any = font,
      size: number = fontSize,
    ): string {
      const clean = t(text);
      if (useFont.widthOfTextAtSize(clean, size) <= maxWidth) return clean;
      let cut = clean.length;
      while (
        cut > 1 &&
        useFont.widthOfTextAtSize(`${clean.slice(0, cut)}...`, size) > maxWidth
      ) {
        cut--;
      }
      return `${clean.slice(0, cut)}...`;
    }

    function newPage(withTableHeader: boolean): void {
      page = pdfDoc.addPage([pageWidth, pageHeight]);
      pages.push(page);
      y = pageHeight - 80;
      if (withTableHeader) drawTableHeader();
    }

    function ensureSpace(height: number): void {
      if (y - height < bottomLimit) newPage(true);
    }

    const col = { date: margin, type: margin + 85, mileage: margin + 215, author: margin + 305 };

    function drawTableHeader(): void {
      page.drawRectangle({
        x: margin,
        y: y - 6,
        width: contentWidth,
        height: 22,
        color: rgb(0.95, 0.95, 0.95),
      });
      page.drawText("Data uslugi", { x: col.date + 4, y, size: fontSize, font: fontBold });
      page.drawText("Typ", { x: col.type, y, size: fontSize, font: fontBold });
      page.drawText("Przebieg", { x: col.mileage, y, size: fontSize, font: fontBold });
      page.drawText("Autor wpisu", { x: col.author, y, size: fontSize, font: fontBold });
      y -= 26;
    }

    // Nagłówek dokumentu (pierwsza strona).
    newPage(false);
    page.drawText("Moto Service Story", {
      x: margin,
      y,
      size: 22,
      font: fontBold,
    });
    y -= 28;
    page.drawText("Historia serwisowa pojazdu", {
      x: margin,
      y,
      size: 14,
      font: fontBold,
      color: rgb(0.3, 0.3, 0.3),
    });
    y -= 30;

    const vehicleTitle = vehicle.model
      ? `${vehicle.name} (${vehicle.model})`
      : vehicle.name;
    for (const line of wrapText(`Pojazd: ${vehicleTitle}`, contentWidth, font, 11)) {
      page.drawText(line, { x: margin, y, size: 11, font });
      y -= 16;
    }
    page.drawText(
      t(
        `Aktualny przebieg: ${
          vehicle.current_mileage != null
            ? `${vehicle.current_mileage} km`
            : "brak danych"
        }`,
      ),
      { x: margin, y, size: 11, font },
    );
    y -= 16;
    page.drawText(
      "Uwaga: polskie znaki diakrytyczne uproszczono (ograniczenie fontu PDF).",
      { x: margin, y, size: 8, font, color: rgb(0.45, 0.45, 0.45) },
    );
    y -= 28;

    drawTableHeader();

    if (reports.length === 0) {
      page.drawText("Brak zatwierdzonych wpisow w historii pojazdu.", {
        x: margin,
        y,
        size: fontSize,
        font,
      });
      y -= lineHeight;
    }

    for (const report of reports) {
      ensureSpace(lineHeight * 2);

      const typeLabel = report.type
        ? TYPE_LABELS[report.type] ?? report.type
        : "-";
      page.drawText(report.date ?? "brak daty", {
        x: col.date + 4,
        y,
        size: fontSize,
        font,
      });
      page.drawText(truncate(typeLabel, col.mileage - col.type - 8), {
        x: col.type,
        y,
        size: fontSize,
        font,
      });
      page.drawText(
        report.mileage != null ? `${report.mileage} km` : "-",
        { x: col.mileage, y, size: fontSize, font },
      );
      page.drawText(
        truncate(authorLabel(report), pageWidth - margin - col.author),
        { x: col.author, y, size: fontSize, font },
      );
      y -= lineHeight;

      if (report.status === "disputed") {
        const reasonText = report.disputed_reason
          ? `WPIS SPORNY - powod: ${report.disputed_reason}`
          : "WPIS SPORNY";
        for (const line of wrapText(reasonText, contentWidth, fontBold)) {
          ensureSpace(lineHeight);
          page.drawText(line, {
            x: margin,
            y,
            size: fontSize,
            font: fontBold,
            color: rgb(0.75, 0.2, 0.2),
          });
          y -= lineHeight;
        }
      }

      if (report.title) {
        for (const line of wrapText(report.title, contentWidth, fontBold)) {
          ensureSpace(lineHeight);
          page.drawText(line, { x: margin, y, size: fontSize, font: fontBold });
          y -= lineHeight;
        }
      }

      if (report.note) {
        for (const line of wrapText(report.note, contentWidth)) {
          ensureSpace(lineHeight);
          page.drawText(line, { x: margin, y, size: fontSize, font });
          y -= lineHeight;
        }
      }

      ensureSpace(14);
      page.drawLine({
        start: { x: margin, y: y - 2 },
        end: { x: pageWidth - margin, y: y - 2 },
        thickness: 0.4,
        color: rgb(0.9, 0.9, 0.9),
      });
      y -= 16;
    }

    // Stopki po wygenerowaniu wszystkich stron (znamy ich liczbę).
    const generatedDate = new Date().toISOString().slice(0, 10);
    pages.forEach((p, i) => {
      p.drawLine({
        start: { x: margin, y: 60 },
        end: { x: pageWidth - margin, y: 60 },
        thickness: 0.7,
        color: rgb(0.85, 0.85, 0.85),
      });
      p.drawText(`Strona ${i + 1} / ${pages.length}`, {
        x: pageWidth - margin - 90,
        y: 40,
        size: 9,
        font,
        color: rgb(0.5, 0.5, 0.5),
      });
      p.drawText(`Moto Service Story - ${generatedDate}`, {
        x: margin,
        y: 40,
        size: 9,
        font,
        color: rgb(0.5, 0.5, 0.5),
      });
    });

    const bytes = await pdfDoc.save();
    return new Response(bytes, {
      status: 200,
      headers: {
        ...corsHeaders,
        "Content-Type": "application/pdf",
        "Content-Disposition": "attachment; filename=historia-pojazdu.pdf",
      },
    });
  } catch (err) {
    console.error("generate-vehicle-pdf-v2 error:", err);
    return errorResponse(
      "Nie udało się wygenerować PDF. Spróbuj ponownie.",
      500,
    );
  }
});
