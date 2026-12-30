// add-workshop-entry — wpis warsztatu (kontrakt pkt 1).
// POST {token|code, pin?, type, title, note, mileage, date}
//   -> 201 {ok:true, workshop_name}; wpis approved/workshop, snapshot nazwy.
// Dwie drogi autoryzacji:
//  1. zalogowany właściciel warsztatu (JWT w Authorization, bez PIN-u) —
//     warsztat ustalany po owner_user_id z sesji, nigdy z ciała żądania;
//  2. mechanik bez konta po zeskanowaniu QR — token/kod pojazdu + PIN.
// Błędny PIN: 401 generyczny komunikat, bez ujawniania, czy warsztat istnieje.
// verify_jwt=false: JWT i PIN weryfikowane tutaj na kliencie service_role.

import { serve } from "https://deno.land/std@0.224.0/http/server.ts";
import {
  createServiceClient,
  errorResponse,
  findVehicleByTokenOrCode,
  normalizeVehicleCode,
  handleOptions,
  isValidPin,
  isValidToken,
  jsonResponse,
  parseJsonBody,
  pinHash,
  pinLookup,
  requirePost,
  requireUser,
  timingSafeEqual,
  validateEntryFields,
} from "../_shared/helpers.ts";

const MAX_FAILED_ATTEMPTS = 5;
const LOCK_MINUTES = 15;

// Dodatkowy limit prób w pamięci izolatu: błędny PIN nie trafia w żaden
// warsztat (wyszukiwanie idzie po PIN-ie), więc licznik w workshop_pins
// sam nie zatrzyma zgadywania. Limit per (IP, token pojazdu): 10 błędów
// w 15 minut. Izolat Edge Function jest ulotny — to warstwa pomocnicza,
// nie gwarancja; docelowo rate limit na poziomie platformy/API.
const failedByKey = new Map<string, number[]>();
const RATE_LIMIT = 10;
const RATE_WINDOW_MS = 15 * 60 * 1000;

function rateLimitKey(req: Request, token: string): string {
  const ip = (req.headers.get("x-forwarded-for") ?? "")
    .split(",")[0]
    .trim() || "unknown";
  return `${ip}|${token}`;
}

function isRateLimited(key: string): boolean {
  const now = Date.now();
  const attempts = (failedByKey.get(key) ?? []).filter(
    (t) => now - t < RATE_WINDOW_MS,
  );
  failedByKey.set(key, attempts);
  return attempts.length >= RATE_LIMIT;
}

function recordFailure(key: string): void {
  const attempts = failedByKey.get(key) ?? [];
  attempts.push(Date.now());
  failedByKey.set(key, attempts);
  // Sprzątanie, żeby mapa nie rosła bez końca w długim izolacie.
  if (failedByKey.size > 1000) {
    const now = Date.now();
    for (const [k, v] of failedByKey) {
      if (v.every((t) => now - t >= RATE_WINDOW_MS)) failedByKey.delete(k);
    }
  }
}

