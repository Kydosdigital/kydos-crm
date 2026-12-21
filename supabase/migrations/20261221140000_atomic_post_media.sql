create function public.create_post_with_media(p_workspace uuid,p_client text,p_platform text,p_caption text,p_media_url text,p_scheduled_at timestamptz,p_approval boolean,p_assets uuid[])
returns uuid language plpgsql security invoker set search_path = public as $$
declare new_id uuid;
begin
 if not public.is_staff(p_workspace) then raise exception 'Forbidden'; end if;
 if coalesce(cardinality(p_assets),0)>10 then raise exception 'Maximum 10 attachments'; end if;
 if exists(select 1 from unnest(p_assets) as a(id) where not exists(select 1 from public.media_assets m where m.id=a.id and m.workspace_id=p_workspace)) then raise exception 'Invalid media attachment'; end if;
 insert into public.content_posts(workspace_id,client,platform,caption,media_url,scheduled_at,status)
 values(p_workspace,p_client,p_platform,p_caption,p_media_url,p_scheduled_at,case when p_approval then 'awaiting_approval' else 'draft' end) returning id into new_id;
 insert into public.post_media(workspace_id,post_id,asset_id,position)
 select p_workspace,new_id,a.id,(a.pos-1)::integer from unnest(p_assets) with ordinality as a(id,pos);
 return new_id;
end $$;
revoke all on function public.create_post_with_media(uuid,text,text,text,text,timestamptz,boolean,uuid[]) from public,anon;
grant execute on function public.create_post_with_media(uuid,text,text,text,text,timestamptz,boolean,uuid[]) to authenticated;
