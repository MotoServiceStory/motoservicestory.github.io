// create-sticker-checkout — sesja Stripe Checkout: 2 naklejki QR 14,99 zł
// z wysyłką listem (decyzja Kuby 2026-12-29). Osobna funkcja zamiast
// rozszerzania create_checkout: inny produkt fizyczny, adres wysyłki
// i metadata type=stickers, którą webhook rozróżnia od Premium.
// POST (JWT) {vehicle_id} -> {url}. Klient zalogowany, pojazd musi
// należeć do niego. Cena z sekretu STRIPE_PRICE_STICKERS.
// verify_jwt=false, JWT weryfikowany w kodzie jak create_checkout.

import { serve } from "https://deno.land/std@0.224.0/http/server.ts";
import Stripe from "https://esm.sh/stripe@14.21.0?target=deno";
import {
  createServiceClient,
  errorResponse,
  handleOptions,
  isUuid,
  jsonResponse,
  parseJsonBody,
  requirePost,
  requireUser,
} from "../_shared/helpers.ts";

const APP_URL = Deno.env.get("APP_URL") ??
  "https://motoservicestory.github.io/";

serve(async (req) => {
  const options = handleOptions(req);
  if (options) return options;
  const methodError = requirePost(req);
  if (methodError) return methodError;

  try {
    const body = await parseJsonBody(req);
    if (!body || !isUuid(body.vehicle_id)) {
      return errorResponse("Wybierz pojazd, dla którego zamawiasz naklejki.", 400);
    }
    const vehicleId = String(body.vehicle_id).trim();

    const supabase = createServiceClient();
    const user = await requireUser(req, supabase);
    if (!user) {
      return errorResponse("Zaloguj się, aby zamówić naklejki.", 401);
    }

    const { data: vehicle, error: vehicleError } = await supabase
      .from("vehicles")
      .select("id, user_id, name")
      .eq("id", vehicleId)
      .maybeSingle();
    if (vehicleError) throw new Error(vehicleError.message);
    if (!vehicle || vehicle.user_id !== user.id) {
      return errorResponse("Nie znaleziono Twojego pojazdu.", 404);
    }

    const secretKey = Deno.env.get("STRIPE_SECRET_KEY");
    const priceId = Deno.env.get("STRIPE_PRICE_STICKERS");
    if (!secretKey || !priceId) {
      return errorResponse(
        "Zamawianie naklejek nie jest jeszcze aktywne. Spróbuj ponownie później.",
        503,
      );
    }

    const { data: profile } = await supabase
      .from("profiles")
      .select("stripe_customer_id")
      .eq("id", user.id)
      .maybeSingle();

    const stripe = new Stripe(secretKey, { apiVersion: "2023-10-16" });
    const metadata = {
      type: "stickers",
      user_id: user.id,
      vehicle_id: vehicleId,
    };
    const session = await stripe.checkout.sessions.create({
      mode: "payment",
      line_items: [{ price: priceId, quantity: 1 }],
      client_reference_id: user.id,
      customer: profile?.stripe_customer_id ?? undefined,
      customer_email: profile?.stripe_customer_id ? undefined : user.email,
      shipping_address_collection: { allowed_countries: ["PL"] },
      metadata,
      payment_intent_data: { metadata },
      success_url: `${APP_URL}?payment=stickers-success`,
      cancel_url: `${APP_URL}?payment=stickers-cancel`,
    });

    if (!session.url) {
      return errorResponse("Nie udało się rozpocząć płatności.", 502);
    }
    return jsonResponse({ url: session.url }, 200);
  } catch (err) {
    console.error("create-sticker-checkout error:", err);
    return errorResponse(
      "Nie udało się rozpocząć płatności. Spróbuj ponownie.",
      500,
    );
  }
});
