alter table public.settings
  add column if not exists groq_key text,
  add column if not exists openrouter_key text,
  add column if not exists max_clips int not null default 5;

alter table public.projects drop constraint if exists projects_source_type_check;
alter table public.projects add constraint projects_source_type_check check (source_type in ('youtube','upload','url'));

create policy "own clips write" on public.clips for insert to authenticated
  with check (exists (select 1 from public.projects p where p.id = project_id and p.user_id = (select auth.uid())));
create policy "own clips update" on public.clips for update to authenticated
  using (exists (select 1 from public.projects p where p.id = project_id and p.user_id = (select auth.uid())));
create policy "own clips delete" on public.clips for delete to authenticated
  using (exists (select 1 from public.projects p where p.id = project_id and p.user_id = (select auth.uid())));
create policy "own transcripts write" on public.transcripts for insert to authenticated
  with check (exists (select 1 from public.projects p where p.id = project_id and p.user_id = (select auth.uid())));
create policy "own transcripts update" on public.transcripts for update to authenticated
  using (exists (select 1 from public.projects p where p.id = project_id and p.user_id = (select auth.uid())));
create policy "own ai_logs write" on public.ai_logs for insert to authenticated
  with check (exists (select 1 from public.projects p where p.id = project_id and p.user_id = (select auth.uid())));

insert into storage.buckets (id, name, public, file_size_limit)
values ('clips', 'clips', false, 104857600)
on conflict (id) do nothing;

create policy "clips read own" on storage.objects for select to authenticated
  using (bucket_id = 'clips' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "clips insert own" on storage.objects for insert to authenticated
  with check (bucket_id = 'clips' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "clips update own" on storage.objects for update to authenticated
  using (bucket_id = 'clips' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "clips delete own" on storage.objects for delete to authenticated
  using (bucket_id = 'clips' and (storage.foldername(name))[1] = (select auth.uid())::text);
