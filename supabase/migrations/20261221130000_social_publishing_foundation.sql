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
