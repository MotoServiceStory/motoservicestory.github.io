// install-stats — anonimowy licznik instalacji PWA.
// POST {event: "install_click"|"install_accepted"|"standalone_launch",
//       platform: "android"|"ios"|"desktop"|"other",
//       source: "login"|"offer"|"home"|"standalone"} -> 200 {ok:true}
//
// Zapisujemy wyłącznie typ zdarzenia, platformę, źródło i dzień
// (tabela install_events). Żadnych danych osobowych, żadnego IP
// w bazie, żadnego identyfikatora urządzenia/użytkownika.
// verify_jwt=false: zdarzenie wysyła też osoba niezalogowana
// (ekran logowania, strona oferty).
//
// Ochrona przed spamem: walidacja wartości z zamkniętych list,
// limit per IP w pamięci izolatu (IP tylko w RAM, nie zapisywane)
// oraz twardy dzienny limit łączny w bazie. Tabela ma RLS bez
// polityk publicznych — ta funkcja (service_role) to jedyna
// droga zapisu, odczyt tylko monitoring/panel.

import { serve } from "https://deno.land/std@0.224.0/http/server.ts";
import {
  createServiceClient,
  errorResponse,
  handleOptions,
  jsonResponse,
  parseJsonBody,
  requirePost,
} from "../_shared/helpers.ts";

const EVENTS = ["install_click", "install_accepted", "standalone_launch"];
const PLATFORMS = ["android", "ios", "desktop", "other"];
const SOURCES = ["login", "offer", "home", "standalone", "test"];

// Realny ruch to pojedyncze zdarzenia dziennie; limity są zaporą
// przed zalaniem tabeli, nie przed użytkownikami.
const RATE_LIMIT = 30; // zdarzeń z jednego IP
const RATE_WINDOW_MS = 60 * 60 * 1000; // w godzinę
const DAILY_CAP = 5000; // łączny limit zdarzeń na dzień
const hitsByIp = new Map<string, number[]>();

function clientIp(req: Request): string {
  return (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim() ||
    "unknown";
}

function isRateLimited(ip: string): boolean {
  const now = Date.now();
  const hits = (hitsByIp.get(ip) ?? []).filter((t) => now - t < RATE_WINDOW_MS);
  hits.push(now);
  hitsByIp.set(ip, hits);
  if (hitsByIp.size > 1000) {
    for (const [k, v] of hitsByIp) {
      if (v.every((t) => now - t >= RATE_WINDOW_MS)) hitsByIp.delete(k);
    }
  }
  return hits.length > RATE_LIMIT;
}

function statsDayWarsaw(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Warsaw",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

serve(async (req) => {
  const options = handleOptions(req);
  if (options) return options;
  const methodError = requirePost(req);
  if (methodError) return methodError;

  try {
    const body = await parseJsonBody(req);
    if (!body) return errorResponse("Nieprawidłowe dane żądania.", 400);

    const event = body.event;
    const platform = body.platform;
    const source = body.source;
    if (
      typeof event !== "string" || !EVENTS.includes(event) ||
      typeof platform !== "string" || !PLATFORMS.includes(platform) ||
      typeof source !== "string" || !SOURCES.includes(source)
    ) {
      return errorResponse("Nieprawidłowe zdarzenie.", 400);
    }

    if (isRateLimited(clientIp(req))) {
      return errorResponse("Zbyt wiele zdarzeń. Spróbuj później.", 429);
    }

    const supabase = createServiceClient();
    const day = statsDayWarsaw();

    const { count, error: countError } = await supabase
      .from("install_events")
      .select("id", { count: "exact", head: true })
      .eq("day", day);
    if (countError) {
      console.error("install-stats count error:", countError.message);
      return errorResponse("Błąd serwera. Spróbuj ponownie.", 500);
    }
    if ((count ?? 0) >= DAILY_CAP) {
      return errorResponse("Dzienny limit zdarzeń osiągnięty.", 429);
    }

    const { error } = await supabase
      .from("install_events")
      .insert({ event_type: event, platform, source, day });
    if (error) {
      console.error("install-stats insert error:", error.message);
      return errorResponse("Błąd serwera. Spróbuj ponownie.", 500);
    }

    return jsonResponse({ ok: true });
  } catch (err) {
    console.error("install-stats error:", err);
    return errorResponse("Błąd serwera. Spróbuj ponownie.", 500);
  }
});
