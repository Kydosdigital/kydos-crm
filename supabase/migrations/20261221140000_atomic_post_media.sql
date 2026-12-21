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
