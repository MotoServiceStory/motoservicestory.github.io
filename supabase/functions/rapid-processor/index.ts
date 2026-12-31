// rapid-processor — webhook Stripe (nazwa historyczna, endpoint zostaje).
// Weryfikuje podpis (STRIPE_WEBHOOK_SECRET), nadaje/odbiera Premium
// oraz plan Warsztat 199,99 zł/rok (metadata plan='workshop_year',
// profiles.workshop_plan_expires_at — osobno od Premium):
//  - checkout.session.completed: Premium rok (subscription) albo
//    na zawsze (payment/lifetime, subscription_expires_at=NULL),
//    a przy metadata type=stickers tworzy zamówienie naklejek
//    w sticker_orders (status paid, adres wysyłki ze Stripe),
//  - invoice.paid: odnowienie subskrypcji przedłuża Premium do końca okresu,
//  - customer.subscription.created/updated/deleted: status i koniec okresu,
//  - invoice.payment_failed: Premium kończy się z końcem opłaconego okresu
//    (nie odbieramy od razu; Stripe ponawia płatność w okresie karencji).
// Idempotencja: zdarzenia checkout zapisujemy w subscriptions po
// stripe_session_id (unikalny), a datę końca ustawiamy z okresu Stripe,
// nie „+rok od teraz”, więc ponowny webhook niczego nie podwaja.
// verify_jwt=false (Stripe nie ma JWT Supabase; broni podpis webhooka).
// Sekrety wyłącznie z env.

import { serve } from "https://deno.land/std@0.224.0/http/server.ts";
import Stripe from "https://esm.sh/stripe@14.21.0?target=deno";
import {
  createServiceClient,
  type SupabaseClient,
} from "../_shared/helpers.ts";

function dateOnly(unixSeconds: number): string {
  return new Date(unixSeconds * 1000).toISOString().slice(0, 10);
}

function addOneYear(date: Date): string {
  const d = new Date(date);
  d.setUTCFullYear(d.getUTCFullYear() + 1);
  return d.toISOString().slice(0, 10);
}

/** Ustawia Premium na profilu i spójny wiersz w subscriptions. */
async function grantPremium(
  supabase: SupabaseClient,
  opts: {
    userId: string;
    plan: string;
    expiresAt: string | null; // null = lifetime
    customerId?: string | null;
    subscriptionId?: string | null;
    sessionId?: string | null;
    status: string;
  },
): Promise<void> {
  const profileUpdate: Record<string, unknown> = {
    plan: "premium",
    subscription_expires_at: opts.expiresAt,
  };
  if (opts.customerId) profileUpdate.stripe_customer_id = opts.customerId;
  if (opts.subscriptionId) {
    profileUpdate.stripe_subscription_id = opts.subscriptionId;
  }
  const { error: profileError } = await supabase
    .from("profiles")
    .update(profileUpdate)
    .eq("id", opts.userId);
  if (profileError) throw new Error(profileError.message);

  // Wiersz subscriptions: idempotencja po stripe_session_id, a dla
  // odnowień po stripe_subscription_id.
  const row: Record<string, unknown> = {
    user_id: opts.userId,
    plan: opts.plan,
    status: opts.status,
    expires_at: opts.expiresAt,
    stripe_customer_id: opts.customerId ?? null,
    stripe_subscription_id: opts.subscriptionId ?? null,
    stripe_session_id: opts.sessionId ?? null,
  };
  const conflict = opts.sessionId
    ? "stripe_session_id"
    : "stripe_subscription_id";
  const { error: subError } = await supabase
    .from("subscriptions")
    .upsert(row, { onConflict: conflict, ignoreDuplicates: false });
  if (subError) throw new Error(subError.message);
}

