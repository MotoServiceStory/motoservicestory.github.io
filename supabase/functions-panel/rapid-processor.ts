// rapid-processor — wersja jednoplikowa do wklejenia w panelu Supabase.
// GENEROWANE przez tools/build-panel-functions.mjs z supabase/functions/rapid-processor/index.ts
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

// ---- rapid-processor/index.ts ----
// rapid-processor — webhook Stripe (nazwa historyczna, endpoint zostaje).
// Weryfikuje podpis (STRIPE_WEBHOOK_SECRET), nadaje/odbiera Premium
// oraz plan Warsztat 199,99 zł/rok (metadata plan='workshop_year',
// profiles.workshop_plan_expires_at — osobno od Premium):
//  - checkout.session.completed: Premium rok (subscription) albo
//    na zawsze (payment/lifetime, subscription_expires_at=NULL),
//    a przy metadata type=stickers tworzy zamówienie naklejek
//    w sticker_orders (status paid, adres wysyłki ze Stripe),
//  - invoice.paid: odnowienie subskrypcji przedłuża Premium do końca okresu,
//  - customer.subscription.created/updated/deleted: status i koniec okresu,
//  - invoice.payment_failed: Premium kończy się z końcem opłaconego okresu
//    (nie odbieramy od razu; Stripe ponawia płatność w okresie karencji).
// Idempotencja: zdarzenia checkout zapisujemy w subscriptions po
// stripe_session_id (unikalny), a datę końca ustawiamy z okresu Stripe,
// nie „+rok od teraz”, więc ponowny webhook niczego nie podwaja.
// verify_jwt=false (Stripe nie ma JWT Supabase; broni podpis webhooka).
// Sekrety wyłącznie z env.

import { serve } from "https://deno.land/std@0.224.0/http/server.ts";
import Stripe from "https://esm.sh/stripe@14.21.0?target=deno";

function dateOnly(unixSeconds: number): string {
  return new Date(unixSeconds * 1000).toISOString().slice(0, 10);
}

function addOneYear(date: Date): string {
  const d = new Date(date);
  d.setUTCFullYear(d.getUTCFullYear() + 1);
  return d.toISOString().slice(0, 10);
}

/** Ustawia Premium na profilu i spójny wiersz w subscriptions. */
async function grantPremium(
  supabase: SupabaseClient,
  opts: {
    userId: string;
    plan: string;
    expiresAt: string | null; // null = lifetime
    customerId?: string | null;
    subscriptionId?: string | null;
    sessionId?: string | null;
    status: string;
  },
): Promise<void> {
  const profileUpdate: Record<string, unknown> = {
    plan: "premium",
    subscription_expires_at: opts.expiresAt,
  };
  if (opts.customerId) profileUpdate.stripe_customer_id = opts.customerId;
  if (opts.subscriptionId) {
    profileUpdate.stripe_subscription_id = opts.subscriptionId;
  }
  const { error: profileError } = await supabase
    .from("profiles")
    .update(profileUpdate)
    .eq("id", opts.userId);
  if (profileError) throw new Error(profileError.message);

  // Wiersz subscriptions: idempotencja po stripe_session_id, a dla
  // odnowień po stripe_subscription_id.
  const row: Record<string, unknown> = {
    user_id: opts.userId,
    plan: opts.plan,
    status: opts.status,
    expires_at: opts.expiresAt,
    stripe_customer_id: opts.customerId ?? null,
    stripe_subscription_id: opts.subscriptionId ?? null,
    stripe_session_id: opts.sessionId ?? null,
  };
  const conflict = opts.sessionId
    ? "stripe_session_id"
    : "stripe_subscription_id";
  const { error: subError } = await supabase
    .from("subscriptions")
    .upsert(row, { onConflict: conflict, ignoreDuplicates: false });
  if (subError) throw new Error(subError.message);
}

