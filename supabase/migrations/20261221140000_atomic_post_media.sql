-- Draft migration: Media availability is derived from Storage, never browser claims.
-- The Storage schema is read-only here; object deletion must use the Storage API.
alter table public.media_assets add constraint media_assets_exact_path
 check (object_path = workspace_id::text || '/' || id::text);
alter table public.media_assets add constraint media_assets_allowed_mime
 check (mime_type in ('image/jpeg','image/png','image/webp','image/gif','video/mp4','video/quicktime','application/pdf'));

-- Reservation lifecycle is controlled by the service role, not the uploader.
alter table public.media_assets
 add column upload_state text not null default 'active' check (upload_state in ('active','quarantined')),
 add column cleanup_token uuid,
 add column cleanup_lease_until timestamptz,
 add column cleanup_checked_at timestamptz;
revoke insert,select on public.media_assets from authenticated;
grant select(id,workspace_id,folder_id,name,object_path,mime_type,size_bytes,created_at,upload_state) on public.media_assets to authenticated;
grant insert(id,workspace_id,folder_id,name,object_path,mime_type,size_bytes) on public.media_assets to authenticated;
grant select,update on public.media_assets to service_role;
grant select on public.post_media to service_role;
create index media_cleanup_candidates_idx on public.media_assets(workspace_id,cleanup_checked_at,created_at);
create index post_media_asset_idx on public.post_media(workspace_id,asset_id);

-- The original policy used an unqualified "name" in the subquery; that
-- resolves to media_assets.name, not storage.objects.name. Qualify the outer row.
drop policy crm_media_read on storage.objects;
drop policy crm_media_upload on storage.objects;
create policy crm_media_read on storage.objects for select to authenticated using (
 bucket_id = 'crm-media' and exists (
  select 1 from public.media_assets a
  where a.object_path = storage.objects.name and public.is_member(a.workspace_id) and a.upload_state = 'active'
 ));
create policy crm_media_upload on storage.objects for insert to authenticated with check (
 bucket_id = 'crm-media' and exists (
  select 1 from public.media_assets a
  where a.object_path = storage.objects.name and public.is_staff(a.workspace_id) and a.upload_state = 'active'
 ));

-- Restrictive policies prevent other permissive bucket policies from granting access.
create policy crm_media_insert_boundary on storage.objects as restrictive for insert to authenticated, anon
 with check (bucket_id <> 'crm-media' or exists (
  select 1 from public.media_assets a
  where a.object_path = storage.objects.name and public.is_staff(a.workspace_id) and a.upload_state = 'active'
 ));
create policy crm_media_read_boundary on storage.objects as restrictive for select to authenticated, anon
 using (bucket_id <> 'crm-media' or exists (
  select 1 from public.media_assets a
  where a.object_path = storage.objects.name and public.is_member(a.workspace_id) and a.upload_state = 'active'
 ));

-- No rows are ready until a storage object exists with matching size and MIME.
-- security_invoker preserves RLS on both underlying tables.
create view public.ready_media_assets with (security_invoker = true) as
 select a.id,a.workspace_id,a.folder_id,a.name,a.object_path,a.mime_type,a.size_bytes,a.created_at from public.media_assets a
 where a.upload_state = 'active' and exists (
  select 1 from storage.objects o
  where o.bucket_id = 'crm-media' and o.name = a.object_path
    and o.metadata->>'size' = a.size_bytes::text
    and lower(o.metadata->>'mimetype') = a.mime_type
 );
revoke all on public.ready_media_assets from public, anon, authenticated;
grant select on public.ready_media_assets to authenticated, service_role;

-- Also protect direct PostgREST inserts/updates, not only the planner RPC.
create function public.require_ready_post_media()
returns trigger language plpgsql security invoker set search_path = '' as $$
begin
 -- Share-lock the reservation so quarantine and attachment creation cannot race.
 perform 1 from public.media_assets a where a.id=new.asset_id and a.workspace_id=new.workspace_id for share;
 if not exists (
  select 1 from public.ready_media_assets m
  where m.id = new.asset_id and m.workspace_id = new.workspace_id
 ) then raise exception 'Invalid or incomplete media attachment'; end if;
 return new;
end $$;
revoke all on function public.require_ready_post_media() from public, anon, authenticated;
create trigger post_media_require_ready before insert or update of asset_id,workspace_id on public.post_media
 for each row execute function public.require_ready_post_media();

