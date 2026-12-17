alter table public.clips add column if not exists engine text not null default 'ffmpeg', add column if not exists template text;
