-- Publishing destinations are independent of editorial approval.
alter table public.content_posts add constraint content_posts_workspace_id_unique unique(workspace_id,id);
create table public.social_accounts (
 id uuid primary key default gen_random_uuid(),
 workspace_id uuid not null references public.workspaces(id) on delete cascade,
 platform text not null,
 external_id text not null,
 display_name text not null,
 connection_status text not null default 'disconnected' check(connection_status in ('disconnected','connected','expired','error')),
 created_at timestamptz not null default now(),
 unique(workspace_id,id), unique(workspace_id,platform,external_id)
);
alter table public.media_assets add constraint media_assets_workspace_id_unique unique(workspace_id,id);
create table public.post_media (
 workspace_id uuid not null,
 post_id uuid not null,
 asset_id uuid not null,
 position integer not null default 0 check(position>=0),
 primary key(post_id,asset_id),
 foreign key(workspace_id,post_id) references public.content_posts(workspace_id,id) on delete cascade,
 foreign key(workspace_id,asset_id) references public.media_assets(workspace_id,id) on delete restrict
);
create table public.post_destinations (
 id uuid primary key default gen_random_uuid(),
 workspace_id uuid not null,
 post_id uuid not null,
 account_id uuid not null,
 caption_override text,
 status text not null default 'draft' check(status in ('draft','queued','publishing','published','failed','cancelled','unknown')),
 provider_post_id text,
 unique(workspace_id,id),unique(post_id,account_id),
 foreign key(workspace_id,post_id) references public.content_posts(workspace_id,id) on delete cascade,
 foreign key(workspace_id,account_id) references public.social_accounts(workspace_id,id) on delete restrict
);
create table public.publishing_jobs (
 id uuid primary key default gen_random_uuid(),
 workspace_id uuid not null,
 destination_id uuid not null,
 run_at timestamptz not null,
 status text not null default 'queued' check(status in ('queued','running','succeeded','failed','cancelled','unknown')),
 attempts integer not null default 0 check(attempts>=0),
 last_error text,
 unique(destination_id),
 foreign key(workspace_id,destination_id) references public.post_destinations(workspace_id,id) on delete cascade
);
create index publishing_jobs_due on public.publishing_jobs(run_at) where status='queued';
do $$ declare t text; begin
 foreach t in array array['social_accounts','post_media','post_destinations','publishing_jobs'] loop
 execute format('alter table public.%I enable row level security',t);
 execute format('revoke all on public.%I from anon, authenticated',t);
 execute format('grant select on public.%I to authenticated',t);
 execute format('create policy workspace_read on public.%I for select to authenticated using (public.is_staff(workspace_id))',t);
 end loop;
 grant insert,update,delete on public.post_media to authenticated;
 create policy staff_attach on public.post_media for all to authenticated using(public.is_staff(workspace_id)) with check(public.is_staff(workspace_id));
end $$;
-- Accounts, destinations and jobs are server-managed. No publishing worker is enabled by this migration.

-- Meta account connection is separate from the global legacy inbox token.
-- This draft enforces one workspace per provider destination to prevent accidental
-- cross-client connection. Historical posts are not removed on disconnect.
alter table public.social_accounts add constraint social_accounts_provider_unique unique(platform,external_id);
create table public.meta_connect_sessions (
 id uuid primary key default gen_random_uuid(),
 workspace_id uuid not null references public.workspaces(id) on delete cascade,
 user_id uuid not null,
 state_hash text not null unique,
 status text not null default 'pending' check(status in ('pending','exchanging','ready','completed','failed')),
 expires_at timestamptz not null default now()+interval '10 minutes',
 created_at timestamptz not null default now(),
 provider_user_id text,
 unique(workspace_id,id)
);
create table public.meta_connect_candidates (
 id uuid primary key default gen_random_uuid(),
 workspace_id uuid not null,
 session_id uuid not null,
 platform text not null check(platform in ('facebook','instagram')),
 external_id text not null,
 provider_page_id text not null,
 display_name text not null,
 encrypted_token text not null,
 foreign key(workspace_id,session_id) references public.meta_connect_sessions(workspace_id,id) on delete cascade,
 unique(session_id,platform,external_id)
);
create table public.social_account_credentials (
 account_id uuid primary key,
 workspace_id uuid not null,
 encrypted_token text,
 provider_page_id text not null,
 provider_user_id text not null,
 connected_by uuid not null,
 updated_at timestamptz not null default now(),
 foreign key(workspace_id,account_id) references public.social_accounts(workspace_id,id) on delete cascade
);
do $$ declare t text; begin
 foreach t in array array['meta_connect_sessions','meta_connect_candidates','social_account_credentials'] loop
 execute format('alter table public.%I enable row level security',t);
 execute format('revoke all on public.%I from public,anon,authenticated',t);
 execute format('grant select,insert,update,delete on public.%I to service_role',t);
 end loop;
