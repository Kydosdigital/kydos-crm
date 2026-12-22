-- Owner and admin alerts are durable even if no email sender is configured.
create table public.workspace_notifications(
 id uuid primary key default gen_random_uuid(),workspace_id uuid not null references public.workspaces(id) on delete cascade,
 subject text not null,body text not null,created_at timestamptz not null default now(),reviewed_at timestamptz,
 email_status text not null default 'not_configured' check(email_status in ('pending','not_configured','sent','failed'))
);
create index workspace_notifications_unreviewed on public.workspace_notifications(workspace_id,created_at desc) where reviewed_at is null;
alter table public.workspace_notifications enable row level security;
revoke all on public.workspace_notifications from public,anon,authenticated;
grant select,insert,update on public.workspace_notifications to service_role;