/** Kończy Premium po okresie (plan wraca do free, data końca zostaje). */
async function endPremium(
  supabase: SupabaseClient,
  userId: string,
  expiresAt: string | null,
  status: string,
  subscriptionId?: string | null,
): Promise<void> {
  const { data: profile } = await supabase
    .from("profiles")
    .select("plan, subscription_expires_at")
    .eq("id", userId)
    .maybeSingle();
  // Lifetime (brak daty końca) nie kończymy zdarzeniami subskrypcji.
  if (profile?.plan === "premium" && !profile.subscription_expires_at) {
    return;
  }
  const today = new Date().toISOString().slice(0, 10);
  const stillPaid = expiresAt !== null && expiresAt >= today;
  const { error } = await supabase
    .from("profiles")
    .update({
      plan: stillPaid ? "premium" : "free",
      subscription_expires_at: expiresAt,
    })
    .eq("id", userId);
  if (error) throw new Error(error.message);

  if (subscriptionId) {
    await supabase
      .from("subscriptions")
      .update({ status, expires_at: expiresAt })
      .eq("stripe_subscription_id", subscriptionId);
  }
}


/** Ustawia plan Warsztat na profilu i wiersz w subscriptions.
 *  Osobno od Premium: nie rusza plan/subscription_expires_at. */
async function grantWorkshop(
  supabase: SupabaseClient,
  opts: {
    userId: string;
    expiresAt: string;
    customerId?: string | null;
    subscriptionId?: string | null;
    sessionId?: string | null;
    status: string;
  },
): Promise<void> {
  const profileUpdate: Record<string, unknown> = {
    workshop_plan_expires_at: opts.expiresAt,
  };
  if (opts.customerId) profileUpdate.stripe_customer_id = opts.customerId;
  if (opts.subscriptionId) {
    profileUpdate.workshop_stripe_subscription_id = opts.subscriptionId;
  }
  const { error: profileError } = await supabase
    .from("profiles")
    .update(profileUpdate)
    .eq("id", opts.userId);
  if (profileError) throw new Error(profileError.message);

  const row: Record<string, unknown> = {
    user_id: opts.userId,
    plan: "workshop_year",
    status: opts.status,
    expires_at: opts.expiresAt,
    stripe_customer_id: opts.customerId ?? null,
    stripe_subscription_id: opts.subscriptionId ?? null,
    stripe_session_id: opts.sessionId ?? null,
  };
  const conflict = opts.sessionId
    ? "stripe_session_id"
    : "stripe_subscription_id";
  const { error: subError } = await supabase
    .from("subscriptions")
    .upsert(row, { onConflict: conflict, ignoreDuplicates: false });
  if (subError) throw new Error(subError.message);
}

/** Kończy plan Warsztat po okresie (data końca zostaje na profilu,
 *  bramka has_workshop_plan() sama przestaje wpuszczać). */
async function endWorkshop(
  supabase: SupabaseClient,
  userId: string,
  expiresAt: string | null,
  status: string,
  subscriptionId?: string | null,
): Promise<void> {
  const { error } = await supabase
    .from("profiles")
    .update({ workshop_plan_expires_at: expiresAt })
    .eq("id", userId);
  if (error) throw new Error(error.message);
  if (subscriptionId) {
    await supabase
      .from("subscriptions")
      .update({ status, expires_at: expiresAt })
      .eq("stripe_subscription_id", subscriptionId);
  }
}

/** Który plan obsługuje subskrypcja: metadata, a w razie jej braku
 *  powiązanie na profilu (workshop vs premium). */
async function planForSubscription(
  supabase: SupabaseClient,
  subscription: Stripe.Subscription,
  userId: string,
): Promise<string> {
  if (subscription.metadata?.plan) return subscription.metadata.plan;
  const { data } = await supabase
    .from("profiles")
    .select("workshop_stripe_subscription_id")
    .eq("id", userId)
    .maybeSingle();
  return data?.workshop_stripe_subscription_id === subscription.id
    ? "workshop_year"
    : "premium_year";
}

async function userIdForSubscription(
  supabase: SupabaseClient,
  subscription: Stripe.Subscription,
): Promise<string | null> {
  const fromMeta = subscription.metadata?.user_id;
  if (fromMeta) return fromMeta;
  const { data } = await supabase
    .from("profiles")
    .select("id")
    .eq("stripe_subscription_id", subscription.id)
    .maybeSingle();
  if (data?.id) return data.id;
  const { data: byWorkshopSub } = await supabase
    .from("profiles")
    .select("id")
    .eq("workshop_stripe_subscription_id", subscription.id)
    .maybeSingle();
  if (byWorkshopSub?.id) return byWorkshopSub.id;
  const customerId = typeof subscription.customer === "string"
    ? subscription.customer
    : subscription.customer?.id;
  if (!customerId) return null;
  const { data: byCustomer } = await supabase
    .from("profiles")
    .select("id")
    .eq("stripe_customer_id", customerId)
    .maybeSingle();
  return byCustomer?.id ?? null;
}