end $$;
grant select,insert,update,delete on public.social_accounts to service_role;

-- Atomic selection and credentials write. Only the trusted service role can
-- invoke this, and membership is rechecked inside the transaction.
create function public.meta_connect_complete(p_workspace uuid,p_user uuid,p_session uuid,p_candidates uuid[])
returns integer language plpgsql security invoker set search_path='' as $$
declare s public.meta_connect_sessions%rowtype; c public.meta_connect_candidates%rowtype; account uuid; n integer:=0;
begin
 if not exists(select 1 from public.workspace_members where workspace_id=p_workspace and user_id=p_user and role in ('owner','admin')) then raise exception 'Forbidden'; end if;
 if coalesce(cardinality(p_candidates),0) not between 1 and 20 then raise exception 'Invalid selection'; end if;
 select * into s from public.meta_connect_sessions where id=p_session and workspace_id=p_workspace and user_id=p_user and status='ready' and expires_at>now() for update;
 if not found or s.provider_user_id is null then raise exception 'Connection expired'; end if;
 if (select count(*) from public.meta_connect_candidates where session_id=s.id and workspace_id=p_workspace and id=any(p_candidates))<>cardinality(p_candidates) then raise exception 'Invalid selection'; end if;
 for c in select * from public.meta_connect_candidates where session_id=s.id and workspace_id=p_workspace and id=any(p_candidates) order by platform,external_id loop
  insert into public.social_accounts(workspace_id,platform,external_id,display_name,connection_status)
   values(p_workspace,c.platform,c.external_id,c.display_name,'connected')
   on conflict(platform,external_id) do update set display_name=excluded.display_name,connection_status='connected'
   where public.social_accounts.workspace_id=p_workspace returning id into account;
  if account is null then raise exception 'Destination already belongs to another workspace'; end if;
  insert into public.social_account_credentials(account_id,workspace_id,encrypted_token,provider_page_id,provider_user_id,connected_by)
   values(account,p_workspace,c.encrypted_token,c.provider_page_id,s.provider_user_id,p_user)
   on conflict(account_id) do update set encrypted_token=excluded.encrypted_token,provider_page_id=excluded.provider_page_id,
    provider_user_id=excluded.provider_user_id,connected_by=excluded.connected_by,updated_at=now()
    where public.social_account_credentials.workspace_id=p_workspace;
  if not found then raise exception 'Credential workspace mismatch'; end if;
  n:=n+1;
 end loop;
 update public.meta_connect_sessions set status='completed' where id=s.id;
 delete from public.meta_connect_candidates where session_id=s.id and workspace_id=p_workspace;
 return n;
