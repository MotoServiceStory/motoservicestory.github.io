-- 0017_workshop_service_notes_documents.sql — porządek usługi (2026-12-31)
-- Ekran usługi jako kafle. Notatki: wiele osobnych notatek w kaflach,
-- każda ze zdjęciami tylko do tej notatki. Faktury/rachunki: osobna
-- lista dokumentów (zdjęcie aparatem albo plik). Wszystko wyłącznie
-- dla właściciela warsztatu (RLS + prywatny bucket z 0016).
-- Stare internal_notes i invoice_file_* zostają dla zgodności;
-- istniejące dane kopiujemy do nowych tabel raz, bez kasowania.
-- Wycofanie: ukryć nowe ekrany; tabele mogą zostać.

begin;

create table if not exists public.workshop_service_notes (
  id uuid primary key default gen_random_uuid(),
  service_id uuid not null references public.workshop_services(id) on delete cascade,
  workshop_id uuid not null references public.workshops(id) on delete cascade,
  title text check (title is null or char_length(trim(title)) between 1 and 120),
  body text not null check (char_length(trim(body)) between 1 and 4000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.workshop_service_note_photos (
  id uuid primary key default gen_random_uuid(),
  note_id uuid not null references public.workshop_service_notes(id) on delete cascade,
  service_id uuid not null references public.workshop_services(id) on delete cascade,
  workshop_id uuid not null references public.workshops(id) on delete cascade,
  storage_path text not null check (char_length(storage_path) <= 500),
  file_name text check (file_name is null or char_length(file_name) <= 200),
  mime_type text check (mime_type in ('image/jpeg','image/png','image/webp')),
  size_bytes integer check (size_bytes is null or size_bytes between 1 and 5242880),
  created_at timestamptz not null default now()
);

create table if not exists public.workshop_service_documents (
  id uuid primary key default gen_random_uuid(),
  service_id uuid not null references public.workshop_services(id) on delete cascade,
  workshop_id uuid not null references public.workshops(id) on delete cascade,
  storage_path text not null check (char_length(storage_path) <= 500),
  file_name text check (file_name is null or char_length(file_name) <= 200),
  mime_type text check (mime_type in ('image/jpeg','image/png','image/webp','application/pdf')),
  size_bytes integer check (size_bytes is null or size_bytes between 1 and 5242880),
  created_at timestamptz not null default now()
);

create index if not exists workshop_service_notes_service_idx
  on public.workshop_service_notes (service_id, created_at desc);
create index if not exists workshop_service_note_photos_note_idx
  on public.workshop_service_note_photos (note_id, created_at);
create index if not exists workshop_service_documents_service_idx
  on public.workshop_service_documents (service_id, created_at desc);
create unique index if not exists workshop_service_documents_path_uidx
  on public.workshop_service_documents (storage_path);

drop trigger if exists workshop_service_notes_updated_at
  on public.workshop_service_notes;
create trigger workshop_service_notes_updated_at
  before update on public.workshop_service_notes
  for each row execute function public.workshop_services_set_updated_at();

alter table public.workshop_service_notes enable row level security;
alter table public.workshop_service_note_photos enable row level security;
alter table public.workshop_service_documents enable row level security;

drop policy if exists workshop_service_notes_all_own
  on public.workshop_service_notes;
create policy workshop_service_notes_all_own
  on public.workshop_service_notes
  for all to authenticated
  using (exists (select 1 from public.workshops w
                 where w.id = workshop_service_notes.workshop_id
                   and w.owner_user_id = auth.uid()))
  with check (exists (
    select 1 from public.workshops w
    join public.workshop_services s on s.workshop_id = w.id
    where w.id = workshop_service_notes.workshop_id
      and s.id = workshop_service_notes.service_id
      and w.owner_user_id = auth.uid()));

drop policy if exists workshop_service_note_photos_all_own
  on public.workshop_service_note_photos;
create policy workshop_service_note_photos_all_own
  on public.workshop_service_note_photos
  for all to authenticated
  using (exists (select 1 from public.workshops w
                 where w.id = workshop_service_note_photos.workshop_id
                   and w.owner_user_id = auth.uid()))
  with check (exists (
    select 1 from public.workshops w
    join public.workshop_services s on s.workshop_id = w.id
    join public.workshop_service_notes n
      on n.workshop_id = w.id and n.service_id = s.id
    where w.id = workshop_service_note_photos.workshop_id
      and s.id = workshop_service_note_photos.service_id
      and n.id = workshop_service_note_photos.note_id
      and w.owner_user_id = auth.uid()));

drop policy if exists workshop_service_documents_all_own
  on public.workshop_service_documents;
create policy workshop_service_documents_all_own
  on public.workshop_service_documents
  for all to authenticated
  using (exists (select 1 from public.workshops w
                 where w.id = workshop_service_documents.workshop_id
                   and w.owner_user_id = auth.uid()))
  with check (exists (
    select 1 from public.workshops w
    join public.workshop_services s on s.workshop_id = w.id
    where w.id = workshop_service_documents.workshop_id
      and s.id = workshop_service_documents.service_id
      and w.owner_user_id = auth.uid()));

revoke all on table public.workshop_service_notes,
  public.workshop_service_note_photos,
  public.workshop_service_documents from public, anon, authenticated;
grant select, insert, update, delete on table public.workshop_service_notes,
  public.workshop_service_note_photos,
  public.workshop_service_documents to authenticated;

-- Jednorazowa kopia starych notatek do osobnych kafli. Warunek
-- not exists chroni przed dublem przy ponownym uruchomieniu migracji.
insert into public.workshop_service_notes
  (service_id, workshop_id, title, body, created_at, updated_at)
select s.id, s.workshop_id, 'Notatka', trim(s.internal_notes),
       s.created_at, s.updated_at
from public.workshop_services s
where nullif(trim(coalesce(s.internal_notes, '')), '') is not null
  and not exists (
    select 1 from public.workshop_service_notes n
    where n.service_id = s.id and n.body = trim(s.internal_notes));

-- Jednorazowa kopia starego podpiętego dokumentu do listy dokumentów.
insert into public.workshop_service_documents
  (service_id, workshop_id, storage_path, file_name, created_at)
select s.id, s.workshop_id, s.invoice_file_path, s.invoice_file_name,
       s.created_at
from public.workshop_services s
where s.invoice_file_path is not null
on conflict (storage_path) do nothing;

comment on table public.workshop_service_notes is
  'Osobne notatki mechanika do usługi, w kaflach. Tylko warsztat (RLS), nigdy do historii pojazdu.';
comment on table public.workshop_service_note_photos is
  'Zdjęcia przypisane do jednej notatki usługi. Prywatny bucket, tylko właściciel warsztatu.';
comment on table public.workshop_service_documents is
  'Faktury i rachunki usługi: zdjęcie aparatem albo plik. Tylko właściciel warsztatu.';

commit;