/** Zamówienie naklejek po płatności (metadata type=stickers).
 *  Idempotentne po stripe_session_id: ponowny webhook nie tworzy
 *  drugiego zamówienia i nie nadpisuje statusu realizacji. */
async function createStickerOrder(
  supabase: SupabaseClient,
  session: Stripe.Checkout.Session,
): Promise<void> {
  const userId = session.metadata?.user_id ?? session.client_reference_id;
  const vehicleId = session.metadata?.vehicle_id;
  if (!userId || !vehicleId) return;
  if (session.payment_status !== "paid") return;
  const shipping = (session as unknown as {
    shipping_details?: {
      name?: string | null;
      address?: Record<string, string | null> | null;
    } | null;
  }).shipping_details;
  const address = shipping?.address ?? session.customer_details?.address;
  const paymentIntentId = typeof session.payment_intent === "string"
    ? session.payment_intent
    : session.payment_intent?.id ?? null;
  const { error } = await supabase
    .from("sticker_orders")
    .upsert({
      user_id: userId,
      vehicle_id: vehicleId,
      status: "paid",
      shipping_name: shipping?.name ?? session.customer_details?.name ?? null,
      shipping_line1: address?.line1 ?? null,
      shipping_line2: address?.line2 ?? null,
      shipping_postal_code: address?.postal_code ?? null,
      shipping_city: address?.city ?? null,
      shipping_country: address?.country ?? null,
      customer_email: session.customer_details?.email ?? null,
      amount_total: session.amount_total ?? null,
      currency: session.currency ?? null,
      stripe_session_id: session.id,
      stripe_payment_intent_id: paymentIntentId,
    }, { onConflict: "stripe_session_id", ignoreDuplicates: true });
  if (error) throw new Error(error.message);
}