end $$;
create function public.meta_disconnect_account(p_workspace uuid,p_user uuid,p_account uuid)
returns boolean language plpgsql security invoker set search_path='' as $$
begin
 if not exists(select 1 from public.workspace_members where workspace_id=p_workspace and user_id=p_user and role in ('owner','admin')) then raise exception 'Forbidden'; end if;
 update public.social_accounts set connection_status='disconnected' where workspace_id=p_workspace and id=p_account and platform in ('facebook','instagram');
 if not found then return false; end if;
 update public.social_account_credentials set encrypted_token=null where workspace_id=p_workspace and account_id=p_account;
 update public.publishing_jobs j set status=case when j.status='running' then 'unknown' else 'cancelled' end where j.workspace_id=p_workspace and j.status in ('queued','running') and exists(select 1 from public.post_destinations d where d.workspace_id=p_workspace and d.id=j.destination_id and d.account_id=p_account);
 update public.post_destinations set status=case when status='publishing' then 'unknown' else 'cancelled' end where workspace_id=p_workspace and account_id=p_account and status in ('draft','queued','publishing');
 return true;
end $$;
revoke all on function public.meta_connect_complete(uuid,uuid,uuid,uuid[]),public.meta_disconnect_account(uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.meta_connect_complete(uuid,uuid,uuid,uuid[]),public.meta_disconnect_account(uuid,uuid,uuid) to service_role;

-- Expired connection sessions cascade to their temporary encrypted candidates.
create function public.meta_prune_sessions(p_workspace uuid)
returns integer language plpgsql security invoker set search_path='' as $$
declare n integer;
begin
 delete from public.meta_connect_sessions where workspace_id=p_workspace and expires_at<=now();
 get diagnostics n=row_count;
 return n;
end $$;
create table public.meta_deletion_receipts (
 confirmation_code uuid primary key default gen_random_uuid(),
 request_hash text not null unique,
 completed_at timestamptz not null default now()
);
alter table public.meta_deletion_receipts enable row level security;
revoke all on public.meta_deletion_receipts from public,anon,authenticated;
grant select,insert on public.meta_deletion_receipts to service_role;
grant select,update on public.post_destinations,public.publishing_jobs to service_role;
-- Provider-signed deletion applies only to the dedicated publication integration.
-- User-authored CRM content remains, but Meta identifiers, credentials and queued
-- publication requests associated with the revoked account are removed/anonymised.
create function public.meta_delete_provider_user(p_provider_user text,p_issued_at timestamptz,p_request_hash text)
returns uuid language plpgsql security invoker set search_path='' as $$
declare receipt uuid; account record;
begin
 insert into public.meta_deletion_receipts(request_hash) values(p_request_hash)
 on conflict(request_hash) do nothing returning confirmation_code into receipt;
 if receipt is null then
  select confirmation_code into receipt from public.meta_deletion_receipts where request_hash=p_request_hash;
  return receipt;
 end if;
 delete from public.meta_connect_sessions where provider_user_id=p_provider_user and created_at<=p_issued_at;
 for account in
  select a.id,a.workspace_id from public.social_accounts a
  join public.social_account_credentials c on c.account_id=a.id and c.workspace_id=a.workspace_id
  where c.provider_user_id=p_provider_user and c.updated_at<=p_issued_at and a.platform in ('facebook','instagram')
  order by a.id for update of a,c
 loop
  update public.publishing_jobs j set status=case when j.status='running' then 'unknown' else 'cancelled' end
  where j.workspace_id=account.workspace_id and j.status in ('queued','running')
   and exists(select 1 from public.post_destinations d where d.workspace_id=j.workspace_id and d.id=j.destination_id and d.account_id=account.id);
  update public.post_destinations set status=case when status='publishing' then 'unknown' when status in ('draft','queued') then 'cancelled' else status end,
   provider_post_id=null where workspace_id=account.workspace_id and account_id=account.id;
  update public.social_accounts set connection_status='disconnected',external_id='deleted:'||id::text,display_name='Removed Meta account'
   where workspace_id=account.workspace_id and id=account.id;
  delete from public.social_account_credentials where workspace_id=account.workspace_id and account_id=account.id;
 end loop;
 return receipt;
end $$;
revoke all on function public.meta_prune_sessions(uuid),public.meta_delete_provider_user(text,timestamptz,text) from public,anon,authenticated;
grant execute on function public.meta_prune_sessions(uuid),public.meta_delete_provider_user(text,timestamptz,text) to service_role;
