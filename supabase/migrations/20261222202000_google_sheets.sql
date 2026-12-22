create table public.google_sheets_connections (
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  refresh_token_enc text not null,
  primary key (workspace_id, user_id)
);
alter table public.google_sheets_connections enable row level security;
revoke all on public.google_sheets_connections from public, anon, authenticated;
grant select, insert, update, delete on public.google_sheets_connections to service_role;

create function public.process_google_sheet_leads(p_workspace uuid, p_rows jsonb, p_write boolean)
returns table (sheet_row integer, result text)
language plpgsql
set search_path = ''
as $$
declare
  lead record;
begin
  if jsonb_typeof(p_rows) is distinct from 'array' or jsonb_array_length(p_rows) > 500 then
    raise exception 'Invalid lead batch';
  end if;

  if p_write then
    perform pg_advisory_xact_lock(hashtextextended(p_workspace::text, 508191));
  end if;

  for lead in
    select * from jsonb_to_recordset(p_rows) as r(
      row_number integer, first_name text, last_name text, email text, phone text, company text
    ) order by row_number
  loop
    sheet_row := lead.row_number;
    if exists (
      select 1 from public.contacts c
      where c.workspace_id = p_workspace
        and (lower(c.email) = lead.email or c.phone = lead.phone)
    ) then
      result := 'duplicate';
    elsif not p_write then
      result := 'new';
    else
      insert into public.contacts (
        workspace_id, first_name, last_name, email, phone, company, source, email_opt_out, sms_opt_out
      ) values (
        p_workspace, lead.first_name, lead.last_name, lead.email, lead.phone, lead.company, 'google-sheets', true, true
      ) on conflict do nothing;
      result := case when found then 'imported' else 'duplicate' end;
    end if;
    return next;
  end loop;
end;
$$;

revoke all on function public.process_google_sheet_leads(uuid,jsonb,boolean) from public, anon, authenticated;
grant execute on function public.process_google_sheet_leads(uuid,jsonb,boolean) to service_role;
