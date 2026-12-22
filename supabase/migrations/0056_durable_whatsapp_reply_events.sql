-- Save the inbound message and its automation event in one transaction.
-- A retry after receipt cannot lose the pending event or repeat enrolment.
create table public.marketing_reply_events(
 message_id uuid primary key references public.messages(id) on delete cascade,
 workspace_id uuid not null references public.workspaces(id) on delete cascade,
 contact_id uuid not null references public.contacts(id) on delete cascade,
 created_at timestamptz not null default now(),
 next_attempt_at timestamptz not null default now(),
 processed_at timestamptz,
 attempts integer not null default 0,
 last_error text
);
create index marketing_reply_events_due on public.marketing_reply_events(next_attempt_at,message_id) where processed_at is null;
alter table public.marketing_reply_events enable row level security;
revoke all on public.marketing_reply_events from public,anon,authenticated;
grant select on public.marketing_reply_events to service_role;

create or replace function public.record_meta_whatsapp_inbound(p_workspace uuid,p_contact uuid,p_provider_id text,p_received_at timestamptz,p_body text,p_stop boolean)
returns boolean language plpgsql security definer set search_path=public,pg_temp as $$
declare mid uuid;
begin
 if p_provider_id is null or length(p_provider_id)=0 or p_received_at is null or p_received_at>now() or p_received_at<'2000-01-01' then return false; end if;
 if not exists(select 1 from contacts where id=p_contact and workspace_id=p_workspace) then return false; end if;
 insert into messages(workspace_id,contact_id,channel,direction,body,status,provider_id,provider_received_at)
 values(p_workspace,p_contact,'whatsapp','in',p_body,'received',p_provider_id,p_received_at)
 on conflict(workspace_id,provider_id) where channel='whatsapp' and direction='in' and provider_received_at is not null do nothing
 returning id into mid;
 if not found then return false;end if;
 if p_stop then
  update contacts set whatsapp_opt_out=true,marketing_suppressed=true where id=p_contact and workspace_id=p_workspace;
 else
  insert into public.marketing_reply_events(message_id,workspace_id,contact_id) values(mid,p_workspace,p_contact);
 end if;
 -- Cancel waiting nurture steps at receipt, even before the reply processor runs.
 perform public.stop_waiting_workflows(p_workspace,p_contact,'reply_received');
 return true;
end $$;

create function public.process_marketing_reply_events(p_limit integer default 20,p_workspace uuid default null)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare e record;a record;c public.contacts%rowtype;body text;cfg jsonb;done integer:=0;failed integer:=0;
begin
 if p_limit is null or p_limit not between 1 and 100 then raise exception 'Invalid batch size';end if;
 for e in select * from public.marketing_reply_events
  where processed_at is null and next_attempt_at<=clock_timestamp() and (p_workspace is null or workspace_id=p_workspace)
  order by next_attempt_at,message_id limit p_limit for update skip locked
 loop
  begin
   select m.body into strict body from public.messages m where m.id=e.message_id and m.workspace_id=e.workspace_id and m.contact_id=e.contact_id and m.channel='whatsapp' and m.direction='in';
   select * into strict c from public.contacts where id=e.contact_id and workspace_id=e.workspace_id;
   for a in select id,trigger_config from public.automations where workspace_id=e.workspace_id and active and trigger_type='reply_received' order by id
   loop
    cfg:=coalesce(a.trigger_config,'{}'::jsonb);
    if not public.marketing_contact_policy(c,coalesce(cfg->'test_only'='true'::jsonb,false)) then continue;end if;
    if coalesce(cfg->>'reply_channel','') not in ('','whatsapp') then continue;end if;
    if coalesce(cfg->>'reply_text','')<>'' and lower(btrim(cfg->>'reply_text')) is distinct from lower(btrim(coalesce(body,''))) then continue;end if;
    if cfg?'require_tags' then
     if jsonb_typeof(cfg->'require_tags')<>'array' then raise exception 'Invalid reply audience';end if;
     if not(coalesce(c.tags,array[]::text[]) @> array(select jsonb_array_elements_text(cfg->'require_tags'))) then continue;end if;
    end if;
    if cfg?'exclude_tags' then
     if jsonb_typeof(cfg->'exclude_tags')<>'array' then raise exception 'Invalid reply audience';end if;
     if coalesce(c.tags,array[]::text[]) && array(select jsonb_array_elements_text(cfg->'exclude_tags')) then continue;end if;
    end if;
    perform public.enrol_automation_once(e.workspace_id,a.id,e.contact_id,jsonb_build_object('channel','whatsapp','reply_text',body,'reply_event_id',e.message_id),true);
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