create function public.create_post_with_media(p_workspace uuid,p_client text,p_platform text,p_caption text,p_media_url text,p_scheduled_at timestamptz,p_approval boolean,p_assets uuid[])
returns uuid language plpgsql security invoker set search_path = public as $$
declare new_id uuid;
begin
 if not public.is_staff(p_workspace) then raise exception 'Forbidden'; end if;
 if coalesce(cardinality(p_assets),0)>10 then raise exception 'Maximum 10 attachments'; end if;
 if exists(select 1 from unnest(p_assets) as a(id) where not exists(select 1 from public.ready_media_assets m where m.id=a.id and m.workspace_id=p_workspace)) then raise exception 'Invalid or incomplete media attachment'; end if;
 insert into public.content_posts(workspace_id,client,platform,caption,media_url,scheduled_at,status)
 values(p_workspace,p_client,p_platform,p_caption,p_media_url,p_scheduled_at,case when p_approval then 'awaiting_approval' else 'draft' end) returning id into new_id;
 insert into public.post_media(workspace_id,post_id,asset_id,position)
 select p_workspace,new_id,a.id,(a.pos-1)::integer from unnest(p_assets) with ordinality as a(id,pos);
 return new_id;
end $$;
revoke all on function public.create_post_with_media(uuid,text,text,text,text,timestamptz,boolean,uuid[]) from public,anon;
grant execute on function public.create_post_with_media(uuid,text,text,text,text,timestamptz,boolean,uuid[]) to authenticated;

-- Cleanup is scoped to a specifically configured workspace. Keep the reservation
-- as a tombstone, including if no object exists, to detect late upload completion.
-- A valid late upload is restored, never removed. Unknown metadata is held.
create function public.media_cleanup_decision(p_workspace uuid,p_asset uuid)
returns text language sql stable security invoker set search_path='' as $$
 select case
  when exists(select 1 from public.post_media p where p.workspace_id=a.workspace_id and p.asset_id=a.id) then 'retain'
  when o.id is null then 'missing'
  when o.metadata->>'size' = a.size_bytes::text and lower(o.metadata->>'mimetype')=a.mime_type then 'retain'
  when coalesce(o.metadata->>'size','') ~ '^[1-9][0-9]*$'
   and lower(o.metadata->>'mimetype') in ('image/jpeg','image/png','image/webp','image/gif','video/mp4','video/quicktime','application/pdf')
   then 'remove'
  else 'hold'
 end
 from public.media_assets a left join storage.objects o on o.bucket_id='crm-media' and o.name=a.object_path
 where a.workspace_id=p_workspace and a.id=p_asset;
$$;
create function public.media_cleanup_preview(p_workspace uuid)
returns table(decision text,total bigint) language sql stable security invoker set search_path='' as $$
 select d.decision,count(*) from public.media_assets a
 cross join lateral (select public.media_cleanup_decision(a.workspace_id,a.id) as decision) d
 where a.workspace_id=p_workspace and a.created_at < now()-interval '24 hours'
 and (a.upload_state='quarantined' or d.decision <> 'retain')
 group by d.decision;
$$;
create function public.media_cleanup_claim(p_workspace uuid,p_limit integer default 10)
returns table(asset_id uuid,object_path text,token uuid) language plpgsql security invoker set search_path='' as $$
begin
 return query
 with candidates as (
  select a.id from public.media_assets a
  where a.workspace_id=p_workspace
   and a.created_at < now()-interval '24 hours'
   and (a.cleanup_lease_until is null or a.cleanup_lease_until < now())
   and (a.cleanup_checked_at is null or a.cleanup_checked_at < now()-interval '24 hours')
   and (a.upload_state='quarantined' or public.media_cleanup_decision(a.workspace_id,a.id) <> 'retain')
   and not exists(select 1 from public.post_media p where p.workspace_id=a.workspace_id and p.asset_id=a.id)
  order by a.cleanup_checked_at asc nulls first,a.created_at,a.id
  limit greatest(0,least(coalesce(p_limit,10),10)) for update of a skip locked
 )
 update public.media_assets a
 set upload_state='quarantined',cleanup_token=gen_random_uuid(),cleanup_lease_until=now()+interval '15 minutes'
 from candidates c where a.id=c.id and a.workspace_id=p_workspace
 returning a.id,a.object_path,a.cleanup_token;
end $$;
create function public.media_cleanup_inspect(p_workspace uuid,p_asset uuid,p_token uuid)
returns text language sql stable security invoker set search_path='' as $$
 select public.media_cleanup_decision(a.workspace_id,a.id) from public.media_assets a
 where a.workspace_id=p_workspace and a.id=p_asset and a.upload_state='quarantined'
 and a.cleanup_token=p_token and a.cleanup_lease_until>now();
