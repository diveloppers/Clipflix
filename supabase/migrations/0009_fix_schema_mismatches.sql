-- 0009_fix_schema_mismatches.sql
-- Idempotent schema repair: add every column referenced by inserts/updates in
-- the web app, API routes and pipeline that was not present in 0001-0008.
-- Safe to run multiple times.

-- projects
alter table public.projects
  add column if not exists storyboard jsonb,
  add column if not exists video_title text,
  add column if not exists channel text,
  add column if not exists thumbnail_url text,
  add column if not exists source_blob_url text,
  add column if not exists source_size bigint,
  add column if not exists source_width int,
  add column if not exists source_height int,
  add column if not exists ai_query text,
  add column if not exists summary text,
  add column if not exists chapters jsonb,
  add column if not exists topics jsonb,
  add column if not exists options jsonb not null default '{}'::jsonb,
  add column if not exists output_formats jsonb not null default '["9:16"]'::jsonb,
  add column if not exists duration_seconds numeric,
  add column if not exists quality text not null default '1080',
  add column if not exists error text;

-- jobs
alter table public.jobs
  add column if not exists timings jsonb not null default '{}'::jsonb,
  add column if not exists stage text,
  add column if not exists error text;

-- transcripts
alter table public.transcripts
  add column if not exists segments jsonb not null default '[]'::jsonb,
  add column if not exists language text,
  add column if not exists full_text text,
  add column if not exists words jsonb not null default '[]'::jsonb;

-- clips (story clips use start_sec/end_sec/duration/storage_path/blob_url/public_url/hook_text/virality_score)
alter table public.clips
  add column if not exists start_seconds numeric,
  add column if not exists end_seconds numeric,
  add column if not exists start_sec numeric,
  add column if not exists end_sec numeric,
  add column if not exists duration numeric,
  add column if not exists score int,
  add column if not exists virality_score int,
  add column if not exists title text,
  add column if not exists hook text,
  add column if not exists hook_text text,
  add column if not exists reason text,
  add column if not exists status text not null default 'pending',
  add column if not exists output_path text,
  add column if not exists storage_path text,
  add column if not exists blob_url text,
  add column if not exists public_url text,
  add column if not exists thumbnail_path text,
  add column if not exists thumbnail_url text,
  add column if not exists outputs jsonb not null default '{}'::jsonb,
  add column if not exists breakdown jsonb,
  add column if not exists post_copy jsonb,
  add column if not exists error text,
  add column if not exists kind text not null default 'clip';

-- ai_logs (story neuron logging and voiceover usage fields)
alter table public.ai_logs
  add column if not exists user_id uuid references auth.users(id) on delete cascade,
  add column if not exists provider text,
  add column if not exists input_tokens int,
  add column if not exists output_tokens int,
  add column if not exists raw jsonb,
  add column if not exists stage text,
  add column if not exists meta jsonb;
