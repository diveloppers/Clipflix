insert into storage.buckets (id, name, public, file_size_limit) values ('sources','sources',false,52428800) on conflict (id) do nothing;
create policy "sources read own" on storage.objects for select to authenticated using (bucket_id='sources' and (storage.foldername(name))[1]=(select auth.uid())::text);
create policy "sources insert own" on storage.objects for insert to authenticated with check (bucket_id='sources' and (storage.foldername(name))[1]=(select auth.uid())::text);
create policy "sources update own" on storage.objects for update to authenticated using (bucket_id='sources' and (storage.foldername(name))[1]=(select auth.uid())::text);
create policy "sources delete own" on storage.objects for delete to authenticated using (bucket_id='sources' and (storage.foldername(name))[1]=(select auth.uid())::text);
alter table public.projects add column if not exists source_parts jsonb;
alter table public.projects add column if not exists keep_source boolean not null default true;