/** Kończy Premium po okresie (plan wraca do free, data końca zostaje). */
async function endPremium(
  supabase: SupabaseClient,
  userId: string,
  expiresAt: string | null,
  status: string,
  subscriptionId?: string | null,
): Promise<void> {
  const { data: profile } = await supabase
    .from("profiles")
    .select("plan, subscription_expires_at")
    .eq("id", userId)
    .maybeSingle();
  // Lifetime (brak daty końca) nie kończymy zdarzeniami subskrypcji.
  if (profile?.plan === "premium" && !profile.subscription_expires_at) {
    return;
  }
  const today = new Date().toISOString().slice(0, 10);
  const stillPaid = expiresAt !== null && expiresAt >= today;
  const { error } = await supabase
    .from("profiles")
    .update({
      plan: stillPaid ? "premium" : "free",
      subscription_expires_at: expiresAt,
    })
    .eq("id", userId);
  if (error) throw new Error(error.message);

  if (subscriptionId) {
    await supabase
      .from("subscriptions")
      .update({ status, expires_at: expiresAt })
      .eq("stripe_subscription_id", subscriptionId);
  }
}


/** Ustawia plan Warsztat na profilu i wiersz w subscriptions.
 *  Osobno od Premium: nie rusza plan/subscription_expires_at. */
async function grantWorkshop(
  supabase: SupabaseClient,
  opts: {
    userId: string;
    expiresAt: string;
    customerId?: string | null;
    subscriptionId?: string | null;
    sessionId?: string | null;
    status: string;
  },
): Promise<void> {
  const profileUpdate: Record<string, unknown> = {
    workshop_plan_expires_at: opts.expiresAt,
  };
  if (opts.customerId) profileUpdate.stripe_customer_id = opts.customerId;
  if (opts.subscriptionId) {
    profileUpdate.workshop_stripe_subscription_id = opts.subscriptionId;
  }
  const { error: profileError } = await supabase
    .from("profiles")
    .update(profileUpdate)
    .eq("id", opts.userId);
  if (profileError) throw new Error(profileError.message);

  const row: Record<string, unknown> = {
    user_id: opts.userId,
    plan: "workshop_year",
    status: opts.status,
    expires_at: opts.expiresAt,
    stripe_customer_id: opts.customerId ?? null,
    stripe_subscription_id: opts.subscriptionId ?? null,
    stripe_session_id: opts.sessionId ?? null,
  };
  const conflict = opts.sessionId
    ? "stripe_session_id"
    : "stripe_subscription_id";
  const { error: subError } = await supabase
    .from("subscriptions")
    .upsert(row, { onConflict: conflict, ignoreDuplicates: false });
  if (subError) throw new Error(subError.message);
}

/** Kończy plan Warsztat po okresie (data końca zostaje na profilu,
 *  bramka has_workshop_plan() sama przestaje wpuszczać). */
async function endWorkshop(
  supabase: SupabaseClient,
  userId: string,
  expiresAt: string | null,
  status: string,
  subscriptionId?: string | null,
): Promise<void> {
  const { error } = await supabase
    .from("profiles")
    .update({ workshop_plan_expires_at: expiresAt })
    .eq("id", userId);
  if (error) throw new Error(error.message);
  if (subscriptionId) {
    await supabase
      .from("subscriptions")
      .update({ status, expires_at: expiresAt })
      .eq("stripe_subscription_id", subscriptionId);
  }
}

/** Który plan obsługuje subskrypcja: metadata, a w razie jej braku
 *  powiązanie na profilu (workshop vs premium). */
async function planForSubscription(
  supabase: SupabaseClient,
  subscription: Stripe.Subscription,
  userId: string,
): Promise<string> {
  if (subscription.metadata?.plan) return subscription.metadata.plan;
  const { data } = await supabase
    .from("profiles")
    .select("workshop_stripe_subscription_id")
    .eq("id", userId)
    .maybeSingle();
  return data?.workshop_stripe_subscription_id === subscription.id
    ? "workshop_year"
    : "premium_year";
}

async function userIdForSubscription(
  supabase: SupabaseClient,
  subscription: Stripe.Subscription,
): Promise<string | null> {
  const fromMeta = subscription.metadata?.user_id;
  if (fromMeta) return fromMeta;
  const { data } = await supabase
    .from("profiles")
    .select("id")
    .eq("stripe_subscription_id", subscription.id)
    .maybeSingle();
  if (data?.id) return data.id;
  const { data: byWorkshopSub } = await supabase
    .from("profiles")
    .select("id")
    .eq("workshop_stripe_subscription_id", subscription.id)
    .maybeSingle();
  if (byWorkshopSub?.id) return byWorkshopSub.id;
  const customerId = typeof subscription.customer === "string"
    ? subscription.customer
    : subscription.customer?.id;
  if (!customerId) return null;
  const { data: byCustomer } = await supabase
    .from("profiles")
    .select("id")
    .eq("stripe_customer_id", customerId)
    .maybeSingle();
  return byCustomer?.id ?? null;
}


