-- Outlook receipt atomically writes inbox, durable reply event and immediate workflow exit.
-- Do not backfill legacy messages as new replies; dedupe them even if old sync missed an event.
alter table public.messages add column automatic_reply boolean not null default false;
create index if not exists messages_outlook_inbound_lookup on public.messages(workspace_id,provider_id) where channel='email' and direction='in';
create function public.record_outlook_inbound(p_workspace uuid,p_sender text,p_provider text,p_received_at timestamptz,p_subject text,p_body text,p_automatic boolean)
returns text language plpgsql security definer set search_path=public,pg_temp as $$
declare ids uuid[];c uuid;mid uuid;is_stop boolean;
begin
 if length(coalesce(p_provider,'')) not between 1 and 2048 or p_received_at is null or p_received_at>now()+interval '5 minutes' or p_received_at<'2000-01-01' or length(coalesce(p_sender,'')) not between 3 and 320 or length(coalesce(p_subject,''))>2000 or length(coalesce(p_body,''))>500000 or p_automatic is null then raise exception 'Invalid Outlook message';end if;
 perform pg_advisory_xact_lock(hashtextextended(p_workspace::text||':outlook:'||p_provider,0));
 if exists(select 1 from public.messages where workspace_id=p_workspace and channel='email' and direction='in' and provider_id=p_provider) then return 'duplicate';end if;
 select array_agg(id) into ids from public.contacts where workspace_id=p_workspace and lower(btrim(email))=lower(btrim(p_sender));
 if cardinality(ids) is distinct from 1 then return 'unmatched';end if;
 c:=ids[1];
 insert into public.messages(workspace_id,contact_id,channel,direction,subject,body,status,provider_id,created_at,provider_received_at,automatic_reply)
 values(p_workspace,c,'email','in',p_subject,p_body,'received',p_provider,p_received_at,p_received_at,p_automatic) returning id into mid;
 if p_automatic then return 'stored';end if;
 is_stop:=lower(btrim(coalesce(p_body,''))) in ('stop','unsubscribe','stopall','quit');
 if is_stop then perform public.unsubscribe_marketing_contact(c);
 else insert into public.marketing_reply_events(message_id,workspace_id,contact_id) values(mid,p_workspace,c);end if;
 perform public.stop_waiting_workflows(p_workspace,c,'reply_received');
 return 'stored';
end $$;
revoke all on function public.record_outlook_inbound(uuid,text,text,timestamptz,text,text,boolean) from public,anon,authenticated;
grant execute on function public.record_outlook_inbound(uuid,text,text,timestamptz,text,text,boolean) to service_role;

create or replace function public.process_marketing_reply_events(p_limit integer default 20,p_workspace uuid default null)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare e record;a record;c public.contacts%rowtype;body text;channel_name text;cfg jsonb;done integer:=0;failed integer:=0;
begin
 if p_limit is null or p_limit not between 1 and 100 then raise exception 'Invalid batch size';end if;
 for e in select * from public.marketing_reply_events
  where processed_at is null and next_attempt_at<=clock_timestamp() and (p_workspace is null or workspace_id=p_workspace)
  order by next_attempt_at,message_id limit p_limit for update skip locked
 loop
  begin
   select m.body,m.channel into strict body,channel_name from public.messages m where m.id=e.message_id and m.workspace_id=e.workspace_id and m.contact_id=e.contact_id and m.channel in ('whatsapp','email') and m.direction='in';
   select * into strict c from public.contacts where id=e.contact_id and workspace_id=e.workspace_id;
   for a in select id,trigger_config from public.automations where workspace_id=e.workspace_id and active and trigger_type='reply_received' order by id
   loop
    cfg:=coalesce(a.trigger_config,'{}'::jsonb);
    if not public.marketing_contact_policy(c,coalesce(cfg->'test_only'='true'::jsonb,false)) then continue;end if;
    if coalesce(cfg->>'reply_channel','') not in ('',channel_name) then continue;end if;
    if coalesce(cfg->>'reply_text','')<>'' and lower(btrim(cfg->>'reply_text')) is distinct from lower(btrim(coalesce(body,''))) then continue;end if;
    if cfg?'require_tags' then
     if jsonb_typeof(cfg->'require_tags')<>'array' then raise exception 'Invalid reply audience';end if;
     if not(coalesce(c.tags,array[]::text[]) @> array(select jsonb_array_elements_text(cfg->'require_tags'))) then continue;end if;
    end if;
    if cfg?'exclude_tags' then
     if jsonb_typeof(cfg->'exclude_tags')<>'array' then raise exception 'Invalid reply audience';end if;
     if coalesce(c.tags,array[]::text[]) && array(select jsonb_array_elements_text(cfg->'exclude_tags')) then continue;end if;
    end if;
    perform public.enrol_automation_once(e.workspace_id,a.id,e.contact_id,jsonb_build_object('channel',channel_name,'reply_text',body,'reply_event_id',e.message_id),true);
   end loop;
   update public.marketing_reply_events set processed_at=clock_timestamp(),attempts=attempts+1,last_error=null where message_id=e.message_id;
   done:=done+1;
  exception when others then
   -- Enrolments inside the exception block roll back with the failed attempt.
   update public.marketing_reply_events set attempts=attempts+1,next_attempt_at=clock_timestamp()+make_interval(secs=>least(3600,30*(1<<least(attempts,7)))),last_error='Reply automation processing failed' where message_id=e.message_id;
   failed:=failed+1;
  end;
 end loop;
 return jsonb_build_object('processed',done,'failed',failed);
end $$;
revoke all on function public.process_marketing_reply_events(integer,uuid) from public,anon,authenticated;
grant execute on function public.process_marketing_reply_events(integer,uuid) to service_role;

create or replace function public.marketing_contact_engagement_state(c public.contacts,p_asof timestamptz)
returns text language sql stable set search_path=public,pg_temp as $$
 with m as (
  select count(*) filter(where direction='out' and status not in ('failed','queued')) as sent,
   max(created_at) filter(where direction='out' and status not in ('failed','queued')) as last_out,
   max(created_at) filter(where direction='in' and not automatic_reply) as last_in
  from public.messages where workspace_id=c.workspace_id and contact_id=c.id and created_at>=p_asof-interval '90 days' and created_at<=p_asof
 ), e as (
  select coalesce(bool_or(type in ('opened','read') and not machine),false) as opened,
   coalesce(bool_or(type='clicked' and not machine),false) as clicked,
   coalesce(bool_or(type in ('bounced','complained')),false) as bounced
  from public.message_events where workspace_id=c.workspace_id and contact_id=c.id and created_at>=p_asof-interval '90 days' and created_at<=p_asof
 )
 select case when 'booked'=any(coalesce(c.tags,array[]::text[])) then 'booked'
 when m.last_in is not null and (m.last_out is null or m.last_in>m.last_out) then 'reply_waiting'
 when m.last_in is not null then 'replied'
 when e.bounced or c.email_opt_out then 'bounced'
 when m.last_out is null then 'new'
 when e.clicked then 'clicked'
 when e.opened then 'opened'
 when m.sent>=3 then 'cold'
 else 'unseen' end from m cross join e;
$$;
revoke all on function public.marketing_contact_engagement_state(public.contacts,timestamptz) from public,anon,authenticated;
grant execute on function public.marketing_contact_engagement_state(public.contacts,timestamptz) to service_role;

