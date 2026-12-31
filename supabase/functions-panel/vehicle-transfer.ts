// vehicle-transfer — wersja jednoplikowa do wklejenia w panelu Supabase.
// GENEROWANE przez tools/build-panel-functions.mjs z supabase/functions/vehicle-transfer/index.ts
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

// ---- vehicle-transfer/index.ts ----
// vehicle-transfer — przekazanie pojazdu przy sprzedaży (kontrakt pkt 5).
// POST (JWT) {action:"create", vehicle_id} -> 201 {code, expires_at}
// POST (JWT) {action:"cancel", vehicle_id} -> 200 {ok:true}
// POST (JWT) {action:"accept", code}       -> 200 {ok:true, vehicle_name}
// Kod: 10 znaków alfanumerycznych, w bazie tylko hash HMAC, ważność 7 dni,
// jednorazowy. Przyjęcie zmienia vehicles.user_id; token QR bez zmian
// (rotacja osobno przez nowego właściciela — zalecana po sprzedaży).
// verify_jwt=false, JWT weryfikowany w kodzie (requireUser).

import { serve } from "https://deno.land/std@0.224.0/http/server.ts";

const CODE_VALID_DAYS = 7;

async function findOwnedVehicle(
  supabase: SupabaseClient,
  vehicleId: string,
  userId: string,
): Promise<
  | { ok: true; vehicle: { id: string; name: string; user_id: string } }
  | { ok: false; status: number; error: string }
> {
  const { data, error } = await supabase
    .from("vehicles")
    .select("id, name, user_id")
    .eq("id", vehicleId)
    .maybeSingle();
  if (error) {
    console.error("vehicle-transfer vehicle error:", error.message);
    return { ok: false, status: 500, error: "Błąd serwera. Spróbuj ponownie." };
  }
  // Cudzy pojazd wygląda tak samo jak nieistniejący.
  if (!data || data.user_id !== userId) {
    return { ok: false, status: 404, error: "Nie znaleziono pojazdu." };
  }
  return { ok: true, vehicle: data };
}

