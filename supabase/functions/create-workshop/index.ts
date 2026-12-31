// create-workshop — założenie warsztatu i rotacja PIN-u (kontrakt pkt 4).
// POST (JWT) {name, pin, tax_id} -> 201 {ok:true, workshop_id}.
// NIP firmy (tax_id) wymagany przy zakładaniu warsztatu: format i suma
// kontrolna, bez płatnych baz. NIP jest niepubliczny (RLS: tylko
// właściciel; w historii pojazdu widać tylko nazwę warsztatu).
// Przy rotacji PIN-u istniejącego warsztatu NIP opcjonalny — pozwala
// uzupełnić go warsztatom założonym przed wymogiem.
// Wyjątek: administrator aplikacji (public.app_admins, pełny dostęp
// właściciela do sprawdzania) może założyć/zapisać warsztat bez NIP.
// Status sprawdza baza po user.id z JWT, nigdy e-mail z żądania.
// Pozostałe konta nadal muszą podać poprawny NIP.
// Konto ma jeden warsztat: kolejne wywołanie aktualizuje nazwę i PIN
// istniejącego warsztatu konta (rotacja; stary PIN przestaje działać).
// PIN zajęty przez inny warsztat: 409. PIN 6 cyfr, trywialne odrzucane.
// W bazie tylko HMAC (pin_lookup + pin_salt/pin_hash), nigdy PIN jawny.
// verify_jwt=false, JWT weryfikowany w kodzie (requireUser).

import { serve } from "https://deno.land/std@0.224.0/http/server.ts";
import {
  createServiceClient,
  errorResponse,
  handleOptions,
  isTrivialPin,
  isValidPin,
  jsonResponse,
  parseJsonBody,
  pinHash,
  pinLookup,
  randomSaltHex,
  requirePost,
  requireUser,
  validateTaxId,
  validateWorkshopName,
} from "../_shared/helpers.ts";

