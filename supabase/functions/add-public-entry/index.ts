import { serve } from "https://deno.land/std@0.224.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "content-type, apikey",
};

serve(async (req) => {

  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  try {

    const { token, type, title, mileage, date, note } = await req.json();

    if (!token || !type) {
      return new Response("Brak wymaganych danych", {
        status: 400,
        headers: corsHeaders,
      });
    }

    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
    );

    // 1️⃣ Pobieramy pojazd + właściciela
    const { data: vehicle, error: vehicleError } = await supabase
      .from("vehicles")
      .select("id, user_id")
      .eq("public_token", token)
      .single();

    if (!vehicle || vehicleError) {
      return new Response("Nie znaleziono pojazdu", {
        status: 404,
        headers: corsHeaders,
      });
    }

    // 2️⃣ Sprawdzamy plan właściciela
    const { data: profile } = await supabase
      .from("profiles")
      .select("plan")
      .eq("id", vehicle.user_id)
      .single();

    const plan = profile?.plan || "free";

    // 3️⃣ Liczymy wpisy
    const { count } = await supabase
      .from("service_reports")
      .select("*", { count: "exact", head: true })
      .eq("vehicle_id", vehicle.id);

    // 4️⃣ Limit FREE
    if (plan === "free" && (count ?? 0) >= 2) {
      return new Response(
        "Błąd - użytkownik ma ograniczoną liczbę wpisów.",
        {
          status: 403,
          headers: corsHeaders,
        }
      );
    }

    // 5️⃣ Insert
    const { error } = await supabase
      .from("service_reports")
      .insert({
        vehicle_id: vehicle.id,
        type,
        title,
        mileage,
        date: date || new Date().toISOString().split("T")[0],
        note
      });

    if (error) {
      return new Response("Błąd zapisu danych", {
        status: 500,
        headers: corsHeaders,
      });
    }

    return new Response("OK", {
      status: 200,
      headers: corsHeaders,
    });

  } catch (err) {
    return new Response("Błąd serwera", {
      status: 500,
      headers: corsHeaders,
    });
  }
});
