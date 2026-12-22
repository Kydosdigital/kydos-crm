create table public.google_workspace_connections (
  workspace_id uuid primary key references public.workspaces(id) on delete cascade,
  connection_id uuid not null unique default gen_random_uuid(),
  account_email text not null unique check (account_email = lower(account_email)),
  refresh_token_enc text not null,
  last_synced_at timestamptz not null default now(),
  last_attempt_at timestamptz,
  sync_until timestamptz,
  sync_page text,
  check ((sync_until is null) = (sync_page is null))
);

alter table public.google_workspace_connections enable row level security;
revoke all on public.google_workspace_connections from public, anon, authenticated;
grant select, insert, update, delete on public.google_workspace_connections to service_role;

alter table public.messages add column google_workspace_import boolean not null default false;
create policy "staff only for imported Gmail" on public.messages
  as restrictive for select to authenticated
  using (not google_workspace_import or public.is_staff(workspace_id));

-- An import started before a reconnect or disconnect must never write afterward.
create function public.import_google_workspace_message(
  p_workspace uuid, p_connection uuid, p_contact uuid, p_email text,
  p_provider_id text, p_subject text, p_body text, p_received_at timestamptz
) returns boolean
language plpgsql
set search_path = ''
as $$
begin
  perform 1 from public.google_workspace_connections
  where workspace_id = p_workspace and connection_id = p_connection
  for share;
  if not found then return false; end if;

  insert into public.messages (workspace_id, contact_id, channel, direction, subject, body, status, provider_id, created_at, google_workspace_import)
  select p_workspace, id, 'email', 'in', p_subject, p_body, 'received', p_provider_id, p_received_at, true
  from public.contacts
  where workspace_id = p_workspace and id = p_contact and lower(email) = p_email
  on conflict (workspace_id, provider_id) where provider_id is not null do nothing;
  return found;
end;
$$;

revoke all on function public.import_google_workspace_message(uuid, uuid, uuid, text, text, text, text, timestamptz)
from public, anon, authenticated;
grant execute on function public.import_google_workspace_message(uuid, uuid, uuid, text, text, text, text, timestamptz)
to service_role;
