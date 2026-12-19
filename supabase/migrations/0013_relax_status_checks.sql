-- Relax project/job/clip status checks to a safe slug pattern.
-- Applied in Supabase already; kept here for a fresh environment.
alter table public.projects drop constraint if exists projects_status_check;
alter table public.projects add constraint projects_status_check check (status ~ '^[a-z][a-z0-9_]{1,39}$');
alter table public.projects drop constraint if exists projects_source_type_check;
alter table public.projects add constraint projects_source_type_check check (source_type ~ '^[a-z][a-z0-9_]{1,39}$');
alter table public.jobs drop constraint if exists jobs_status_check;
alter table public.jobs add constraint jobs_status_check check (status ~ '^[a-z][a-z0-9_]{1,39}$');
alter table public.clips drop constraint if exists clips_status_check;
alter table public.clips add constraint clips_status_check check (status ~ '^[a-z][a-z0-9_]{1,39}$');