$$;
create function public.media_cleanup_finish(p_workspace uuid,p_asset uuid,p_token uuid)
returns boolean language plpgsql security invoker set search_path='' as $$
declare d text;
begin
 select public.media_cleanup_decision(a.workspace_id,a.id) into d
 from public.media_assets a where a.workspace_id=p_workspace and a.id=p_asset
 and a.upload_state='quarantined' and a.cleanup_token=p_token and a.cleanup_lease_until>now()
 for update of a;
 if d is null then return false; end if;
 -- The Storage API may have returned success without removing the object.
 -- Leave the lease to expire and retry instead of falsely reporting completion.
 if d='remove' then return false; end if;
 update public.media_assets set upload_state=case when d='retain' then 'active' else 'quarantined' end,
 cleanup_token=null,cleanup_lease_until=null,cleanup_checked_at=now()
 where workspace_id=p_workspace and id=p_asset and cleanup_token=p_token;
 return found;
end $$;
revoke all on function public.media_cleanup_decision(uuid,uuid),public.media_cleanup_preview(uuid),public.media_cleanup_claim(uuid,integer),
 public.media_cleanup_inspect(uuid,uuid,uuid),public.media_cleanup_finish(uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.media_cleanup_decision(uuid,uuid),public.media_cleanup_preview(uuid),public.media_cleanup_claim(uuid,integer),
 public.media_cleanup_inspect(uuid,uuid,uuid),public.media_cleanup_finish(uuid,uuid,uuid) to service_role;

-- Pilot execution queue. No scheduler is activated by this migration.
alter table public.publishing_jobs
 add column claim_token uuid,
 add column claimed_at timestamptz,
 add column finished_at timestamptz,
 add column provider_container_id text;
grant select,insert,update on public.publishing_jobs,public.post_destinations to service_role;
grant select,update on public.content_posts to service_role;
grant select on public.post_media to service_role;

-- Prevent editorial/attachment modifications while a provider outcome is pending
-- or has been recorded. No mutation of the contents of an approved dispatch.
create function public.guard_dispatched_post()
returns trigger language plpgsql security invoker set search_path='' as $$
begin
 if exists(select 1 from public.post_destinations d where d.workspace_id=old.workspace_id and d.post_id=old.id) then
  if tg_op='DELETE' then raise exception 'Dispatched posts cannot be deleted'; end if;
  if current_user='service_role' and new.status='published' and
   (to_jsonb(new)-'status')=(to_jsonb(old)-'status') then return new; end if;
  if new is distinct from old then raise exception 'Dispatched posts cannot be edited'; end if;
 end if;
 if tg_op='DELETE' then return old; end if;
 return new;
end $$;
create trigger guard_dispatched_post before update or delete on public.content_posts for each row execute function public.guard_dispatched_post();
create function public.guard_dispatched_media()
returns trigger language plpgsql security invoker set search_path='' as $$
declare w uuid; p uuid;
begin
 if tg_op='UPDATE' and (new.workspace_id<>old.workspace_id or new.post_id<>old.post_id) then raise exception 'Cannot move attached media'; end if;
 if tg_op='DELETE' then w:=old.workspace_id;p:=old.post_id;else w:=new.workspace_id;p:=new.post_id;end if;
 perform 1 from public.content_posts where workspace_id=w and id=p for share;
 if exists(select 1 from public.post_destinations d where d.workspace_id=w and d.post_id=p) then raise exception 'Dispatched media cannot be changed'; end if;
 if tg_op='DELETE' then return old; end if;
 return new;
end $$;
create trigger guard_dispatched_media before insert or update or delete on public.post_media for each row execute function public.guard_dispatched_media();
revoke all on function public.guard_dispatched_post(),public.guard_dispatched_media() from public,anon,authenticated;

create function public.queue_meta_post(p_workspace uuid,p_user uuid,p_post uuid,p_accounts uuid[],p_immediate boolean)
returns integer language plpgsql security invoker set search_path='' as $$
declare p public.content_posts%rowtype; destination record; d uuid; n int:=0; media_count int; media_type text; ready_count int; due timestamptz;
begin
 if not exists(select 1 from public.workspace_members where workspace_id=p_workspace and user_id=p_user and role in ('owner','admin')) then raise exception 'Forbidden'; end if;
 if coalesce(cardinality(p_accounts),0) not between 1 and 10 then raise exception 'Invalid destinations'; end if;
 select * into p from public.content_posts where workspace_id=p_workspace and id=p_post and status='approved' for update;
 if not found then raise exception 'Post must be approved'; end if;
 if exists(select 1 from public.post_destinations where workspace_id=p_workspace and post_id=p_post) then raise exception 'Post already dispatched'; end if;
 if length(trim(p.caption)) not between 1 and 2200 or nullif(trim(p.media_url),'') is not null then raise exception 'Unsupported caption or external media link'; end if;
 select count(*),count(m.id),max(m.mime_type) into media_count,ready_count,media_type
 from public.post_media l left join public.ready_media_assets m on m.workspace_id=l.workspace_id and m.id=l.asset_id
 where l.workspace_id=p_workspace and l.post_id=p_post;
 if media_count>1 or media_count<>ready_count then raise exception 'Only one complete image is supported'; end if;
 due:=case when p_immediate then now() else p.scheduled_at end;
 if due<now()-interval '1 minute' or due>now()+interval '90 days' then raise exception 'Invalid publishing date'; end if;
 if (select count(*) from public.social_accounts a join public.social_account_credentials c on c.workspace_id=a.workspace_id and c.account_id=a.id
 where a.workspace_id=p_workspace and a.id=any(p_accounts) and a.platform in ('facebook','instagram') and a.connection_status='connected' and c.encrypted_token is not null)<>cardinality(p_accounts) then raise exception 'Invalid destinations'; end if;
 for destination in select id,platform from public.social_accounts where workspace_id=p_workspace and id=any(p_accounts) order by id loop
  if destination.platform='instagram' and (media_count<>1 or media_type<>'image/jpeg') then raise exception 'Instagram pilot requires one JPEG'; end if;
  if destination.platform='facebook' and media_count=1 and media_type not in ('image/jpeg','image/png') then raise exception 'Facebook pilot requires JPEG or PNG'; end if;
  insert into public.post_destinations(workspace_id,post_id,account_id,status) values(p_workspace,p_post,destination.id,'queued') returning id into d;
  insert into public.publishing_jobs(workspace_id,destination_id,run_at,status) values(p_workspace,d,due,'queued');
  n:=n+1;
 end loop;
 return n;
end $$;

-- Abandoned running attempts are ambiguous: never requeue them automatically.
create function public.claim_meta_publish(p_workspace uuid,p_post uuid default null)
returns table(job_id uuid,token uuid) language plpgsql security invoker set search_path='' as $$
declare r record; t uuid;
begin
 with stale as (
  update public.publishing_jobs j set status='unknown',last_error='Worker interrupted; verify provider before retry',finished_at=now(),claim_token=null
   where j.workspace_id=p_workspace and j.status='running' and j.claimed_at<now()-interval '15 minutes' returning j.destination_id
 )
 update public.post_destinations d set status='unknown' from stale s where d.workspace_id=p_workspace and d.id=s.destination_id and d.status='publishing';
 select j.id,j.destination_id into r from public.publishing_jobs j join public.post_destinations d on d.workspace_id=j.workspace_id and d.id=j.destination_id
 where j.workspace_id=p_workspace and j.status='queued' and j.run_at<=now() and d.status='queued'
 and (p_post is null or d.post_id=p_post) order by j.run_at,j.id limit 1 for update of j skip locked;
 if not found then return;end if;
 t:=gen_random_uuid();
 update public.publishing_jobs set status='running',claim_token=t,claimed_at=now(),attempts=attempts+1 where workspace_id=p_workspace and id=r.id;
 update public.post_destinations set status='publishing' where workspace_id=p_workspace and id=r.destination_id and status='queued';
 if not found then raise exception 'Destination was cancelled'; end if;
 return query select r.id,t;
end $$;

-- Only live claimed jobs can retrieve credentials. The caller must still verify
-- current status immediately before sending to the provider.
create function public.inspect_meta_publish(p_workspace uuid,p_job uuid,p_token uuid)
returns table(platform text,external_id text,encrypted_token text,caption text,object_path text,container_id text,attempts integer)
language sql stable security invoker set search_path='' as $$
 select a.platform,a.external_id,c.encrypted_token,p.caption,m.object_path,j.provider_container_id,j.attempts
 from public.publishing_jobs j
 join public.post_destinations d on d.workspace_id=j.workspace_id and d.id=j.destination_id and d.status='publishing'
 join public.content_posts p on p.workspace_id=d.workspace_id and p.id=d.post_id and p.status='approved'
 join public.social_accounts a on a.id=d.account_id and a.workspace_id=d.workspace_id and a.connection_status='connected'
 join public.social_account_credentials c on c.account_id=a.id and c.workspace_id=a.workspace_id and c.encrypted_token is not null
 left join public.post_media l on l.workspace_id=p.workspace_id and l.post_id=p.id
 left join public.ready_media_assets m on m.workspace_id=l.workspace_id and m.id=l.asset_id
 where j.workspace_id=p_workspace and j.id=p_job and j.claim_token=p_token and j.status='running'
 and j.claimed_at>now()-interval '15 minutes' and (l.asset_id is null or m.id is not null)
 and a.platform in ('facebook','instagram');
$$;
create function public.store_meta_container(p_workspace uuid,p_job uuid,p_token uuid,p_container text)
returns boolean language plpgsql security invoker set search_path='' as $$
begin
 if p_container!~'^[0-9]+$' then return false;end if;
 update public.publishing_jobs set provider_container_id=p_container where workspace_id=p_workspace and id=p_job and claim_token=p_token and status='running' and claimed_at>now()-interval '15 minutes' and provider_container_id is null;
 return found;
end $$;
create function public.finish_meta_publish(p_workspace uuid,p_job uuid,p_token uuid,p_status text,p_provider_id text default null)
returns boolean language plpgsql security invoker set search_path='' as $$
declare d uuid; p uuid; actual text;
begin
 if p_status not in ('succeeded','failed','unknown','waiting') or (p_status='succeeded' and (p_provider_id is null or p_provider_id!~'^[0-9_]+$')) then return false; end if;
 select j.destination_id into d from public.publishing_jobs j where j.workspace_id=p_workspace and j.id=p_job and j.claim_token=p_token and j.status='running' and j.claimed_at>now()-interval '15 minutes' for update;
 if not found then return false;end if;
 select post_id into p from public.post_destinations where workspace_id=p_workspace and id=d and status='publishing' for update;
 if not found then return false;end if;
 actual:=case p_status when 'waiting' then 'queued' else p_status end;
 if p_status='waiting' and not exists(select 1 from public.publishing_jobs where workspace_id=p_workspace and id=p_job and provider_container_id is not null and attempts<6) then actual:='failed';end if;
 update public.publishing_jobs set status=actual,claim_token=null,run_at=case when actual='queued' then now()+interval '1 minute' else run_at end,
 finished_at=case when actual='queued' then null else now() end,last_error=case actual when 'failed' then 'Provider preparation or validation failed' when 'unknown' then 'Provider outcome unknown; verify externally' else null end
 where workspace_id=p_workspace and id=p_job;
 update public.post_destinations set status=case actual when 'succeeded' then 'published' else actual end,
 provider_post_id=case when actual='succeeded' then p_provider_id else null end where workspace_id=p_workspace and id=d;
 if actual='succeeded' and not exists(select 1 from public.post_destinations where workspace_id=p_workspace and post_id=p and status<>'published') then
  update public.content_posts set status='published' where workspace_id=p_workspace and id=p and status='approved';
 end if;
 return true;
end $$;
create function public.cancel_meta_post(p_workspace uuid,p_user uuid,p_post uuid)
returns integer language plpgsql security invoker set search_path='' as $$
declare n integer;
begin
 if not exists(select 1 from public.workspace_members where workspace_id=p_workspace and user_id=p_user and role in ('owner','admin')) then raise exception 'Forbidden'; end if;
 with cancelled as (
  update public.publishing_jobs j set status='cancelled',finished_at=now() where j.workspace_id=p_workspace and j.status='queued'
  and exists(select 1 from public.post_destinations d where d.workspace_id=p_workspace and d.id=j.destination_id and d.post_id=p_post and d.status='queued')
  returning j.destination_id
 )
 update public.post_destinations d set status='cancelled' from cancelled c where d.workspace_id=p_workspace and d.id=c.destination_id and d.status='queued';
 get diagnostics n=row_count;return n;
end $$;
revoke all on function public.queue_meta_post(uuid,uuid,uuid,uuid[],boolean),public.claim_meta_publish(uuid,uuid),public.inspect_meta_publish(uuid,uuid,uuid),
 public.store_meta_container(uuid,uuid,uuid,text),public.finish_meta_publish(uuid,uuid,uuid,text,text),public.cancel_meta_post(uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.queue_meta_post(uuid,uuid,uuid,uuid[],boolean),public.claim_meta_publish(uuid,uuid),public.inspect_meta_publish(uuid,uuid,uuid),
 public.store_meta_container(uuid,uuid,uuid,text),public.finish_meta_publish(uuid,uuid,uuid,text,text),public.cancel_meta_post(uuid,uuid,uuid) to service_role;
