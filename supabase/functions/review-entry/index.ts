// review-entry — przegląd wpisu przez właściciela pojazdu (kontrakt pkt 3).
// POST (JWT właściciela) {report_id, action: approve|reject|dispute, reason?}
//   -> 200 {ok:true, status}.
// Przejścia: pending -> approved/rejected, approved -> disputed (z powodem).
// Inne przejścia: 409. Cudzy lub nieistniejący wpis: 404 (bez ujawniania).
// verify_jwt=false, JWT weryfikowany w kodzie (requireUser), bo pozostałe
// funkcje pilota są publiczne i trzymamy jeden model autoryzacji w kodzie.

import { serve } from "https://deno.land/std@0.224.0/http/server.ts";
import {
  createServiceClient,
  errorResponse,
  handleOptions,
  isUuid,
  jsonResponse,
  LIMITS,
  parseJsonBody,
  requirePost,
  requireUser,
} from "../_shared/helpers.ts";

const TRANSITIONS: Record<string, { from: string; to: string }> = {
  approve: { from: "pending", to: "approved" },
  reject: { from: "pending", to: "rejected" },
  dispute: { from: "approved", to: "disputed" },
};

serve(async (req) => {
  const options = handleOptions(req);
  if (options) return options;
  const methodError = requirePost(req);
  if (methodError) return methodError;

  try {
    const body = await parseJsonBody(req);
    if (!body) return errorResponse("Nieprawidłowe dane żądania.", 400);

    if (!isUuid(body.report_id)) {
      return errorResponse("Brak prawidłowego identyfikatora wpisu.", 400);
    }
    const reportId = (body.report_id as string).trim();

    const action = body.action;
    if (
      typeof action !== "string" ||
      !Object.prototype.hasOwnProperty.call(TRANSITIONS, action)
    ) {
      return errorResponse("Nieprawidłowa operacja na wpisie.", 400);
    }
    const transition = TRANSITIONS[action];

    let reason: string | null = null;
    if (action === "dispute") {
      if (typeof body.reason !== "string") {
        return errorResponse(
          "Podaj powód oznaczenia wpisu jako spornego.",
          400,
        );
      }
      reason = body.reason.trim();
      if (
        reason.length < LIMITS.disputedReasonMin ||
        reason.length > LIMITS.disputedReasonMax
      ) {
        return errorResponse(
          `Powód musi mieć od ${LIMITS.disputedReasonMin} do ${LIMITS.disputedReasonMax} znaków.`,
          400,
        );
      }
    }

    const supabase = createServiceClient();

    const user = await requireUser(req, supabase);
    if (!user) {
      return errorResponse("Zaloguj się, aby wykonać tę operację.", 401);
    }

    const { data: report, error: reportError } = await supabase
      .from("service_reports")
      .select("id, vehicle_id, status")
      .eq("id", reportId)
      .maybeSingle();
    if (reportError) {
      console.error("review-entry report error:", reportError.message);
      return errorResponse("Błąd serwera. Spróbuj ponownie.", 500);
    }
    if (!report || !report.vehicle_id) {
      return errorResponse("Nie znaleziono wpisu.", 404);
    }

    const { data: vehicle, error: vehicleError } = await supabase
      .from("vehicles")
      .select("id, user_id")
      .eq("id", report.vehicle_id)
      .maybeSingle();
    if (vehicleError) {
      console.error("review-entry vehicle error:", vehicleError.message);
      return errorResponse("Błąd serwera. Spróbuj ponownie.", 500);
    }
    // Cudzy wpis wygląda tak samo jak nieistniejący.
    if (!vehicle || vehicle.user_id !== user.id) {
      return errorResponse("Nie znaleziono wpisu.", 404);
    }

    if (report.status !== transition.from) {
      return errorResponse(
        "Nie można wykonać tej operacji dla wpisu w obecnym stanie.",
        409,
      );
    }

    // UPDATE warunkowy na status zamyka wyścig dwóch równoległych przeglądów.
    const { data: updated, error: updateError } = await supabase
      .from("service_reports")
      .update({
        status: transition.to,
        disputed_reason: action === "dispute" ? reason : null,
        reviewed_at: new Date().toISOString(),
        reviewed_by: user.id,
      })
      .eq("id", reportId)
      .eq("status", transition.from)
      .select("id, status")
      .maybeSingle();
    if (updateError) {
      console.error("review-entry update error:", updateError.message);
      return errorResponse("Nie udało się zapisać zmiany.", 500);
    }
    if (!updated) {
      return errorResponse(
        "Wpis został w międzyczasie zmieniony. Odśwież historię.",
        409,
      );
    }

    return jsonResponse({ ok: true, status: updated.status }, 200);
  } catch (err) {
    console.error("review-entry error:", err);
    return errorResponse("Błąd serwera. Spróbuj ponownie.", 500);
  }
});