/** Zamówienie naklejek po płatności (metadata type=stickers).
 *  Idempotentne po stripe_session_id: ponowny webhook nie tworzy
 *  drugiego zamówienia i nie nadpisuje statusu realizacji. */
async function createStickerOrder(
  supabase: SupabaseClient,
  session: Stripe.Checkout.Session,
): Promise<void> {
  const userId = session.metadata?.user_id ?? session.client_reference_id;
  const vehicleId = session.metadata?.vehicle_id;
  if (!userId || !vehicleId) return;
  if (session.payment_status !== "paid") return;
  const shipping = (session as unknown as {
    shipping_details?: {
      name?: string | null;
      address?: Record<string, string | null> | null;
    } | null;
  }).shipping_details;
  const address = shipping?.address ?? session.customer_details?.address;
  const paymentIntentId = typeof session.payment_intent === "string"
    ? session.payment_intent
    : session.payment_intent?.id ?? null;
  const { error } = await supabase
    .from("sticker_orders")
    .upsert({
      user_id: userId,
      vehicle_id: vehicleId,
      status: "paid",
      shipping_name: shipping?.name ?? session.customer_details?.name ?? null,
      shipping_line1: address?.line1 ?? null,
      shipping_line2: address?.line2 ?? null,
      shipping_postal_code: address?.postal_code ?? null,
      shipping_city: address?.city ?? null,
      shipping_country: address?.country ?? null,
      customer_email: session.customer_details?.email ?? null,
      amount_total: session.amount_total ?? null,
      currency: session.currency ?? null,
      stripe_session_id: session.id,
      stripe_payment_intent_id: paymentIntentId,
    }, { onConflict: "stripe_session_id", ignoreDuplicates: true });
  if (error) throw new Error(error.message);
}

