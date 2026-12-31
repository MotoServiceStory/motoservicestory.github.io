-- 0016_workshop_services.sql — usługa warsztatu (2026-12-31)
-- Motocykl wjechał na warsztat: zadania, notatki wewnętrzne, zdjęcia
-- przed/po, faktura/rachunek. Osobne tabele obok obecnej aplikacji.
-- Notatki i pliki widzi wyłącznie właściciel warsztatu (RLS + prywatny
-- bucket). Po zamknięciu usługi wpis trafia do historii pojazdu
-- istniejącą drogą add-workshop-entry; zdjęcia klient widzi tylko,
-- gdy mechanik włączy share_photos (signed URL z Edge Function).
-- Kwota/faktura opcjonalne — bez księgowości i bez KSeF na tym etapie.
-- Wycofanie: ukryć ekrany usługi; tabele/bucket mogą zostać.

begin;

create table if not exists public.workshop_services (
  id uuid primary key default gen_random_uuid(),
  workshop_id uuid not null references public.workshops(id) on delete cascade,
  client_id uuid not null references public.workshop_clients(id) on delete cascade,
  vehicle_code text check (vehicle_code is null or vehicle_code ~ '^MSS-[A-HJKMNP-Z2-9]{5}$'),
  received_date date not null default current_date,
  mileage integer check (mileage is null or mileage between 0 and 2000000),
  status text not null default 'accepted'
    check (status in ('accepted','in_progress','ready','picked_up')),
  internal_notes text check (internal_notes is null or char_length(internal_notes) <= 4000),
  share_photos boolean not null default false,
  invoice_kind text not null default 'none'
    check (invoice_kind in ('none','attached','own')),
  invoice_number text check (invoice_number is null or char_length(invoice_number) <= 80),
  invoice_items jsonb not null default '[]'::jsonb
    check (jsonb_typeof(invoice_items) = 'array' and jsonb_array_length(invoice_items) <= 50),
  invoice_total numeric(12,2) check (invoice_total is null or invoice_total >= 0),
  invoice_file_path text check (invoice_file_path is null or char_length(invoice_file_path) <= 500),
  invoice_file_name text check (invoice_file_name is null or char_length(invoice_file_name) <= 200),
  closed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.workshop_service_tasks (
  id uuid primary key default gen_random_uuid(),
  service_id uuid not null references public.workshop_services(id) on delete cascade,
  workshop_id uuid not null references public.workshops(id) on delete cascade,
  category text not null check (char_length(trim(category)) between 1 and 80),
  title text not null check (char_length(trim(title)) between 1 and 160),
  done boolean not null default false,
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.workshop_service_photos (
  id uuid primary key default gen_random_uuid(),
  service_id uuid not null references public.workshop_services(id) on delete cascade,
  workshop_id uuid not null references public.workshops(id) on delete cascade,
  kind text not null check (kind in ('before','after')),
  storage_path text not null check (char_length(storage_path) <= 500),
  file_name text check (file_name is null or char_length(file_name) <= 200),
  mime_type text check (mime_type in ('image/jpeg','image/png','image/webp')),
  size_bytes integer check (size_bytes is null or size_bytes between 1 and 5242880),
  created_at timestamptz not null default now()
);

create index if not exists workshop_services_client_idx
  on public.workshop_services (client_id, created_at desc);
create index if not exists workshop_services_workshop_idx
  on public.workshop_services (workshop_id, status, created_at desc);
create index if not exists workshop_service_tasks_service_idx
  on public.workshop_service_tasks (service_id, sort_order, created_at);
create index if not exists workshop_service_photos_service_idx
  on public.workshop_service_photos (service_id, kind, created_at);

create or replace function public.workshop_services_set_updated_at()
returns trigger language plpgsql set search_path = '' as $$
begin new.updated_at = now(); return new; end; $$;

drop trigger if exists workshop_services_updated_at on public.workshop_services;
create trigger workshop_services_updated_at before update on public.workshop_services
  for each row execute function public.workshop_services_set_updated_at();
drop trigger if exists workshop_service_tasks_updated_at on public.workshop_service_tasks;
create trigger workshop_service_tasks_updated_at before update on public.workshop_service_tasks
  for each row execute function public.workshop_services_set_updated_at();

-- RLS: wyłącznie właściciel warsztatu. Klient usługi musi należeć
-- do tego samego warsztatu (sprawdzane przy insert/update usługi).
alter table public.workshop_services enable row level security;
alter table public.workshop_service_tasks enable row level security;
alter table public.workshop_service_photos enable row level security;

drop policy if exists workshop_services_select_own on public.workshop_services;
create policy workshop_services_select_own on public.workshop_services
  for select to authenticated using (exists (
    select 1 from public.workshops w where w.id = workshop_id and w.owner_user_id = auth.uid()));
drop policy if exists workshop_services_insert_own on public.workshop_services;
create policy workshop_services_insert_own on public.workshop_services
  for insert to authenticated with check (exists (
    select 1 from public.workshops w
    join public.workshop_clients c on c.workshop_id = w.id
    where w.id = workshop_id and c.id = client_id and w.owner_user_id = auth.uid()));
drop policy if exists workshop_services_update_own on public.workshop_services;
create policy workshop_services_update_own on public.workshop_services
  for update to authenticated
  using (exists (select 1 from public.workshops w
                 where w.id = workshop_id and w.owner_user_id = auth.uid()))
  with check (exists (
    select 1 from public.workshops w
    join public.workshop_clients c on c.workshop_id = w.id
    where w.id = workshop_id and c.id = client_id and w.owner_user_id = auth.uid()));
drop policy if exists workshop_services_delete_own on public.workshop_services;
create policy workshop_services_delete_own on public.workshop_services
  for delete to authenticated using (exists (
    select 1 from public.workshops w where w.id = workshop_id and w.owner_user_id = auth.uid()));

drop policy if exists workshop_service_tasks_all_own on public.workshop_service_tasks;
create policy workshop_service_tasks_all_own on public.workshop_service_tasks
  for all to authenticated
  using (exists (select 1 from public.workshops w
                 where w.id = workshop_id and w.owner_user_id = auth.uid()))
  with check (exists (
    select 1 from public.workshops w
    join public.workshop_services s on s.workshop_id = w.id
    where w.id = workshop_id and s.id = service_id and w.owner_user_id = auth.uid()));

drop policy if exists workshop_service_photos_all_own on public.workshop_service_photos;
create policy workshop_service_photos_all_own on public.workshop_service_photos
  for all to authenticated
  using (exists (select 1 from public.workshops w
                 where w.id = workshop_id and w.owner_user_id = auth.uid()))
  with check (exists (
    select 1 from public.workshops w
    join public.workshop_services s on s.workshop_id = w.id
    where w.id = workshop_id and s.id = service_id and w.owner_user_id = auth.uid()));

revoke all on table public.workshop_services, public.workshop_service_tasks,
  public.workshop_service_photos from public, anon, authenticated;
grant select, insert, update, delete on table public.workshop_services,
  public.workshop_service_tasks, public.workshop_service_photos to authenticated;

-- Prywatny bucket zdjęć i faktur: 5 MB, zdjęcia + PDF.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('workshop-service-files', 'workshop-service-files', false, 5242880,
        array['image/jpeg','image/png','image/webp','application/pdf'])
on conflict (id) do update set public = false,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

-- Ścieżka: <owner_uid>/<workshop_id>/<service_id>/<plik>.
-- Tylko właściciel konta (pierwszy folder) ma dostęp do plików.
drop policy if exists "workshop service files owner select" on storage.objects;
create policy "workshop service files owner select" on storage.objects
  for select to authenticated using (
    bucket_id = 'workshop-service-files'
    and (storage.foldername(name))[1] = auth.uid()::text);
drop policy if exists "workshop service files owner insert" on storage.objects;
create policy "workshop service files owner insert" on storage.objects
  for insert to authenticated with check (
    bucket_id = 'workshop-service-files'
    and (storage.foldername(name))[1] = auth.uid()::text);
drop policy if exists "workshop service files owner update" on storage.objects;
create policy "workshop service files owner update" on storage.objects
  for update to authenticated
  using (bucket_id = 'workshop-service-files'
    and (storage.foldername(name))[1] = auth.uid()::text)
  with check (bucket_id = 'workshop-service-files'
    and (storage.foldername(name))[1] = auth.uid()::text);
drop policy if exists "workshop service files owner delete" on storage.objects;
create policy "workshop service files owner delete" on storage.objects
  for delete to authenticated using (
    bucket_id = 'workshop-service-files'
    and (storage.foldername(name))[1] = auth.uid()::text);

comment on table public.workshop_services is
  'Usługa warsztatu: pojazd przyjęty na warsztat, zadania, notatki wewnętrzne, zdjęcia, faktura. Widoczna wyłącznie dla właściciela warsztatu (RLS).';
comment on column public.workshop_services.internal_notes is
  'Notatki mechanika, tylko dla warsztatu. Nigdy nie trafiają do historii pojazdu.';
comment on column public.workshop_services.share_photos is
  'Czy po zamknięciu usługi klient widzi zdjęcia przed/po pod kodem pojazdu.';

commit;
