-- 0013_workshop_tax_id.sql — NIP firmy warsztatu (2026-12-31)
--
-- Zakładka dla Warsztatów: przy zakładaniu warsztatu wymagany jest
-- NIP firmy. Walidacja formatu i sumy kontrolnej w aplikacji i w
-- Edge Function create-workshop, a tu dodatkowo ograniczenie w bazie,
-- żeby bezpośredni update profilu (RLS: tylko właściciel) też nie
-- przyjął błędnego NIP. Bez płatnych baz i bez weryfikacji w rejestrach.
--
-- Prywatność (RODO): NIP jest niepubliczny. Widzi go wyłącznie
-- właściciel warsztatu (istniejące polityki workshops_select_own /
-- workshops_update_own). W historii pojazdu i publicznym widoku po QR
-- pokazuje się tylko nazwa warsztatu, nigdy NIP. Cel: identyfikacja
-- warsztatu, podstawa: umowa/usługa, przechowywanie do usunięcia konta.
--
-- Istniejący warsztat bez NIP działa dalej (kalendarz, klienci, wpisy);
-- aplikacja prosi właściciela o uzupełnienie NIP w „Mój warsztat”.
-- Dlatego kolumna jest nullable — obowiązek wymusza zakładanie
-- warsztatu (create-workshop), nie baza na starych wierszach.
--
-- Wycofanie: ukryć pole NIP we frontendzie; kolumna może zostać.

begin;

alter table public.workshops
  add column if not exists tax_id text;

alter table public.workshops
  drop constraint if exists workshops_tax_id_check;
alter table public.workshops
  add constraint workshops_tax_id_check check (
    tax_id is null or (
      tax_id ~ '^[0-9]{10}$'
      and (
        (6 * substr(tax_id, 1, 1)::int + 5 * substr(tax_id, 2, 1)::int
         + 7 * substr(tax_id, 3, 1)::int + 2 * substr(tax_id, 4, 1)::int
         + 3 * substr(tax_id, 5, 1)::int + 4 * substr(tax_id, 6, 1)::int
         + 5 * substr(tax_id, 7, 1)::int + 6 * substr(tax_id, 8, 1)::int
         + 7 * substr(tax_id, 9, 1)::int) % 11
      ) = substr(tax_id, 10, 1)::int
    )
  );

comment on column public.workshops.tax_id is
  'NIP firmy warsztatu (10 cyfr, suma kontrolna). Wymagany przy zakładaniu warsztatu, niepubliczny: widzi go tylko właściciel warsztatu (RLS), w historii pojazdu pokazuje się tylko nazwa warsztatu.';

commit;