serve(async (req) => {
  const options = handleOptions(req);
  if (options) return options;
  const methodError = requirePost(req);
  if (methodError) return methodError;

  try {
    const body = await parseJsonBody(req);
    if (!body) return errorResponse("Nieprawidłowe dane żądania.", 400);

    const name = validateWorkshopName(body.name);
    if (!name.ok) return errorResponse(name.error, 400);

    // NIP: jeśli podany, musi być poprawny; obowiązek przy zakładaniu
    // sprawdzamy niżej, gdy wiemy, czy warsztat już istnieje.
    const taxId = body.tax_id === undefined || body.tax_id === null ||
        body.tax_id === ""
      ? null
      : validateTaxId(body.tax_id);
    if (taxId && !taxId.ok) return errorResponse(taxId.error, 400);

    if (!isValidPin(body.pin)) {
      return errorResponse("PIN warsztatu musi składać się z 6 cyfr.", 400);
    }
    const pin = body.pin as string;
    if (isTrivialPin(pin)) {
      return errorResponse(
        "Ten PIN jest zbyt łatwy do zgadnięcia. Wybierz inny.",
        400,
      );
    }

    const supabase = createServiceClient();

    const user = await requireUser(req, supabase);
    if (!user) {
      return errorResponse("Zaloguj się, aby wykonać tę operację.", 401);
    }

    // Pełny dostęp: wyłącznie konto wpisane do public.app_admins.
    const { data: adminRow, error: adminError } = await supabase
      .from("app_admins")
      .select("user_id")
      .eq("user_id", user.id)
      .maybeSingle();
    if (adminError) {
      console.error("create-workshop admin lookup error:", adminError.message);
      return errorResponse("Błąd serwera. Spróbuj ponownie.", 500);
    }
    const isAppAdmin = Boolean(adminRow);

    const lookup = await pinLookup(pin);
    const salt = randomSaltHex();
    const hash = await pinHash(salt, pin);
    const now = new Date().toISOString();

    const { data: existing, error: existingError } = await supabase
      .from("workshops")
      .select("id")
      .eq("owner_user_id", user.id)
      .maybeSingle();
    if (existingError) {
      console.error("create-workshop lookup error:", existingError.message);
      return errorResponse("Błąd serwera. Spróbuj ponownie.", 500);
    }

    // PIN zajęty przez inny warsztat?
    const { data: pinOwner, error: pinOwnerError } = await supabase
      .from("workshop_pins")
      .select("workshop_id")
      .eq("pin_lookup", lookup)
      .maybeSingle();
    if (pinOwnerError) {
      console.error(
        "create-workshop pin lookup error:",
        pinOwnerError.message,
      );
      return errorResponse("Błąd serwera. Spróbuj ponownie.", 500);
    }
    if (pinOwner && pinOwner.workshop_id !== existing?.id) {
      return errorResponse("Ten PIN jest już zajęty. Wybierz inny.", 409);
    }

    const pinRow = {
      pin_lookup: lookup,
      pin_salt: salt,
      pin_hash: hash,
      failed_attempts: 0,
      locked_until: null,
      rotated_at: now,
    };

    if (existing) {
      // Rotacja: nazwa + nowy PIN, warsztat aktywny, licznik błędów zerowany.
      // Podany NIP zapisujemy (uzupełnienie dla starszych warsztatów).
      const { error: updateError } = await supabase
        .from("workshops")
        .update({
          name: name.value,
          is_active: true,
          updated_at: now,
          ...(taxId ? { tax_id: taxId.value } : {}),
        })
        .eq("id", existing.id);
      if (updateError) {
        console.error("create-workshop update error:", updateError.message);
        return errorResponse("Nie udało się zapisać warsztatu.", 500);
      }

      const { error: pinError } = await supabase
        .from("workshop_pins")
        .upsert(
          { workshop_id: existing.id, ...pinRow },
          { onConflict: "workshop_id" },
        );
      if (pinError) {
        if (pinError.code === "23505") {
          return errorResponse("Ten PIN jest już zajęty. Wybierz inny.", 409);
        }
        console.error("create-workshop pin upsert error:", pinError.message);
        return errorResponse("Nie udało się zapisać PIN-u warsztatu.", 500);
      }

      return jsonResponse({ ok: true, workshop_id: existing.id }, 201);
    }

    if (!taxId && !isAppAdmin) {
      return errorResponse(
        "Podaj NIP firmy (10 cyfr). NIP jest niepubliczny — w historii " +
          "pojazdu widać tylko nazwę warsztatu.",
        400,
      );
    }

    const { data: created, error: createError } = await supabase
      .from("workshops")
      .insert({
        name: name.value,
        tax_id: taxId ? taxId.value : null,
        owner_user_id: user.id,
        is_active: true,
      })
      .select("id")
      .single();
    if (createError || !created) {
      if (createError?.code === "23505") {
        return errorResponse(
          "Konto ma już warsztat. Odśwież stronę i spróbuj ponownie.",
          409,
        );
      }
      console.error("create-workshop insert error:", createError?.message);
      return errorResponse("Nie udało się utworzyć warsztatu.", 500);
    }

    const { error: pinError } = await supabase
      .from("workshop_pins")
      .insert({ workshop_id: created.id, ...pinRow });
    if (pinError) {
      // Wycofujemy warsztat bez PIN-u, żeby nie zostawiać połowy stanu.
      const { error: rollbackError } = await supabase
        .from("workshops")
        .delete()
        .eq("id", created.id);
      if (rollbackError) {
        console.error(
          "create-workshop rollback error:",
          rollbackError.message,
        );
      }
      if (pinError.code === "23505") {
        return errorResponse("Ten PIN jest już zajęty. Wybierz inny.", 409);
      }
      console.error("create-workshop pin insert error:", pinError.message);
      return errorResponse("Nie udało się zapisać PIN-u warsztatu.", 500);
    }

    return jsonResponse({ ok: true, workshop_id: created.id }, 201);
  } catch (err) {
    console.error("create-workshop error:", err);
    return errorResponse("Błąd serwera. Spróbuj ponownie.", 500);
  }
});
