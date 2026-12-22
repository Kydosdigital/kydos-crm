-- Store a verified booking lifecycle event, apply tags and enrol relevant workflows atomically.
create table public.calcom_booking_events(
 id uuid primary key default gen_random_uuid(),workspace_id uuid not null references public.workspaces(id) on delete cascade,
 booking_id uuid not null references public.bookings(id) on delete cascade,contact_id uuid not null references public.contacts(id) on delete cascade,
 event_key text not null,event_kind text not null check(event_kind in ('BOOKING_CREATED','BOOKING_RESCHEDULED','BOOKING_CANCELLED')),
 created_at timestamptz not null default clock_timestamp(),unique(workspace_id,event_key)
);
alter table public.calcom_booking_events enable row level security;
revoke all on public.calcom_booking_events from public,anon,authenticated;
grant select on public.calcom_booking_events to service_role;

create function public.stop_booking_reminder_runs(p_workspace uuid,p_contact uuid,p_booking uuid)
returns integer language plpgsql security definer set search_path=public,pg_temp as $$
declare n integer:=0;r record;
begin
 for r in select x.id,a.trigger_config from public.automation_runs x join public.automations a on a.id=x.automation_id and a.workspace_id=x.workspace_id
 where x.workspace_id=p_workspace and x.contact_id=p_contact and x.context->>'booking_id'=p_booking::text and a.trigger_type='booking_created' and x.status='active' and x.claim_token is null
 order by x.id for update of x skip locked
 loop
  update public.automation_runs set status='stopped' where id=r.id and workspace_id=p_workspace and status='active' and claim_token is null;
  if found then n:=n+1;if nullif(btrim(r.trigger_config->>'cleanup_tag'),'') is not null then perform public.mutate_workflow_tags(p_workspace,p_contact,array[]::text[],array[r.trigger_config->>'cleanup_tag']);end if;end if;
 end loop;
 return n;
end $$;

create function public.record_calcom_booking_event(p_workspace uuid,p_kind text,p_uid text,p_reschedule_uid text,p_email text,p_name text,p_title text,p_start timestamptz,p_end timestamptz)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare c public.contacts%rowtype;b public.bookings%rowtype;old_b public.bookings%rowtype;
 key text;kind text;cfg jsonb;a record;contact_ids uuid[];new_contact boolean:=false;is_cancel boolean;
