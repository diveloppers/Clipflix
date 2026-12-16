-- Fix missing columns referenced by code (idempotent) and storage access.

-- clips: pipeline stores a public thumbnail URL; older schemas only had thumbnail_path.
alter table public.clips add column if not exists thumbnail_url text;
-- keep render/error details out of user-facing description fields
alter table public.clips add column if not exists error text;

-- projects: ensure thumbnail_url exists (added in 0004, but be safe/idempotent)
alter table public.projects add column if not exists thumbnail_url text;
alter table public.projects add column if not exists video_title text;
alter table public.projects add column if not exists channel text;
alter table public.projects add column if not exists source_blob_url text;
alter table public.projects add column if not exists source_size bigint;
alter table public.projects add column if not exists source_width int;
alter table public.projects add column if not exists source_height int;
alter table public.projects add column if not exists ai_query text;
alter table public.projects add column if not exists summary text;
alter table public.projects add column if not exists chapters jsonb;
alter table public.projects add column if not exists topics jsonb;
alter table public.projects add column if not exists options jsonb not null default '{}'::jsonb;
alter table public.projects add column if not exists output_formats jsonb not null default '["9:16"]'::jsonb;
alter table public.projects add column if not exists duration_seconds numeric;
alter table public.projects add column if not exists quality text not null default '1080';
alter table public.projects add column if not exists error text;

-- jobs: timings added in 0006, be safe
alter table public.jobs add column if not exists timings jsonb not null default '{}'::jsonb;
alter table public.jobs add column if not exists stage text;
alter table public.jobs add column if not exists error text;

-- transcripts: segments added in 0004, be safe
alter table public.transcripts add column if not exists segments jsonb not null default '[]'::jsonb;
alter table public.transcripts add column if not exists language text;
alter table public.transcripts add column if not exists full_text text;
alter table public.transcripts add column if not exists words jsonb not null default '[]'::jsonb;

-- clips: outputs/breakdown/post_copy/thumb columns referenced by code
alter table public.clips add column if not exists outputs jsonb not null default '{}'::jsonb;
alter table public.clips add column if not exists thumbnail_path text;
alter table public.clips add column if not exists breakdown jsonb;
alter table public.clips add column if not exists post_copy jsonb;
alter table public.clips add column if not exists output_path text;
alter table public.clips add column if not exists reason text;
alter table public.clips add column if not exists hook text;
alter table public.clips add column if not exists title text;
alter table public.clips add column if not exists score int;
alter table public.clips add column if not exists status text not null default 'pending';

-- Make clips bucket public so stored/public thumbnail URLs resolve.
-- (Read access to clip files is intended; writes remain restricted by storage policies.)
update storage.buckets set public = true where id = 'clips';

-- Ensure bucket exists (idempotent) with public access.
insert into storage.buckets (id, name, public, file_size_limit)
values ('clips', 'clips', true, 104857600)
on conflict (id) do update set public = excluded.public;
