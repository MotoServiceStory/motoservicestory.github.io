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

// Prawdziwe logo MSS (assets/icons/icon-192.png), osadzone w funkcji,
// żeby każdy pobrany PDF był sygnowany centralnie na samej górze.
const MSS_LOGO_PNG_BASE64 =
  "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" +
  "SUVORK5CYII=";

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
    const logoBytes = Uint8Array.from(
      atob(MSS_LOGO_PNG_BASE64),
      (char) => char.charCodeAt(0),
    );
    const logoImage = await pdfDoc.embedPng(logoBytes);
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

    // Nagłówek dokumentu (pierwsza strona): logo MSS centralnie
    // na samej górze, pod nim nazwa i tytuł dokumentu.
    newPage(false);
    const logoSize = 92;
    page.drawImage(logoImage, {
      x: (pageWidth - logoSize) / 2,
      y: pageHeight - 42 - logoSize,
      width: logoSize,
      height: logoSize,
    });
    y = pageHeight - 42 - logoSize - 30;
    const brand = "Moto Service Story";
    page.drawText(brand, {
      x: (pageWidth - fontBold.widthOfTextAtSize(brand, 22)) / 2,
      y,
      size: 22,
      font: fontBold,
    });
    y -= 28;
    const docTitle = "Historia serwisowa pojazdu";
    page.drawText(docTitle, {
      x: (pageWidth - fontBold.widthOfTextAtSize(docTitle, 14)) / 2,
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
