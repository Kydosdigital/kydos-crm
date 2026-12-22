-- Process each automation in its own subtransaction while the row lock is held.
-- No outbound sends: this only creates tightly scoped automation enrolments.
alter table public.automations add column date_trigger_retry_after timestamptz,
  add column date_trigger_error text;

create function public.date_trigger_contact_date(raw text) returns date
language plpgsql immutable set search_path=public,pg_temp as $$
begin
  if raw is null or raw !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}($|T| )' then return null; end if;
  return make_date(substring(raw,1,4)::integer,substring(raw,6,2)::integer,substring(raw,9,2)::integer);
exception when datetime_field_overflow or invalid_datetime_format then return null;
end $$;

create function public.process_due_date_triggers(p_now timestamptz default clock_timestamp())
returns table(automation_id uuid,enrolled integer,failed boolean)
language plpgsql security definer set search_path=public,pg_temp as $$
declare a public.automations%rowtype; v_today date; v_target date; v_field text; v_offset text;
  v_yearly text; v_ids uuid[]; v_id uuid; v_created boolean; v_count integer;
begin
  if p_now is null then raise exception 'Invalid scheduler time'; end if;
  v_today:=(p_now at time zone 'Europe/London')::date;
  if (p_now at time zone 'Europe/London')::time<time '08:00' then return; end if;
  for a in select x.* from public.automations x
    where x.active and x.trigger_type='date_reached' and (x.last_date_check is null or x.last_date_check<v_today)
      and (x.date_trigger_retry_after is null or x.date_trigger_retry_after<=p_now)
    order by x.last_date_check nulls first,x.id limit 5 for no key update skip locked
  loop
    begin
      v_field:=a.trigger_config->>'field';
      v_offset:=coalesce(a.trigger_config->>'offset_days','0');
      v_yearly:=coalesce(a.trigger_config->>'yearly','0');
      if v_field is null or length(btrim(v_field)) not between 1 and 100 or v_offset !~ '^-?[0-9]{1,4}$' or v_yearly not in ('0','1') then
        raise exception 'Invalid date trigger configuration';
      end if;
      v_target:=v_today-v_offset::integer;
      -- Stable snapshot, bounded before enrolment. No partial audience.
      select array(select c.id from public.contacts c
        cross join lateral (select public.date_trigger_contact_date(c.custom->>v_field) as d) parsed
        where c.workspace_id=a.workspace_id and case when v_yearly='1'
          then extract(month from parsed.d)=extract(month from v_target) and extract(day from parsed.d)=extract(day from v_target)
          else parsed.d=v_target end
        order by c.id limit 501) into v_ids;
      if cardinality(v_ids)>500 then raise exception 'Date-trigger audience exceeds safe limit'; end if;
      v_count:=0;
      foreach v_id in array v_ids loop
        select e.created into v_created from public.enrol_automation_once(a.workspace_id,a.id,v_id,jsonb_build_object('date_trigger_day',v_today::text),false) e;
        if v_created then v_count:=v_count+1; end if;
      end loop;
      update public.automations set last_date_check=v_today,date_trigger_error=null,date_trigger_retry_after=null where id=a.id and workspace_id=a.workspace_id;
      automation_id:=a.id; enrolled:=v_count; failed:=false; return next;
    exception when others then
      -- Roll back every enrolment for this automation, then mark it for retry.
      update public.automations set date_trigger_error='Date trigger not completed; check field configuration, audience size and database availability. No new enrolments committed.',
        date_trigger_retry_after=p_now+interval '10 minutes' where id=a.id and workspace_id=a.workspace_id;
      automation_id:=a.id; enrolled:=0; failed:=true; return next;
    end;
  end loop;
end $$;
revoke all on function public.date_trigger_contact_date(text),public.process_due_date_triggers(timestamptz) from public,anon,authenticated;
grant execute on function public.date_trigger_contact_date(text),public.process_due_date_triggers(timestamptz) to service_role;
