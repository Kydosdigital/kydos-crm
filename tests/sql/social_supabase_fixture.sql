-- Only for a newly started, local Supabase stack. Real Auth and Storage are used.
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
create table public.content_posts (
 id uuid primary key default gen_random_uuid(),workspace_id uuid not null references workspaces(id),
 client text not null,platform text not null,caption text not null,media_url text,
 scheduled_at timestamptz not null,status text not null
);
alter table public.content_posts enable row level security;
grant select,insert,update,delete on public.content_posts to authenticated,service_role;
create policy post_reads on public.content_posts for select to authenticated using(public.is_member(workspace_id));
create policy post_writes on public.content_posts for all to authenticated using(public.is_staff(workspace_id)) with check(public.is_staff(workspace_id));

grant select,insert,update,delete on public.workspaces,public.workspace_members to service_role;
grant select on public.workspaces,public.workspace_members to authenticated;
alter table public.workspaces enable row level security;
alter table public.workspace_members enable row level security;
create policy fixture_workspace_read on public.workspaces for select to authenticated using(public.is_member(id));
create policy fixture_members_read on public.workspace_members for select to authenticated using(user_id=auth.uid());
