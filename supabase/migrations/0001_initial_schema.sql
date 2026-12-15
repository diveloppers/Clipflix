create extension if not exists pgcrypto;

create table public.projects (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  title text,
  source_type text not null check (source_type in ('youtube','upload')),
  source_url text,
  clip_length text not null default '30-60',
  status text not null default 'queued' check (status in ('queued','downloading','transcribing','analyzing','rendering','done','failed')),
  duration_seconds numeric,
  error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.jobs (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  type text not null default 'process_video',
  status text not null default 'queued' check (status in ('queued','running','done','failed')),
  progress int not null default 0 check (progress between 0 and 100),
  stage text,
  attempts int not null default 0,
  error text,
  locked_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.transcripts (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null unique references public.projects(id) on delete cascade,
  language text,
  words jsonb not null default '[]'::jsonb,
  full_text text,
  created_at timestamptz not null default now()
);

create table public.clips (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  start_seconds numeric not null,
  end_seconds numeric not null,
  score int check (score between 0 and 100),
  title text,
  hook text,
  reason text,
  status text not null default 'pending' check (status in ('pending','rendering','ready','failed')),
  output_path text,
  created_at timestamptz not null default now()
);

create table public.ai_logs (
  id uuid primary key default gen_random_uuid(),
  project_id uuid references public.projects(id) on delete cascade,
  model text,
  prompt_tokens int,
  completion_tokens int,
  latency_ms int,
  success boolean,
  error text,
  created_at timestamptz not null default now()
);

create table public.settings (
  user_id uuid primary key default auth.uid() references auth.users(id) on delete cascade,
  model_chain jsonb not null default '["deepseek/deepseek-chat-v3-0324:free","deepseek/deepseek-r1:free","meta-llama/llama-3.3-70b-instruct:free","qwen/qwen-2.5-72b-instruct:free"]'::jsonb,
  caption_style jsonb not null default '{"font":"Montserrat","color":"#FFFFFF","highlight":"#FFD400"}'::jsonb
);

create index on public.projects(user_id, created_at desc);
create index on public.jobs(status, created_at);
create index on public.jobs(project_id);
create index on public.clips(project_id, score desc);
create index on public.ai_logs(project_id);

create or replace function public.touch_updated_at() returns trigger language plpgsql
set search_path = '' as $$ begin new.updated_at = now(); return new; end $$;
create trigger projects_touch before update on public.projects for each row execute function public.touch_updated_at();
create trigger jobs_touch before update on public.jobs for each row execute function public.touch_updated_at();

alter table public.projects enable row level security;
alter table public.jobs enable row level security;
alter table public.transcripts enable row level security;
alter table public.clips enable row level security;
alter table public.ai_logs enable row level security;
alter table public.settings enable row level security;

create policy "own projects" on public.projects for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "own jobs" on public.jobs for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "own settings" on public.settings for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "own transcripts" on public.transcripts for select to authenticated
  using (exists (select 1 from public.projects p where p.id = project_id and p.user_id = (select auth.uid())));
create policy "own clips" on public.clips for select to authenticated
  using (exists (select 1 from public.projects p where p.id = project_id and p.user_id = (select auth.uid())));
create policy "own ai_logs" on public.ai_logs for select to authenticated
  using (exists (select 1 from public.projects p where p.id = project_id and p.user_id = (select auth.uid())));

alter publication supabase_realtime add table public.jobs, public.projects, public.clips;