serve(async (req) => {
  const options = handleOptions(req);
  if (options) return options;
  const methodError = requirePost(req);
  if (methodError) return methodError;

  try {
    const body = await parseJsonBody(req);
    if (!body) return errorResponse("Nieprawidłowe dane żądania.", 400);

    const action = body.action;
    if (action !== "create" && action !== "cancel" && action !== "accept") {
      return errorResponse("Nieprawidłowa operacja przekazania pojazdu.", 400);
    }

    const supabase = createServiceClient();

    const user = await requireUser(req, supabase);
    if (!user) {
      return errorResponse("Zaloguj się, aby wykonać tę operację.", 401);
    }

    if (action === "create" || action === "cancel") {
      if (!isUuid(body.vehicle_id)) {
        return errorResponse("Brak prawidłowego identyfikatora pojazdu.", 400);
      }
      const vehicleId = (body.vehicle_id as string).trim();

      const owned = await findOwnedVehicle(supabase, vehicleId, user.id);
      if (!owned.ok) return errorResponse(owned.error, owned.status);

      // Przekazanie pojazdu z historią to funkcja Premium (sprzedający).
      // Anulowanie kodu i przyjęcie pojazdu przez kupującego są darmowe.
      if (action === "create" && !(await userIsPremium(supabase, user.id))) {
        return errorResponse(PREMIUM_REQUIRED_MESSAGE, 403);
      }

      if (action === "cancel") {
        const { error } = await supabase
          .from("vehicle_transfers")
          .update({
            status: "cancelled",
            cancelled_at: new Date().toISOString(),
          })
          .eq("vehicle_id", vehicleId)
          .eq("status", "pending");
        if (error) {
          console.error("vehicle-transfer cancel error:", error.message);
          return errorResponse("Nie udało się anulować przekazania.", 500);
        }
        return jsonResponse({ ok: true }, 200);
      }

      // create: poprzedni aktywny kod unieważniamy (jeden pending na pojazd
      // wymusza też częściowy indeks unikalny w bazie).
      const { error: cancelError } = await supabase
        .from("vehicle_transfers")
        .update({
          status: "cancelled",
          cancelled_at: new Date().toISOString(),
        })
        .eq("vehicle_id", vehicleId)
        .eq("status", "pending");
      if (cancelError) {
        console.error(
          "vehicle-transfer cancel previous error:",
          cancelError.message,
        );
        return errorResponse("Nie udało się utworzyć kodu przekazania.", 500);
      }

      const expiresAt = new Date(
        Date.now() + CODE_VALID_DAYS * 24 * 60 * 60 * 1000,
      ).toISOString();

      // Dwie próby na wypadek kolizji hasha kodu / wyścigu o pending.
      for (let attempt = 0; attempt < 2; attempt++) {
        const code = randomTransferCode();
        const codeHash = await transferCodeHash(code);
        const { error: insertError } = await supabase
          .from("vehicle_transfers")
          .insert({
            vehicle_id: vehicleId,
            from_user_id: user.id,
            code_hash: codeHash,
            status: "pending",
            expires_at: expiresAt,
          });
        if (!insertError) {
          return jsonResponse({ code, expires_at: expiresAt }, 201);
        }
        if (insertError.code !== "23505") {
          console.error(
            "vehicle-transfer insert error:",
            insertError.message,
          );
          return errorResponse("Nie udało się utworzyć kodu przekazania.", 500);
        }
      }
      return errorResponse(
        "Nie udało się utworzyć kodu przekazania. Spróbuj ponownie.",
        409,
      );
    }

    // action === "accept"
    if (typeof body.code !== "string") {
      return errorResponse("Podaj kod przekazania pojazdu.", 400);
    }
    const code = normalizeTransferCode(body.code);
    if (!/^[A-Z0-9]{10}$/.test(code)) {
      return errorResponse("Nieprawidłowy kod przekazania pojazdu.", 400);
    }

    const codeHash = await transferCodeHash(code);
    const { data: transfer, error: transferError } = await supabase
      .from("vehicle_transfers")
      .select("id, vehicle_id, from_user_id, status, expires_at")
      .eq("code_hash", codeHash)
      .maybeSingle();
    if (transferError) {
      console.error("vehicle-transfer lookup error:", transferError.message);
      return errorResponse("Błąd serwera. Spróbuj ponownie.", 500);
    }

    const invalidCode = () =>
      errorResponse("Nieprawidłowy lub wygasły kod przekazania pojazdu.", 404);

    if (!transfer || transfer.status !== "pending") return invalidCode();

    if (new Date(transfer.expires_at).getTime() <= Date.now()) {
      const { error: expireError } = await supabase
        .from("vehicle_transfers")
        .update({ status: "expired" })
        .eq("id", transfer.id)
        .eq("status", "pending");
      if (expireError) {
        console.error("vehicle-transfer expire error:", expireError.message);
      }
      return invalidCode();
    }

    if (transfer.from_user_id === user.id) {
      return errorResponse("Nie możesz przyjąć własnego pojazdu.", 400);
    }

    const { data: vehicle, error: vehicleError } = await supabase
      .from("vehicles")
      .select("id, name, user_id")
      .eq("id", transfer.vehicle_id)
      .maybeSingle();
    if (vehicleError) {
      console.error("vehicle-transfer vehicle error:", vehicleError.message);
      return errorResponse("Błąd serwera. Spróbuj ponownie.", 500);
    }
    if (!vehicle || vehicle.user_id !== transfer.from_user_id) {
      return errorResponse(
        "Pojazd nie jest już dostępny do przekazania tym kodem.",
        409,
      );
    }

    // Najpierw „rezerwujemy” kod warunkowym UPDATE (pending -> accepted),
    // żeby dwa równoległe przyjęcia nie przeszły oba. Potem zmieniamy
    // właściciela; przy niepowodzeniu wycofujemy rezerwację kodu.
    // Uwaga: to nie jest jedna transakcja SQL — docelowo funkcja RPC.
    const { data: claimed, error: claimError } = await supabase
      .from("vehicle_transfers")
      .update({
        status: "accepted",
        to_user_id: user.id,
        accepted_at: new Date().toISOString(),
      })
      .eq("id", transfer.id)
      .eq("status", "pending")
      .select("id")
      .maybeSingle();
    if (claimError) {
      console.error("vehicle-transfer claim error:", claimError.message);
      return errorResponse("Nie udało się przyjąć pojazdu.", 500);
    }
    if (!claimed) return invalidCode();

    const { data: moved, error: moveError } = await supabase
      .from("vehicles")
      .update({ user_id: user.id })
      .eq("id", transfer.vehicle_id)
      .eq("user_id", transfer.from_user_id)
      .select("id, name")
      .maybeSingle();
    if (moveError || !moved) {
      console.error("vehicle-transfer move error:", moveError?.message);
      const { error: rollbackError } = await supabase
        .from("vehicle_transfers")
        .update({ status: "pending", to_user_id: null, accepted_at: null })
        .eq("id", transfer.id)
        .eq("status", "accepted")
        .eq("to_user_id", user.id);
      if (rollbackError) {
        console.error(
          "vehicle-transfer rollback error:",
          rollbackError.message,
        );
      }
      return errorResponse(
        "Nie udało się przyjąć pojazdu. Spróbuj ponownie.",
        409,
      );
    }

    return jsonResponse({ ok: true, vehicle_name: moved.name }, 200);
  } catch (err) {
    console.error("vehicle-transfer error:", err);
    return errorResponse("Błąd serwera. Spróbuj ponownie.", 500);
  }
});
