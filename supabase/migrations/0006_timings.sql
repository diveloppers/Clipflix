alter table public.jobs add column if not exists timings jsonb not null default '{}'::jsonb;
