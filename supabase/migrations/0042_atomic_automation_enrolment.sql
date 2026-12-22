-- KD-107 follow-up: serialize new enrolment decisions across all service-role
-- entry points. Distinct bookings may have independent active runs.
-- Existing duplicates are deliberately not deleted, retried, or merged.
create function public.enrol_automation_once(
  p_workspace uuid,p_automation uuid,p_contact uuid,p_context jsonb default '{}'::jsonb,p_daily_dedupe boolean default false
) returns table(run_id uuid,created boolean)
language plpgsql security definer set search_path=public,pg_temp as $$
declare v_booking uuid; v_existing uuid; v_context jsonb:=coalesce(p_context,'{}'::jsonb);
begin
  if p_workspace is null or p_automation is null or p_contact is null or jsonb_typeof(v_context)<>'object' then
    raise exception 'Invalid automation enrolment';
  end if;
  -- A collision only serializes unrelated requests; it cannot grant access.
  perform pg_advisory_xact_lock(hashtextextended(p_workspace::text||':'||p_automation::text||':'||p_contact::text,0));
  if not exists(select 1 from public.automations a where a.id=p_automation and a.workspace_id=p_workspace and a.active)
     or not exists(select 1 from public.contacts c where c.id=p_contact and c.workspace_id=p_workspace) then raise exception 'Automation or contact unavailable'; end if;
  if v_context ? 'booking_id' then
    v_booking:=(v_context->>'booking_id')::uuid;
    if v_booking is null or not exists(select 1 from public.bookings b where b.id=v_booking and b.workspace_id=p_workspace and b.contact_id=p_contact) then
      raise exception 'Booking is unavailable for this contact';
    end if;
    v_context:=jsonb_set(v_context,'{booking_id}',to_jsonb(v_booking::text));
  end if;
  select r.id into v_existing from public.automation_runs r
    where r.workspace_id=p_workspace and r.automation_id=p_automation and r.contact_id=p_contact
      and ((r.status='active' and (v_booking is null or lower(r.context->>'booking_id')=v_booking::text))
        or (coalesce(p_daily_dedupe,false) and r.started_at>=clock_timestamp()-interval '24 hours'))
    order by r.started_at,r.id limit 1;
  if v_existing is not null then return query select v_existing,false; return; end if;
  insert into public.automation_runs(workspace_id,automation_id,contact_id,context)
    values(p_workspace,p_automation,p_contact,v_context) returning id into v_existing;
  return query select v_existing,true;
end $$;
revoke all on function public.enrol_automation_once(uuid,uuid,uuid,jsonb,boolean) from public,anon,authenticated;
grant execute on function public.enrol_automation_once(uuid,uuid,uuid,jsonb,boolean) to service_role;
-- Nonunique lookup index: safe in the presence of historic duplicate rows.
create index automation_runs_enrolment_lookup_idx on public.automation_runs(workspace_id,automation_id,contact_id,started_at);