serve(async (req) => {
  const options = handleOptions(req);
  if (options) return options;
  const methodError = requirePost(req);
  if (methodError) return methodError;

  try {
    const body = await parseJsonBody(req);
    if (!body) return errorResponse("Nieprawidłowe dane żądania.", 400);

    const vehicleKey = isValidToken(body.token)
      ? (body.token as string).trim()
      : normalizeVehicleCode(body.code);
    if (!vehicleKey) {
      return errorResponse("Brak prawidłowego kodu pojazdu.", 400);
    }
    const token = vehicleKey;

    const entry = validateEntryFields(body);
    if (!entry.ok) return errorResponse(entry.error, 400);

    const key = rateLimitKey(req, token);
    if (isRateLimited(key)) {
      return errorResponse(
        "Zbyt wiele nieudanych prób. Spróbuj ponownie za kilkanaście minut.",
        429,
      );
    }

    const invalidPin = () => {
      recordFailure(key);
      return errorResponse("Nieprawidłowy PIN warsztatu.", 401);
    };

    const hasPin = body.pin !== undefined && body.pin !== null &&
      body.pin !== "";
    if (hasPin && !isValidPin(body.pin)) return invalidPin();
    const pin = hasPin ? body.pin as string : null;

    const supabase = createServiceClient();

    const vehicleResult = await findVehicleByTokenOrCode(supabase, body);
    if (!vehicleResult.ok) {
      return errorResponse(vehicleResult.error, vehicleResult.status);
    }
    const vehicle = vehicleResult.vehicle;

    // Zapis wpisu wspólny dla sesji właściciela i drogi PIN.
    // deno-lint-ignore no-explicit-any
    const insertEntry = async (workshop: any): Promise<Response> => {
      const { error: insertError } = await supabase
        .from("service_reports")
        .insert({
          vehicle_id: vehicle.id,
          type: entry.value.type,
          title: entry.value.title,
          note: entry.value.note,
          mileage: entry.value.mileage,
          date: entry.value.date,
          status: "approved",
          author_type: "workshop",
          workshop_id: workshop.id,
          workshop_name: workshop.name,
          created_by: workshop.owner_user_id,
        });
      if (insertError) {
        if (insertError.message?.includes("ENTRY_LIMIT")) {
          return errorResponse(
            "Limit planu darmowego właściciela pojazdu (10 wpisów) został wyczerpany. Wpis może dodać właściciel po włączeniu Premium.",
            403,
          );
        }
        console.error("add-workshop-entry insert error:", insertError.message);
        return errorResponse("Nie udało się zapisać wpisu.", 500);
      }
      return jsonResponse({ ok: true, workshop_name: workshop.name }, 201);
    };

    if (!pin) {
      // Zalogowany właściciel warsztatu: autoryzacja sesją, bez PIN-u.
      // Warsztat bierzemy wyłącznie po owner_user_id z JWT — klient nie
      // może wskazać cudzego warsztatu w ciele żądania.
      const user = await requireUser(req, supabase);
      if (!user) {
        return errorResponse(
          "Zaloguj się na konto warsztatu albo podaj PIN warsztatu.",
          401,
        );
      }
      const { data: ownWorkshop, error: ownError } = await supabase
        .from("workshops")
        .select("id, name, owner_user_id, is_active")
        .eq("owner_user_id", user.id)
        .maybeSingle();
      if (ownError) {
        console.error("add-workshop-entry own workshop error:", ownError.message);
        return errorResponse("Błąd serwera. Spróbuj ponownie.", 500);
      }
      if (!ownWorkshop || !ownWorkshop.is_active) {
        return errorResponse(
          "To konto nie ma aktywnego warsztatu. Utwórz warsztat w aplikacji albo podaj PIN warsztatu.",
          403,
        );
      }
      return await insertEntry(ownWorkshop);
    }

    // Warsztat po PIN-ie: pin_lookup do wyszukania, pin_hash do weryfikacji.
    const lookup = await pinLookup(pin);
    const { data: pinRow, error: pinError } = await supabase
      .from("workshop_pins")
      .select("workshop_id, pin_salt, pin_hash, failed_attempts, locked_until")
      .eq("pin_lookup", lookup)
      .maybeSingle();
    if (pinError) {
      console.error("add-workshop-entry pin lookup error:", pinError.message);
      return errorResponse("Błąd serwera. Spróbuj ponownie.", 500);
    }
    if (!pinRow) return invalidPin();

    const expectedHash = await pinHash(pinRow.pin_salt, pin);
    if (!timingSafeEqual(expectedHash, pinRow.pin_hash)) {
      // PIN znaleziony po lookupie, ale hash się nie zgadza (np. po zmianie
      // PIN_PEPPER albo uszkodzeniu danych): licznik i blokada warsztatu.
      const failed = (pinRow.failed_attempts ?? 0) + 1;
      const update: Record<string, unknown> = { failed_attempts: failed };
      if (failed >= MAX_FAILED_ATTEMPTS) {
        update.locked_until = new Date(
          Date.now() + LOCK_MINUTES * 60 * 1000,
        ).toISOString();
      }
      const { error: updateError } = await supabase
        .from("workshop_pins")
        .update(update)
        .eq("workshop_id", pinRow.workshop_id);
      if (updateError) {
        console.error(
          "add-workshop-entry pin counter error:",
          updateError.message,
        );
      }
      return invalidPin();
    }

    // PIN poprawny — dopiero teraz wolno ujawnić blokadę (osoba zna PIN).
    if (
      pinRow.locked_until &&
      new Date(pinRow.locked_until).getTime() > Date.now()
    ) {
      return errorResponse(
        "PIN warsztatu jest chwilowo zablokowany. Spróbuj ponownie za 15 minut.",
        429,
      );
    }

    const { data: workshop, error: workshopError } = await supabase
      .from("workshops")
      .select("id, name, owner_user_id, is_active")
      .eq("id", pinRow.workshop_id)
      .maybeSingle();
    if (workshopError) {
      console.error(
        "add-workshop-entry workshop error:",
        workshopError.message,
      );
      return errorResponse("Błąd serwera. Spróbuj ponownie.", 500);
    }
    if (!workshop || !workshop.is_active) return invalidPin();

    const response = await insertEntry(workshop);
    if (response.status !== 201) return response;

    // Udane użycie PIN-u zeruje licznik błędów i blokadę.
    if ((pinRow.failed_attempts ?? 0) > 0 || pinRow.locked_until) {
      const { error: resetError } = await supabase
        .from("workshop_pins")
        .update({ failed_attempts: 0, locked_until: null })
        .eq("workshop_id", pinRow.workshop_id);
      if (resetError) {
        console.error(
          "add-workshop-entry pin reset error:",
          resetError.message,
        );
      }
    }

    return response;
  } catch (err) {
    console.error("add-workshop-entry error:", err);
    return errorResponse("Błąd serwera. Spróbuj ponownie.", 500);
  }
});