serve(async (req) => {
  if (req.method !== "POST") {
    return new Response("Method not allowed", { status: 405 });
  }
  const secretKey = Deno.env.get("STRIPE_SECRET_KEY");
  const webhookSecret = Deno.env.get("STRIPE_WEBHOOK_SECRET");
  if (!secretKey || !webhookSecret) {
    console.error("rapid-processor: brak sekretów Stripe w env");
    return new Response("Not configured", { status: 503 });
  }
  const stripe = new Stripe(secretKey, { apiVersion: "2023-10-16" });

  const signature = req.headers.get("stripe-signature");
  const body = await req.text();
  let event: Stripe.Event;
  try {
    event = await stripe.webhooks.constructEventAsync(
      body,
      signature ?? "",
      webhookSecret,
    );
  } catch (err) {
    console.error("rapid-processor signature error:", err);
    return new Response("Webhook signature verification failed", {
      status: 400,
    });
  }

  try {
    const supabase = createServiceClient();

    switch (event.type) {
      case "checkout.session.completed": {
        const session = event.data.object as Stripe.Checkout.Session;
        if (session.metadata?.type === "stickers") {
          await createStickerOrder(supabase, session);
          break;
        }
        const userId = session.metadata?.user_id ??
          session.client_reference_id;
        const plan = session.metadata?.plan ?? "premium_year";
        if (!userId) break;
        if (session.payment_status !== "paid" && plan === "lifetime") {
          break; // lifetime nadajemy tylko po opłaceniu
        }
        const customerId = typeof session.customer === "string"
          ? session.customer
          : session.customer?.id ?? null;
        const subscriptionId = typeof session.subscription === "string"
          ? session.subscription
          : session.subscription?.id ?? null;

        let expiresAt: string | null = null;
        if (plan !== "lifetime") {
          expiresAt = addOneYear(new Date());
          if (subscriptionId) {
            const sub = await stripe.subscriptions.retrieve(subscriptionId);
            if (sub.current_period_end) {
              expiresAt = dateOnly(sub.current_period_end);
            }
          }
        }
        if (plan === "workshop_year") {
          await grantWorkshop(supabase, {
            userId,
            expiresAt: expiresAt ?? addOneYear(new Date()),
            customerId,
            subscriptionId,
            sessionId: session.id,
            status: "active",
          });
        } else {
          await grantPremium(supabase, {
            userId,
            plan,
            expiresAt,
            customerId,
            subscriptionId,
            sessionId: session.id,
            status: "active",
          });
        }
        break;
      }

      case "invoice.paid": {
        const invoice = event.data.object as Stripe.Invoice;
        const subscriptionId = typeof invoice.subscription === "string"
          ? invoice.subscription
          : invoice.subscription?.id;
        if (!subscriptionId) break;
        const sub = await stripe.subscriptions.retrieve(subscriptionId);
        const userId = await userIdForSubscription(supabase, sub);
        if (!userId) break;
        const customerId = typeof sub.customer === "string"
          ? sub.customer
          : sub.customer?.id ?? null;
        const paidPlan = await planForSubscription(supabase, sub, userId);
        const paidExpires = sub.current_period_end
          ? dateOnly(sub.current_period_end)
          : addOneYear(new Date());
        if (paidPlan === "workshop_year") {
          await grantWorkshop(supabase, {
            userId,
            expiresAt: paidExpires,
            customerId,
            subscriptionId,
            status: sub.status,
          });
        } else {
          await grantPremium(supabase, {
            userId,
            plan: paidPlan,
            expiresAt: paidExpires,
            customerId,
            subscriptionId,
            status: sub.status,
          });
        }
        break;
      }

      case "invoice.payment_failed": {
        const invoice = event.data.object as Stripe.Invoice;
        const subscriptionId = typeof invoice.subscription === "string"
          ? invoice.subscription
          : invoice.subscription?.id;
        if (!subscriptionId) break;
        const sub = await stripe.subscriptions.retrieve(subscriptionId);
        const userId = await userIdForSubscription(supabase, sub);
        if (!userId) break;
        // Plan trwa do końca opłaconego okresu; potem bramka zamyka.
        const failedPlan = await planForSubscription(supabase, sub, userId);
        const failedExpires = sub.current_period_end
          ? dateOnly(sub.current_period_end)
          : null;
        if (failedPlan === "workshop_year") {
          await endWorkshop(
            supabase, userId, failedExpires, "past_due", subscriptionId);
        } else {
          await endPremium(
            supabase, userId, failedExpires, "past_due", subscriptionId);
        }
        break;
      }

      case "customer.subscription.created":
      case "customer.subscription.updated":
      case "customer.subscription.deleted": {
        const sub = event.data.object as Stripe.Subscription;
        const userId = await userIdForSubscription(supabase, sub);
        if (!userId) break;
        const expiresAt = sub.current_period_end
          ? dateOnly(sub.current_period_end)
          : null;
        const subPlan = await planForSubscription(supabase, sub, userId);
        if (
          event.type === "customer.subscription.deleted" ||
          sub.status === "canceled" || sub.status === "unpaid" ||
          sub.status === "incomplete_expired"
        ) {
          if (subPlan === "workshop_year") {
            await endWorkshop(supabase, userId, expiresAt, sub.status, sub.id);
          } else {
            await endPremium(supabase, userId, expiresAt, sub.status, sub.id);
          }
        } else if (sub.status === "active" || sub.status === "trialing") {
          const customerId = typeof sub.customer === "string"
            ? sub.customer
            : sub.customer?.id ?? null;
          if (subPlan === "workshop_year") {
            await grantWorkshop(supabase, {
              userId,
              expiresAt: expiresAt ?? addOneYear(new Date()),
              customerId,
              subscriptionId: sub.id,
              status: sub.status,
            });
          } else {
            await grantPremium(supabase, {
              userId,
              plan: subPlan,
              expiresAt,
              customerId,
              subscriptionId: sub.id,
              status: sub.status,
            });
          }
        }
        break;
      }

      default:
        break; // inne zdarzenia ignorujemy
    }
  } catch (err) {
    console.error("rapid-processor error:", err);
    // 500 => Stripe ponowi webhook; operacje są idempotentne.
    return new Response("Webhook handler failed", { status: 500 });
  }

  return new Response("ok", { status: 200 });
});
