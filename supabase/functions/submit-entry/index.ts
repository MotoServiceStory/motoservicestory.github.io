// submit-entry — zgłoszenie wpisu przez warsztat bez konta (kontrakt pkt 2).
// POST {token, workshop_name, type, title, note, mileage, date}
//   -> 201 {ok:true}; wpis pending/workshop_unverified do akceptacji
//      właściciela (review-entry). Limit: maks. 10 pending na pojazd (429),
//      egzekwowany też triggerem w bazie (enforce_pending_limit).
// verify_jwt=false: autoryzacją jest token QR pojazdu; zgłoszenie samo
// się nie publikuje.

import { serve } from "https://deno.land/std@0.224.0/http/server.ts";
import {
  createServiceClient,
  errorResponse,
  findVehicleByToken,
  handleOptions,
  isValidToken,
  jsonResponse,
  parseJsonBody,
  requirePost,
  validateEntryFields,
  validateWorkshopName,
} from "../_shared/helpers.ts";

const MAX_PENDING_PER_VEHICLE = 10;

serve(async (req) => {
  const options = handleOptions(req);
  if (options) return options;
  const methodError = requirePost(req);
  if (methodError) return methodError;

  try {
    const body = await parseJsonBody(req);
    if (!body) return errorResponse("Nieprawidłowe dane żądania.", 400);

    if (!isValidToken(body.token)) {
      return errorResponse("Brak prawidłowego kodu QR pojazdu.", 400);
    }
    const token = (body.token as string).trim();

    const workshopName = validateWorkshopName(body.workshop_name);
    if (!workshopName.ok) return errorResponse(workshopName.error, 400);

    const entry = validateEntryFields(body);
    if (!entry.ok) return errorResponse(entry.error, 400);

    const supabase = createServiceClient();

    const vehicleResult = await findVehicleByToken(supabase, token);
    if (!vehicleResult.ok) {
      return errorResponse(vehicleResult.error, vehicleResult.status);
    }
    const vehicle = vehicleResult.vehicle;

    const { count, error: countError } = await supabase
      .from("service_reports")
      .select("id", { count: "exact", head: true })
      .eq("vehicle_id", vehicle.id)
      .eq("status", "pending");
    if (countError) {
      console.error("submit-entry count error:", countError.message);
      return errorResponse("Błąd serwera. Spróbuj ponownie.", 500);
    }
    if ((count ?? 0) >= MAX_PENDING_PER_VEHICLE) {
      return errorResponse(
        "Pojazd ma już maksymalną liczbę zgłoszeń oczekujących na akceptację właściciela.",
        429,
      );
    }

    const { error: insertError } = await supabase
      .from("service_reports")
      .insert({
        vehicle_id: vehicle.id,
        type: entry.value.type,
        title: entry.value.title,
        note: entry.value.note,
        mileage: entry.value.mileage,
        date: entry.value.date,
        status: "pending",
        author_type: "workshop_unverified",
        workshop_id: null,
        workshop_name: workshopName.value,
        created_by: null,
      });
    if (insertError) {
      // Trigger enforce_pending_limit zamyka wyścig między COUNT a INSERT.
      if (insertError.message?.includes("ENTRY_LIMIT")) {
        return errorResponse(
          "Limit planu darmowego właściciela pojazdu (10 wpisów) został wyczerpany. Zgłoszenie może przyjąć właściciel po włączeniu Premium.",
          403,
        );
      }
      if (insertError.message?.includes("PENDING_LIMIT")) {
        return errorResponse(
          "Pojazd ma już maksymalną liczbę zgłoszeń oczekujących na akceptację właściciela.",
          429,
        );
      }
      console.error("submit-entry insert error:", insertError.message);
      return errorResponse("Nie udało się zapisać zgłoszenia.", 500);
    }

    return jsonResponse({ ok: true }, 201);
  } catch (err) {
    console.error("submit-entry error:", err);
    return errorResponse("Błąd serwera. Spróbuj ponownie.", 500);
  }
});
