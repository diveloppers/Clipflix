alter table public.clips add column if not exists plan jsonb, add column if not exists raw_path text, add column if not exists render_version int not null default 1, add column if not exists edited_at timestamptz;
alter table public.settings add column if not exists overlay_defaults jsonb not null default '{}'::jsonb;
