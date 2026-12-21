-- Disposable PostgreSQL fixture. Never execute against a live Supabase project.
create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;
create schema auth;
create schema storage;
grant usage on schema auth,storage to anon,authenticated,service_role;
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
create table public.workspaces(id uuid primary key);
create table public.workspace_members(workspace_id uuid,user_id uuid,role text,primary key(workspace_id,user_id));
create function public.is_member(ws uuid) returns boolean language sql stable security definer set search_path=public as $$
 select exists(select 1 from workspace_members where workspace_id=ws and user_id=auth.uid());
$$;
create function public.is_staff(ws uuid) returns boolean language sql stable security definer set search_path=public as $$
 select exists(select 1 from workspace_members where workspace_id=ws and user_id=auth.uid() and role in ('owner','admin','member'));
$$;
revoke execute on function public.is_member(uuid),public.is_staff(uuid) from public,anon;
grant execute on function public.is_member(uuid),public.is_staff(uuid) to authenticated;
create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
create table storage.objects(id uuid primary key default gen_random_uuid(),bucket_id text,name text,metadata jsonb,unique(bucket_id,name));
alter table storage.objects enable row level security;
grant select,insert,update,delete on storage.objects to authenticated,anon,service_role;
-- Deliberately broad policy verifies that restrictive CRM policies remain effective.
create policy broad_fixture_storage on storage.objects for all to authenticated using(true) with check(true);
create table public.content_posts (
 id uuid primary key default gen_random_uuid(),workspace_id uuid not null references workspaces(id),
 client text not null,platform text not null,caption text not null,media_url text,
 scheduled_at timestamptz not null,status text not null
);
alter table public.content_posts enable row level security;
grant select,insert,update,delete on public.content_posts to authenticated,service_role;
create policy post_reads on public.content_posts for select to authenticated using(public.is_member(workspace_id));
create policy post_writes on public.content_posts for all to authenticated using(public.is_staff(workspace_id)) with check(public.is_staff(workspace_id));
insert into public.workspaces values('10000000-0000-0000-0000-000000000001'),('10000000-0000-0000-0000-000000000002');
insert into public.workspace_members values
 ('10000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-000000000001','owner'),
 ('10000000-0000-0000-0000-000000000002','20000000-0000-0000-0000-000000000002','owner'),
 ('10000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-000000000003','client');
create function public.test_assert(ok boolean,message text) returns void language plpgsql as $$ begin if ok is distinct from true then raise exception 'TEST FAILED: %',message; end if; end $$;
