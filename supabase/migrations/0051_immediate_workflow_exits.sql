-- Stop waiting workflow runs immediately when a configured reply/booking event arrives.
-- In-flight claims are deliberately not revoked: a provider call may already have occurred.
create function public.stop_waiting_workflows(p_workspace uuid,p_contact uuid,p_event text)
returns integer language plpgsql security definer set search_path=public,pg_temp as $$
declare r record;n integer:=0;mark text;
begin
 if p_event not in ('reply_received','booking_created') or p_event is null then raise exception 'Invalid workflow exit event';end if;
 if not exists(select 1 from public.contacts where id=p_contact and workspace_id=p_workspace) then raise exception 'Contact unavailable';end if;
 for r in select runs.id, a.trigger_config from public.automation_runs runs join public.automations a on a.id=runs.automation_id and a.workspace_id=runs.workspace_id
 where runs.workspace_id=p_workspace and runs.contact_id=p_contact and runs.status='active' and runs.claim_token is null
 and (case when p_event='reply_received' then a.trigger_config->'stop_on_reply'='true'::jsonb else a.trigger_config->'stop_on_booking'='true'::jsonb end)
 order by runs.id for update of runs skip locked
 loop
  update public.automation_runs set status='stopped' where id=r.id and workspace_id=p_workspace and status='active' and claim_token is null;
  if found then
   n:=n+1;mark:=r.trigger_config->>'cleanup_tag';
   if mark is not null and length(btrim(mark)) between 1 and 100 then perform public.mutate_workflow_tags(p_workspace,p_contact,array[]::text[],array[mark]);end if;
  end if;
 end loop;
 return n;
end $$;
revoke all on function public.stop_waiting_workflows(uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.stop_waiting_workflows(uuid,uuid,text) to service_role;
