// redeem-promo — kod testera: Premium na rok za darmo (2026-12-28).
// POST (JWT użytkownika) {code:"MSS-TESTER-XXXXXX"} ->
//   {ok:true, expires_at:"YYYY-MM-DD"}
// Aktywacja atomowa w RPC redeem_promo_code (migracja 0004): blokada
// wiersza kodu i profilu, jeden kod = jedno konto. Free: Premium 365 dni
// od dziś; aktywne Premium roczne: +365 dni od obecnego końca; lifetime:
// odmowa bez zużycia kodu. verify_jwt=false, JWT weryfikowany w kodzie
// (jak create_checkout).

import { serve } from "https://deno.land/std@0.224.0/http/server.ts";
import {
  createServiceClient,
  errorResponse,
  handleOptions,
  jsonResponse,
  parseJsonBody,
  requirePost,
  requireUser,
} from "../_shared/helpers.ts";

serve(async (req) => {
  const options = handleOptions(req);
  if (options) return options;
  const methodError = requirePost(req);
  if (methodError) return methodError;

  try {
    const body = await parseJsonBody(req);
    if (!body) return errorResponse("Nieprawidłowe dane żądania.", 400);

    const supabase = createServiceClient();
    const user = await requireUser(req, supabase);
    if (!user) {
      return errorResponse("Zaloguj się, aby aktywować kod.", 401);
    }

    const code = typeof body.code === "string"
      ? body.code.trim().toUpperCase()
      : "";
    if (!/^MSS-TESTER-[A-Z2-9]{6}$/.test(code)) {
      return errorResponse(
        "Kod nieprawidłowy. Sprawdź, czy wpisałeś go dokładnie tak, jak go dostałeś.",
        400,
      );
    }

    const { data, error } = await supabase.rpc("redeem_promo_code", {
      p_user_id: user.id,
      p_code: code,
    });
    if (error) throw new Error(error.message);

    switch (data?.status) {
      case "ok":
        return jsonResponse(
          { ok: true, expires_at: data.expires_at },
          200,
        );
      case "used":
        return errorResponse(
          "Ten kod został już wykorzystany. Każdy kod działa tylko raz.",
          409,
        );
      case "lifetime":
        return errorResponse(
          "Masz już Premium na zawsze — kod nie jest Ci potrzebny, oddaj go komuś innemu.",
          409,
        );
      case "no_profile":
        return errorResponse(
          "Nie znaleziono profilu konta. Wyloguj się i zaloguj ponownie.",
          404,
        );
      default:
        return errorResponse(
          "Kod nieprawidłowy. Sprawdź, czy wpisałeś go dokładnie tak, jak go dostałeś.",
          400,
        );
    }
  } catch (err) {
    console.error("redeem-promo error:", err);
    return errorResponse(
      "Nie udało się aktywować kodu. Spróbuj ponownie.",
      500,
    );
  }
});