begin
 if p_kind is null or p_kind not in ('BOOKING_CREATED','BOOKING_RESCHEDULED','BOOKING_CANCELLED') or length(coalesce(p_uid,'')) not between 1 and 250 or length(coalesce(p_email,'')) not between 3 and 320 or p_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' or length(coalesce(p_reschedule_uid,''))>250 or length(coalesce(p_name,''))>250 or length(coalesce(p_title,''))>500 then raise exception 'Invalid booking payload';end if;
 is_cancel:=p_kind='BOOKING_CANCELLED';
 if not is_cancel and (p_start is null or (p_end is not null and p_end<=p_start)) then raise exception 'Invalid booking time';end if;
 if not exists(select 1 from public.workspaces where id=p_workspace) then raise exception 'Workspace unavailable';end if;
 p_email:=lower(btrim(p_email));
 perform pg_advisory_xact_lock(hashtextextended(p_workspace::text||':calcom:'||p_email,0));
 select array_agg(id) into contact_ids from public.contacts where workspace_id=p_workspace and lower(btrim(email))=p_email;
 if cardinality(contact_ids)>1 then raise exception 'Ambiguous booking contact';end if;
 if cardinality(contact_ids)=1 then select * into c from public.contacts where id=contact_ids[1] and workspace_id=p_workspace for update;
 elsif is_cancel then raise exception 'Cancellation has no matching contact';
 else
  insert into public.contacts(workspace_id,email,first_name,last_name,source,tags,email_opt_out,sms_opt_out,whatsapp_opt_out,consent_note)
  values(p_workspace,p_email,nullif(split_part(btrim(coalesce(p_name,'')),' ',1),''),nullif(btrim(substr(btrim(coalesce(p_name,'')),length(split_part(btrim(coalesce(p_name,'')),' ',1))+1)),''),'calcom',array[]::text[],true,true,true,'Booking received; marketing permission not inferred')
  returning * into c;new_contact:=true;
 end if;
 key:=encode(sha256(convert_to(jsonb_build_array(p_kind,p_uid,p_reschedule_uid,case when is_cancel then null else extract(epoch from p_start) end)::text,'UTF8')),'hex');
 if exists(select 1 from public.calcom_booking_events where workspace_id=p_workspace and event_key=key and contact_id=c.id) then return jsonb_build_object('created',false,'contact_id',c.id);end if;
 select * into b from public.bookings where workspace_id=p_workspace and uid=p_uid for update;
 if found and b.contact_id<>c.id then raise exception 'Booking belongs to another contact';end if;
 if is_cancel then
  if b.id is null then raise exception 'Cancellation has no matching booking';end if;
  update public.bookings set status='cancelled' where id=b.id and workspace_id=p_workspace;
  perform public.stop_booking_reminder_runs(p_workspace,c.id,b.id);
  -- Preserve the generic booked tag if another active booking still exists.
  if exists(select 1 from public.bookings where workspace_id=p_workspace and contact_id=c.id and status='booked') then
   perform public.mutate_workflow_tags(p_workspace,c.id,array['booking-cancelled'],array[]::text[]);
  else perform public.mutate_workflow_tags(p_workspace,c.id,array['booking-cancelled'],array['booked']);end if;
  kind:='booking_cancelled';
 else
  if b.id is not null and b.status='cancelled' then return jsonb_build_object('created',false,'contact_id',c.id);end if;
  if p_kind='BOOKING_RESCHEDULED' then
   if p_reschedule_uid is not null and p_reschedule_uid<>p_uid then
    select * into old_b from public.bookings where workspace_id=p_workspace and uid=p_reschedule_uid for update;
    if found and old_b.contact_id<>c.id then raise exception 'Rescheduled booking belongs to another contact';end if;
    if old_b.id is not null then update public.bookings set status='cancelled' where id=old_b.id and workspace_id=p_workspace;perform public.stop_booking_reminder_runs(p_workspace,c.id,old_b.id);end if;
   end if;
   if b.id is not null then perform public.stop_booking_reminder_runs(p_workspace,c.id,b.id);end if;
  end if;
  insert into public.bookings(workspace_id,contact_id,uid,title,start_time,end_time,status)
   values(p_workspace,c.id,p_uid,p_title,p_start,p_end,'booked')
   on conflict(workspace_id,uid) do update set title=excluded.title,start_time=excluded.start_time,end_time=excluded.end_time,status='booked'
   where bookings.contact_id=excluded.contact_id returning * into b;
  if b.id is null then raise exception 'Booking write not verified';end if;
  perform public.mutate_workflow_tags(p_workspace,c.id,array['booked'],array['booking-cancelled']);
  perform public.stop_waiting_workflows(p_workspace,c.id,'booking_created');
  kind:='booking_created';
 end if;
 insert into public.calcom_booking_events(workspace_id,booking_id,contact_id,event_key,event_kind) values(p_workspace,b.id,c.id,key,p_kind);
 select * into strict c from public.contacts where workspace_id=p_workspace and id=c.id;
 for a in select id,trigger_type,trigger_config from public.automations where workspace_id=p_workspace and active and (trigger_type=kind or (new_contact and trigger_type='contact_created')) order by id
 loop
  cfg:=coalesce(a.trigger_config,'{}'::jsonb);
  if not public.marketing_contact_policy(c,coalesce(cfg->'test_only'='true'::jsonb,false)) then continue;end if;
  if cfg?'require_tags' and (jsonb_typeof(cfg->'require_tags')<>'array' or not(c.tags @> array(select jsonb_array_elements_text(cfg->'require_tags')))) then continue;end if;
  if cfg?'exclude_tags' and (jsonb_typeof(cfg->'exclude_tags')<>'array' or c.tags && array(select jsonb_array_elements_text(cfg->'exclude_tags'))) then continue;end if;
  perform public.enrol_automation_once(p_workspace,a.id,c.id,case when a.trigger_type=kind then jsonb_build_object('booking_id',b.id) else '{}'::jsonb end,false);
 end loop;
 return jsonb_build_object('created',true,'contact_id',c.id,'booking_id',b.id);
end $$;
revoke all on function public.stop_booking_reminder_runs(uuid,uuid,uuid),public.record_calcom_booking_event(uuid,text,text,text,text,text,text,timestamptz,timestamptz) from public,anon,authenticated;
grant execute on function public.stop_booking_reminder_runs(uuid,uuid,uuid),public.record_calcom_booking_event(uuid,text,text,text,text,text,text,timestamptz,timestamptz) to service_role;
