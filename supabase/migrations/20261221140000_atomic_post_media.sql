-- Draft migration: Media availability is derived from Storage, never browser claims.
-- The Storage schema is read-only here; object deletion must use the Storage API.
alter table public.media_assets add constraint media_assets_exact_path
 check (object_path = workspace_id::text || '/' || id::text);
alter table public.media_assets add constraint media_assets_allowed_mime
 check (mime_type in ('image/jpeg','image/png','image/webp','image/gif','video/mp4','video/quicktime','application/pdf'));

-- The original policy used an unqualified "name" in the subquery; that
-- resolves to media_assets.name, not storage.objects.name. Qualify the outer row.
drop policy crm_media_read on storage.objects;
drop policy crm_media_upload on storage.objects;
create policy crm_media_read on storage.objects for select to authenticated using (
 bucket_id = 'crm-media' and exists (
  select 1 from public.media_assets a
  where a.object_path = storage.objects.name and public.is_member(a.workspace_id)
 ));
create policy crm_media_upload on storage.objects for insert to authenticated with check (
 bucket_id = 'crm-media' and exists (
  select 1 from public.media_assets a
  where a.object_path = storage.objects.name and public.is_staff(a.workspace_id)
 ));

-- Restrictive policies prevent other permissive bucket policies from granting access.
create policy crm_media_insert_boundary on storage.objects as restrictive for insert to authenticated, anon
 with check (bucket_id <> 'crm-media' or exists (
  select 1 from public.media_assets a
  where a.object_path = storage.objects.name and public.is_staff(a.workspace_id)
 ));
create policy crm_media_read_boundary on storage.objects as restrictive for select to authenticated, anon
 using (bucket_id <> 'crm-media' or exists (
  select 1 from public.media_assets a
  where a.object_path = storage.objects.name and public.is_member(a.workspace_id)
 ));

-- No rows are ready until a storage object exists with matching size and MIME.
-- security_invoker preserves RLS on both underlying tables.
create view public.ready_media_assets with (security_invoker = true) as
 select a.* from public.media_assets a
 where exists (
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
