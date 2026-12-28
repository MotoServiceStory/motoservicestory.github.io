// vehicle-transfer — przekazanie pojazdu przy sprzedaży (kontrakt pkt 5).
// POST (JWT) {action:"create", vehicle_id} -> 201 {code, expires_at}
// POST (JWT) {action:"cancel", vehicle_id} -> 200 {ok:true}
// POST (JWT) {action:"accept", code}       -> 200 {ok:true, vehicle_name}
// Kod: 10 znaków alfanumerycznych, w bazie tylko hash HMAC, ważność 7 dni,
// jednorazowy. Przyjęcie zmienia vehicles.user_id; token QR bez zmian
// (rotacja osobno przez nowego właściciela — zalecana po sprzedaży).
// verify_jwt=false, JWT weryfikowany w kodzie (requireUser).

import { serve } from "https://deno.land/std@0.224.0/http/server.ts";
import {
  createServiceClient,
  errorResponse,
  handleOptions,
  isUuid,
  jsonResponse,
  normalizeTransferCode,
  parseJsonBody,
  randomTransferCode,
  requirePost,
  requireUser,
  userIsPremium,
  PREMIUM_REQUIRED_MESSAGE,
  type SupabaseClient,
  transferCodeHash,
} from "../_shared/helpers.ts";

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
