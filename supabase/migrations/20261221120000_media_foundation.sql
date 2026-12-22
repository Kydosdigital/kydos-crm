-- Draft foundation; apply only after staging verification.
create table public.media_folders (
 id uuid primary key default gen_random_uuid(),
 workspace_id uuid not null references public.workspaces(id) on delete cascade,
 name text not null check (length(trim(name)) between 1 and 200),
 created_at timestamptz not null default now(),
 unique(workspace_id,id),
 unique(workspace_id,name)
);
create table public.media_assets (
 id uuid primary key default gen_random_uuid(),
 workspace_id uuid not null references public.workspaces(id) on delete cascade,
 folder_id uuid,
 name text not null check (length(trim(name)) between 1 and 255),
 object_path text not null unique,
 mime_type text not null,
 size_bytes bigint not null check (size_bytes > 0 and size_bytes <= 52428800),
 created_at timestamptz not null default now(),
 foreign key(workspace_id,folder_id) references public.media_folders(workspace_id,id),
 check (split_part(object_path,'/',1)=workspace_id::text)
);
alter table public.media_folders enable row level security;
alter table public.media_assets enable row level security;
grant select,insert,update,delete on public.media_folders to authenticated;
revoke all on public.media_assets from public, anon, authenticated;
grant select,insert on public.media_assets to authenticated;
grant update(name,folder_id) on public.media_assets to authenticated;
create policy media_folders_read on public.media_folders for select to authenticated using (public.is_member(workspace_id));
create policy media_folders_write on public.media_folders for all to authenticated using (public.is_staff(workspace_id)) with check (public.is_staff(workspace_id));
create policy media_assets_read on public.media_assets for select to authenticated using (public.is_member(workspace_id));
create policy media_assets_write on public.media_assets for all to authenticated using (public.is_staff(workspace_id)) with check (public.is_staff(workspace_id));
insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values ('crm-media','crm-media',false,52428800,array['image/jpeg','image/png','image/webp','image/gif','video/mp4','video/quicktime','application/pdf']);
create policy crm_media_read on storage.objects for select to authenticated using (
 bucket_id='crm-media' and exists(select 1 from public.media_assets a where a.object_path=name and public.is_member(a.workspace_id))
);
create policy crm_media_upload on storage.objects for insert to authenticated with check (
 bucket_id='crm-media' and exists(select 1 from public.media_assets a where a.object_path=name and public.is_staff(a.workspace_id))
);
-- Restrictive policies also protect against unrelated permissive storage policies.
create policy crm_media_no_direct_delete on storage.objects as restrictive for delete to authenticated, anon using (bucket_id <> 'crm-media');
create policy crm_media_no_direct_update on storage.objects as restrictive for update to authenticated, anon using (bucket_id <> 'crm-media') with check (bucket_id <> 'crm-media');
create index media_assets_workspace_folder_idx on public.media_assets(workspace_id,folder_id,created_at desc);