serve(async (req) => {
  if (req.method !== "POST") {
    return new Response("Method not allowed", { status: 405 });
  }
  const secretKey = Deno.env.get("STRIPE_SECRET_KEY");
  const webhookSecret = Deno.env.get("STRIPE_WEBHOOK_SECRET");
  if (!secretKey || !webhookSecret) {
    console.error("rapid-processor: brak sekretów Stripe w env");
    return new Response("Not configured", { status: 503 });
  }
  const stripe = new Stripe(secretKey, { apiVersion: "2023-10-16" });

  const signature = req.headers.get("stripe-signature");
  const body = await req.text();
  let event: Stripe.Event;
  try {
    event = await stripe.webhooks.constructEventAsync(
      body,
      signature ?? "",
      webhookSecret,
    );
  } catch (err) {
    console.error("rapid-processor signature error:", err);
    return new Response("Webhook signature verification failed", {
      status: 400,
    });
  }

  try {
    const supabase = createServiceClient();

    switch (event.type) {
      case "checkout.session.completed": {
        const session = event.data.object as Stripe.Checkout.Session;
        if (session.metadata?.type === "stickers") {
          await createStickerOrder(supabase, session);
          break;
        }
        const userId = session.metadata?.user_id ??
          session.client_reference_id;
        const plan = session.metadata?.plan ?? "premium_year";
        if (!userId) break;
        if (session.payment_status !== "paid" && plan === "lifetime") {
          break; // lifetime nadajemy tylko po opłaceniu
        }
        const customerId = typeof session.customer === "string"
          ? session.customer
          : session.customer?.id ?? null;
        const subscriptionId = typeof session.subscription === "string"
          ? session.subscription
          : session.subscription?.id ?? null;

        let expiresAt: string | null = null;
        if (plan !== "lifetime") {
          expiresAt = addOneYear(new Date());
          if (subscriptionId) {
            const sub = await stripe.subscriptions.retrieve(subscriptionId);
            if (sub.current_period_end) {
              expiresAt = dateOnly(sub.current_period_end);
            }
          }
        }
        if (plan === "workshop_year") {
          await grantWorkshop(supabase, {
            userId,
            expiresAt: expiresAt ?? addOneYear(new Date()),
            customerId,
            subscriptionId,
            sessionId: session.id,
            status: "active",
          });
        } else {
          await grantPremium(supabase, {
            userId,
            plan,
            expiresAt,
            customerId,
            subscriptionId,
            sessionId: session.id,
            status: "active",
          });
        }
        break;
      }

      case "invoice.paid": {
        const invoice = event.data.object as Stripe.Invoice;
        const subscriptionId = typeof invoice.subscription === "string"
          ? invoice.subscription
          : invoice.subscription?.id;
        if (!subscriptionId) break;
        const sub = await stripe.subscriptions.retrieve(subscriptionId);
        const userId = await userIdForSubscription(supabase, sub);
        if (!userId) break;
        const customerId = typeof sub.customer === "string"
          ? sub.customer
          : sub.customer?.id ?? null;
        const paidPlan = await planForSubscription(supabase, sub, userId);
        const paidExpires = sub.current_period_end
          ? dateOnly(sub.current_period_end)
          : addOneYear(new Date());
        if (paidPlan === "workshop_year") {
          await grantWorkshop(supabase, {
            userId,
            expiresAt: paidExpires,
            customerId,
            subscriptionId,
            status: sub.status,
          });
        } else {
          await grantPremium(supabase, {
            userId,
            plan: paidPlan,
            expiresAt: paidExpires,
            customerId,
            subscriptionId,
            status: sub.status,
          });
        }
        break;
      }

      case "invoice.payment_failed": {
        const invoice = event.data.object as Stripe.Invoice;
        const subscriptionId = typeof invoice.subscription === "string"
          ? invoice.subscription
          : invoice.subscription?.id;
        if (!subscriptionId) break;
        const sub = await stripe.subscriptions.retrieve(subscriptionId);
        const userId = await userIdForSubscription(supabase, sub);
        if (!userId) break;
        // Plan trwa do końca opłaconego okresu; potem bramka zamyka.
        const failedPlan = await planForSubscription(supabase, sub, userId);
        const failedExpires = sub.current_period_end
          ? dateOnly(sub.current_period_end)
          : null;
        if (failedPlan === "workshop_year") {
          await endWorkshop(
            supabase, userId, failedExpires, "past_due", subscriptionId);
        } else {
          await endPremium(
            supabase, userId, failedExpires, "past_due", subscriptionId);
        }
        break;
      }

      case "customer.subscription.created":
      case "customer.subscription.updated":
      case "customer.subscription.deleted": {
        const sub = event.data.object as Stripe.Subscription;
        const userId = await userIdForSubscription(supabase, sub);
        if (!userId) break;
        const expiresAt = sub.current_period_end
          ? dateOnly(sub.current_period_end)
          : null;
        const subPlan = await planForSubscription(supabase, sub, userId);
        if (
          event.type === "customer.subscription.deleted" ||
          sub.status === "canceled" || sub.status === "unpaid" ||
          sub.status === "incomplete_expired"
        ) {
          if (subPlan === "workshop_year") {
            await endWorkshop(supabase, userId, expiresAt, sub.status, sub.id);
          } else {
            await endPremium(supabase, userId, expiresAt, sub.status, sub.id);
          }
        } else if (sub.status === "active" || sub.status === "trialing") {
          const customerId = typeof sub.customer === "string"
            ? sub.customer
            : sub.customer?.id ?? null;
          if (subPlan === "workshop_year") {
            await grantWorkshop(supabase, {
              userId,
              expiresAt: expiresAt ?? addOneYear(new Date()),
              customerId,
              subscriptionId: sub.id,
              status: sub.status,
            });
          } else {
            await grantPremium(supabase, {
              userId,
              plan: subPlan,
              expiresAt,
              customerId,
              subscriptionId: sub.id,
              status: sub.status,
            });
          }
        }
        break;
      }

      default:
        break; // inne zdarzenia ignorujemy
    }
  } catch (err) {
    console.error("rapid-processor error:", err);
    // 500 => Stripe ponowi webhook; operacje są idempotentne.
    return new Response("Webhook handler failed", { status: 500 });
  }

  return new Response("ok", { status: 200 });
});
