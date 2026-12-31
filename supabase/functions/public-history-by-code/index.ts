// public-history-by-code — publiczna historia po krótkim kodzie pojazdu.
// POST {code: "MSS-XXXXX"} -> 200 {vehicle, reports} | 404 generyczny.
// verify_jwt=false: kod pojazdu jest publicznym identyfikatorem (marker
// pod siedzeniem, ogłoszenie sprzedaży), jak token QR. Zwracamy wyłącznie
// minimalne dane z get_public_history_by_code (bez VIN, PT/OC/AC, danych
// właściciela i tokenu QR). RPC ma EXECUTE tylko dla service_role, więc
// enumeracja kodów musi przejść przez tę funkcję — tu limitujemy
// nieudane próby per IP (10 / 15 min, pamięć izolatu jako warstwa
// pomocnicza) i dokładamy krótkie opóźnienie przy błędnym kodzie.

import { serve } from "https://deno.land/std@0.224.0/http/server.ts";
import {
  createServiceClient,
  errorResponse,
  handleOptions,
  jsonResponse,
  normalizeVehicleCode,
  parseJsonBody,
  requirePost,
} from "../_shared/helpers.ts";

const RATE_LIMIT = 10;
const RATE_WINDOW_MS = 15 * 60 * 1000;
const failedByIp = new Map<string, number[]>();

function clientIp(req: Request): string {
  return (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim() ||
    "unknown";
}

function isRateLimited(ip: string): boolean {
  const now = Date.now();
  const attempts = (failedByIp.get(ip) ?? []).filter(
    (t) => now - t < RATE_WINDOW_MS,
  );
  failedByIp.set(ip, attempts);
  return attempts.length >= RATE_LIMIT;
}

function recordFailure(ip: string): void {
  const attempts = failedByIp.get(ip) ?? [];
  attempts.push(Date.now());
  failedByIp.set(ip, attempts);
  if (failedByIp.size > 1000) {
    const now = Date.now();
    for (const [k, v] of failedByIp) {
      if (v.every((t) => now - t >= RATE_WINDOW_MS)) failedByIp.delete(k);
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

    const ip = clientIp(req);
    if (isRateLimited(ip)) {
      return errorResponse(
        "Zbyt wiele nieudanych prób. Spróbuj ponownie za kilkanaście minut.",
        429,
      );
    }

    const token = typeof body.token === "string" ? body.token.trim() : "";
    const code = normalizeVehicleCode(body.code);
    if (!code && !(token.length >= 16 && token.length <= 256)) {
      recordFailure(ip);
      return errorResponse(
        "Wpisz prawidłowy kod pojazdu, np. MSS-7K2P9.",
        400,
      );
    }

    const supabase = createServiceClient();
    const { data, error } = code
      ? await supabase.rpc("get_public_history_by_code", { p_code: code })
      : await supabase.rpc("get_public_history", { p_token: token });
    if (error) {
      console.error("public-history-by-code rpc error:", error.message);
      return errorResponse("Błąd serwera. Spróbuj ponownie.", 500);
    }
    if (!data || !data.vehicle) {
      recordFailure(ip);
      // Krótkie opóźnienie spowalnia zgadywanie kodów.
      await new Promise((resolve) => setTimeout(resolve, 300));
      return errorResponse(
        "Nie znaleziono pojazdu o takim kodzie. Sprawdź kod i spróbuj ponownie.",
        404,
      );
    }

    // Zdjęcia przed/po tylko z zamkniętych usług, w których mechanik
    // włączył udostępnienie. Signed URL na godzinę, bez notatek,
    // faktur i danych klienta.
    try {
      const vehicleCode = data.vehicle.short_code;
      const { data: services } = await supabase
        .from("workshop_services")
        .select("id, received_date, closed_at")
        .eq("vehicle_code", vehicleCode)
        .eq("share_photos", true)
        .not("closed_at", "is", null)
        .order("closed_at", { ascending: false })
        .limit(10);
      const sharedPhotos = [];
      for (const service of services ?? []) {
        const { data: photos } = await supabase
          .from("workshop_service_photos")
          .select("kind, storage_path")
          .eq("service_id", service.id)
          .order("created_at", { ascending: true })
          .limit(20);
        for (const photo of photos ?? []) {
          const { data: signed } = await supabase.storage
            .from("workshop-service-files")
            .createSignedUrl(photo.storage_path, 3600);
          if (signed?.signedUrl) {
            sharedPhotos.push({
              kind: photo.kind,
              url: signed.signedUrl,
              service_date: service.received_date,
            });
          }
        }
      }
      data.shared_photos = sharedPhotos;
    } catch (photoError) {
      console.error("public-history shared photos error:", photoError);
      data.shared_photos = [];
    }
    return jsonResponse(data, 200);
  } catch (err) {
    console.error("public-history-by-code error:", err);
    return errorResponse("Błąd serwera. Spróbuj ponownie.", 500);
  }
});
