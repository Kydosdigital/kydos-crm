-- Reusable workflow controls. New workflows are drafts; existing active state is preserved.
alter table public.automations alter column active set default false;
alter table public.automations drop constraint if exists automations_trigger_type_check;
alter table public.automations add constraint automations_trigger_type_check check(trigger_type in
 ('contact_created','tag_added','tag_removed','stage_changed','form_submitted','booking_created','booking_cancelled','date_reached','missed_call','reply_received','email_opened','email_clicked','invoice_paid','deal_won','deal_lost','proposal_accepted'));

-- Only the controlled manual/workflow mutations emit events. CSV imports remain inert.
-- Contact row lock makes tag transitions and corresponding enrolments atomic.
create function public.mutate_workflow_tags(p_workspace uuid,p_contact uuid,p_add text[],p_remove text[])
returns integer language plpgsql security definer set search_path=public,pg_temp as $$
declare old_tags text[]; new_tags text[]; added text[]; removed text[]; a public.automations%rowtype; t text; event_type text; n integer:=0; created_run boolean;
begin
  if p_add is null or p_remove is null or cardinality(p_add)>100 or cardinality(p_remove)>100 or p_add && p_remove
    or exists(select 1 from unnest(p_add||p_remove) x where x is null or length(btrim(x)) not between 1 and 100 or x<>btrim(x)) then raise exception 'Invalid tag mutation'; end if;
  select c.tags into old_tags from public.contacts c where c.id=p_contact and c.workspace_id=p_workspace for update;
  if not found then raise exception 'Contact unavailable'; end if;
  old_tags:=coalesce(old_tags,'{}');
  select coalesce(array_agg(distinct x order by x),'{}') into new_tags from unnest(old_tags||p_add) x where not(x=any(p_remove));
  select coalesce(array_agg(distinct x),'{}') into added from unnest(new_tags) x where not(x=any(old_tags));
  select coalesce(array_agg(distinct x),'{}') into removed from unnest(old_tags) x where not(x=any(new_tags));
  if cardinality(added)+cardinality(removed)=0 then return 0; end if;
  update public.contacts set tags=new_tags where id=p_contact and workspace_id=p_workspace;
  foreach event_type in array array['tag_added','tag_removed'] loop
    foreach t in array (case when event_type='tag_added' then added else removed end) loop
      for a in select x.* from public.automations x where x.workspace_id=p_workspace and x.active and x.trigger_type=event_type
        and (x.trigger_config->>'tag'=t or (event_type='tag_added' and coalesce(x.trigger_config->>'tag','')=''))
        order by x.id
      loop
        if (a.trigger_config?'require_tags' and (jsonb_typeof(a.trigger_config->'require_tags')<>'array' or not(new_tags @> array(select jsonb_array_elements_text(a.trigger_config->'require_tags'))))) then continue; end if;
        if (a.trigger_config?'exclude_tags' and (jsonb_typeof(a.trigger_config->'exclude_tags')<>'array' or new_tags && array(select jsonb_array_elements_text(a.trigger_config->'exclude_tags')))) then continue; end if;
        select e.created into created_run from public.enrol_automation_once(p_workspace,a.id,p_contact,jsonb_build_object('tag',t,'tag_event',event_type),false) e;
        if created_run then n:=n+1; end if;
      end loop;
    end loop;
  end loop;
  return n;
end $$;

-- Clear the active marker and complete the same fenced run in one transaction.
create function public.finish_workflow_with_cleanup(p_workspace uuid,p_run uuid,p_token uuid,p_status text,p_cleanup_tag text)
returns boolean language plpgsql security definer set search_path=public,pg_temp as $$
declare c uuid;
begin
  if p_status not in ('done','stopped') or p_status is null or p_cleanup_tag is null or length(btrim(p_cleanup_tag)) not between 1 and 100 then raise exception 'Invalid workflow completion'; end if;
  update public.automation_runs r set status=p_status,claim_token=null,claim_started_at=null,claim_expires_at=null
  where r.id=p_run and r.workspace_id=p_workspace and r.status='active' and r.claim_token=p_token and r.claim_expires_at>clock_timestamp()
  returning r.contact_id into c;
  if not found then return false; end if;
  perform public.mutate_workflow_tags(p_workspace,c,array[]::text[],array[p_cleanup_tag]);
  return true;
end $$;
revoke all on function public.mutate_workflow_tags(uuid,uuid,text[],text[]),public.finish_workflow_with_cleanup(uuid,uuid,uuid,text,text) from public,anon,authenticated;
grant execute on function public.mutate_workflow_tags(uuid,uuid,text[],text[]),public.finish_workflow_with_cleanup(uuid,uuid,uuid,text,text) to service_role;
