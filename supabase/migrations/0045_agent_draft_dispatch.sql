-- Pending-only claim, fenced completion, and explicit uncertain outcome.
alter table public.agent_drafts drop constraint agent_drafts_status_check;
alter table public.agent_drafts add constraint agent_drafts_status_check check(status in ('pending','approved','rejected','sent','failed','sending','unknown'));
alter table public.agent_drafts add column dispatch_token uuid,add column dispatch_started_at timestamptz;
alter table public.agent_drafts add constraint agent_draft_dispatch_pair check(
  (status='sending' and dispatch_token is not null and dispatch_started_at is not null) or
  (status<>'sending' and dispatch_token is null and dispatch_started_at is null));
-- Staff actions use the server role after explicit workspace checks. Browser roles
-- cannot reopen or overwrite claimed/sent drafts to cause a duplicate dispatch.
revoke update,delete on public.agent_drafts from public,anon,authenticated;
grant select,insert,update,delete on public.agent_drafts to service_role;

create function public.claim_agent_draft(p_workspace uuid,p_draft uuid,p_auto boolean default false,p_edit boolean default false,p_subject text default null,p_body text default null)
returns setof public.agent_drafts language sql security definer set search_path=public,pg_temp as $$
  update public.agent_drafts d set status='sending',dispatch_token=gen_random_uuid(),dispatch_started_at=clock_timestamp(),
    subject=case when p_edit then p_subject else d.subject end,body=case when p_edit then p_body else d.body end
  where d.id=p_draft and d.workspace_id=p_workspace and d.status='pending'
    and exists(select 1 from public.contacts c where c.id=d.contact_id and c.workspace_id=d.workspace_id)
    and (not p_auto or (d.source='ai' and d.state is distinct from 'reply_waiting' and exists(select 1 from public.workspaces w where w.id=d.workspace_id and w.agent_mode='auto')))
    and (not p_edit or (p_body is not null and length(btrim(p_body)) between 1 and 20000 and length(coalesce(p_subject,''))<=250))
  returning d.*;
$$;
create function public.finish_agent_draft(p_workspace uuid,p_draft uuid,p_token uuid,p_result text)
returns boolean language plpgsql security definer set search_path=public,pg_temp as $$
declare n integer;
begin
  if p_result is null or p_result not in ('sent','failed','unknown') then raise exception 'Invalid draft outcome'; end if;
  update public.agent_drafts set status=p_result,dispatch_token=null,dispatch_started_at=null,decided_at=clock_timestamp(),
    error=case when p_result='unknown' then 'Provider outcome uncertain. Verify before creating a replacement.' when p_result='failed' then 'Dispatch blocked before provider call.' else null end
    where id=p_draft and workspace_id=p_workspace and status='sending' and dispatch_token=p_token;
  get diagnostics n=row_count;return n=1;
end $$;
create function public.quarantine_agent_drafts() returns integer
language sql security definer set search_path=public,pg_temp as $$
 with changed as (
  update public.agent_drafts set status='unknown',dispatch_token=null,dispatch_started_at=null,decided_at=clock_timestamp(),
    error='Dispatch interrupted. Verify provider outcome before creating a replacement.'
  where status='sending' and dispatch_started_at<clock_timestamp()-interval '10 minutes' returning id
 ) select count(*)::integer from changed;
$$;
revoke all on function public.claim_agent_draft(uuid,uuid,boolean,boolean,text,text),public.finish_agent_draft(uuid,uuid,uuid,text),public.quarantine_agent_drafts() from public,anon,authenticated;
grant execute on function public.claim_agent_draft(uuid,uuid,boolean,boolean,text,text),public.finish_agent_draft(uuid,uuid,uuid,text),public.quarantine_agent_drafts() to service_role;
