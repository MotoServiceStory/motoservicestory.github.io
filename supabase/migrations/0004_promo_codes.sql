-- 0004_promo_codes.sql — kody testera: Premium na rok za darmo (2026-12-28)
-- Kuba rozdaje 5 jednorazowych kodów MSS-TESTER-XXXXXX testerom.
-- Kod aktywuje wyłącznie Edge Function redeem-promo (service_role)
-- przez RPC redeem_promo_code — jedna transakcja, blokada wiersza kodu
-- i profilu, więc wyścig dwóch osób nie da dwóch Premium z jednego kodu.
-- Ślad użycia: promo_codes.used_by/used_at (NIE subscriptions — tamten
-- wiersz oznacza płatność Stripe i monitoring zgłasza go jako sprzedaż).
-- Idempotentna, nie kasuje danych. Same kody NIE są w repo — wstawiane
-- osobno przy wdrożeniu, lista u Kuby.

begin;

create table if not exists public.promo_codes (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  plan text not null default 'premium',
  duration_days integer not null default 365 check (duration_days > 0),
  max_uses integer not null default 1 check (max_uses > 0),
  uses integer not null default 0 check (uses >= 0),
  used_by uuid,
  used_at timestamptz,
  note text,
  created_at timestamptz not null default now()
);

-- Brak polityk = dostęp tylko service_role (Edge Function).
alter table public.promo_codes enable row level security;
revoke all on table public.promo_codes from public, anon, authenticated;

-- Aktywacja kodu. Zwraca jsonb:
--   {status:'ok', expires_at} | {status:'invalid'} | {status:'used'}
--   | {status:'lifetime'} | {status:'no_profile'}
-- Free/po wygaśnięciu: Premium 365 dni od dziś. Aktywne Premium roczne:
-- +365 dni od obecnego końca. Lifetime: odmowa, kod zostaje nietknięty.
create or replace function public.redeem_promo_code(
  p_user_id uuid,
  p_code text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_promo public.promo_codes%rowtype;
  v_plan text;
  v_expires date;
  v_base date;
  v_new_expires date;
begin
  -- Blokada profilu serializuje równoległe aktywacje tego konta.
  select plan, subscription_expires_at
    into v_plan, v_expires
    from public.profiles
   where id = p_user_id
     for update;
  if not found then
    return jsonb_build_object('status', 'no_profile');
  end if;

  if v_plan = 'premium' and v_expires is null then
    return jsonb_build_object('status', 'lifetime');
  end if;

  -- Blokada wiersza kodu: drugi równoległy redeem poczeka i zobaczy uses=1.
  select * into v_promo
    from public.promo_codes
   where code = upper(btrim(p_code))
     for update;
  if not found then
    return jsonb_build_object('status', 'invalid');
  end if;
  if v_promo.uses >= v_promo.max_uses then
    return jsonb_build_object('status', 'used');
  end if;

  v_base := case
    when v_plan = 'premium' and v_expires is not null
         and v_expires >= current_date
    then v_expires
    else current_date
  end;
  v_new_expires := v_base + v_promo.duration_days;

  update public.promo_codes
     set uses = uses + 1,
         used_by = p_user_id,
         used_at = now()
   where id = v_promo.id;

  update public.profiles
     set plan = 'premium',
         subscription_expires_at = v_new_expires
   where id = p_user_id;

  return jsonb_build_object(
    'status', 'ok',
    'expires_at', v_new_expires,
    'duration_days', v_promo.duration_days
  );
end;
$$;

revoke all on function public.redeem_promo_code(uuid, text)
  from public, anon, authenticated;
grant execute on function public.redeem_promo_code(uuid, text)
  to service_role;

commit;
