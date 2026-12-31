// create_checkout — sesja Stripe Checkout: Premium (B2C) i Warsztat.
// POST (JWT użytkownika)
// {plan:"premium_year"|"lifetime"|"workshop_year"} -> {url}
// Warsztat: mode=subscription, cena 199,99 zł/rok z sekretu
// STRIPE_PRICE_WORKSHOP; plan trzymany osobno od Premium
// (profiles.workshop_plan_expires_at), webhook nadaje po płatności.
// Premium roczne: mode=subscription, istniejąca cena 24,99 zł/rok
// z sekretu STRIPE_PRICE_ID (produkt „MotoServiceStory - Premium”);
// STRIPE_PRICE_PREMIUM_YEAR, jeśli ustawiony, ma pierwszeństwo.
// Założyciele: mode=payment, cena z STRIPE_PRICE_LIFETIME (49,99 zł raz),
// tylko dla pierwszych 50 kont (decyzja Kuby 2026-12-28).
// Sesja powiązana z kontem: client_reference_id=user_id oraz metadata
// {user_id, plan}; webhook rapid-processor nadaje Premium po płatności.
// Sekrety wyłącznie z env. verify_jwt=false, JWT weryfikowany w kodzie
// (jak pozostałe funkcje pilota), bo frontend woła z apikey + Bearer.

import { serve } from "https://deno.land/std@0.224.0/http/server.ts";
import Stripe from "https://esm.sh/stripe@14.21.0?target=deno";
import {
  createServiceClient,
  errorResponse,
  handleOptions,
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
    if (!body) return errorResponse("Nieprawidłowe dane żądania.", 400);

    const plan = body.plan === "lifetime"
      ? "lifetime"
      : body.plan === "workshop_year"
      ? "workshop_year"
      : "premium_year";

    const supabase = createServiceClient();
    const user = await requireUser(req, supabase);
    if (!user) {
      return errorResponse("Zaloguj się, aby kupić plan.", 401);
    }

    const secretKey = Deno.env.get("STRIPE_SECRET_KEY");
    const priceId = plan === "lifetime"
      ? Deno.env.get("STRIPE_PRICE_LIFETIME")
      : plan === "workshop_year"
      ? Deno.env.get("STRIPE_PRICE_WORKSHOP")
      : (Deno.env.get("STRIPE_PRICE_PREMIUM_YEAR") ??
        Deno.env.get("STRIPE_PRICE_ID"));
    if (!secretKey || !priceId) {
      // Stripe nie jest jeszcze dokończony przez właściciela (ceny/sekrety).
      return errorResponse(
        "Płatności nie są jeszcze aktywne. Spróbuj ponownie później.",
        503,
      );
    }

    const stripe = new Stripe(secretKey, { apiVersion: "2023-10-16" });

    // Jeśli znamy klienta Stripe tego konta, podepnij sesję pod niego,
    // żeby subskrypcje i faktury trzymały się jednego customer.
    const { data: profile } = await supabase
      .from("profiles")
      .select(
        "stripe_customer_id, plan, subscription_expires_at, workshop_plan_expires_at",
      )
      .eq("id", user.id)
      .maybeSingle();

    if (plan === "lifetime") {
      if (
        profile?.plan === "premium" && !profile.subscription_expires_at
      ) {
        return errorResponse(
          "Masz już Premium na zawsze — nie musisz kupować ponownie.",
          409,
        );
      }
      // Pula założycielska: pierwsze 50 kont z opłaconym lifetime
      // (wiersze subscriptions plan='lifetime' zapisuje webhook).
      const { data: lifetimeRows, error: countError } = await supabase
        .from("subscriptions")
        .select("user_id")
        .eq("plan", "lifetime");
      if (countError) throw new Error(countError.message);
      const lifetimeCount = new Set(
        (lifetimeRows ?? []).map((r: { user_id: string }) => r.user_id),
      ).size;
      if (lifetimeCount >= 50) {
        return errorResponse(
          "Pula Premium na zawsze wyczerpana. Dostępne jest Premium 24,99 zł/rok.",
          409,
        );
      }
    }

    if (plan === "workshop_year") {
      const today = new Date().toISOString().slice(0, 10);
      if (
        profile?.workshop_plan_expires_at &&
        profile.workshop_plan_expires_at >= today
      ) {
        return errorResponse(
          "Masz już aktywny plan Warsztat do " +
            profile.workshop_plan_expires_at +
            ". Odnowienie pobierze się automatycznie.",
          409,
        );
      }
    }

    const session = await stripe.checkout.sessions.create({
      mode: plan === "lifetime" ? "payment" : "subscription",
      line_items: [{ price: priceId, quantity: 1 }],
      client_reference_id: user.id,
      customer: profile?.stripe_customer_id ?? undefined,
      customer_email: profile?.stripe_customer_id ? undefined : user.email,
      metadata: { user_id: user.id, plan },
      subscription_data: plan !== "lifetime"
        ? { metadata: { user_id: user.id, plan } }
        : undefined,
      success_url: plan === "workshop_year"
        ? `${APP_URL}?payment=workshop-success`
        : `${APP_URL}?payment=success`,
      cancel_url: plan === "workshop_year"
        ? `${APP_URL}?payment=workshop-cancel`
        : `${APP_URL}?payment=cancel`,
    });

    if (!session.url) {
      return errorResponse("Nie udało się rozpocząć płatności.", 502);
    }
    return jsonResponse({ url: session.url }, 200);
  } catch (err) {
    console.error("create_checkout error:", err);
    return errorResponse(
      "Nie udało się rozpocząć płatności. Spróbuj ponownie.",
      500,
    );
  }
});
