-- Capture observed email engagement and its pending workflow event together.
-- The public HTTP handlers verify the message-bound HMAC before invoking this service-only RPC.
create table public.marketing_email_engagement_events(
 id uuid primary key default gen_random_uuid(),message_id uuid not null references public.messages(id) on delete cascade,
 workspace_id uuid not null references public.workspaces(id) on delete cascade,contact_id uuid not null references public.contacts(id) on delete cascade,
 kind text not null check(kind in ('opened','clicked')),url text,machine boolean not null,
 url_key text not null,created_at timestamptz not null default clock_timestamp(),processed_at timestamptz,
 attempts integer not null default 0,next_attempt_at timestamptz not null default clock_timestamp(),last_error text,
 unique(message_id,kind,machine,url_key)
);
create index marketing_email_engagement_due on public.marketing_email_engagement_events(next_attempt_at,id) where processed_at is null;
alter table public.marketing_email_engagement_events enable row level security;
revoke all on public.marketing_email_engagement_events from public,anon,authenticated;
grant select on public.marketing_email_engagement_events to service_role;

create function public.record_email_engagement(p_message uuid,p_kind text,p_url text default null,p_machine_hint boolean default false)
returns uuid language plpgsql security definer set search_path=public,pg_temp as $$
declare m public.messages%rowtype;is_machine boolean;event_id uuid;
begin
 if p_kind is null or p_kind not in ('opened','clicked') or (p_kind='clicked' and (p_url is null or length(p_url)>4096 or p_url !~ '^https?://')) or (p_kind='opened' and p_url is not null) then return null;end if;
 select * into m from public.messages where id=p_message and channel='email' and direction='out' and status in ('sent','delivered');
 if not found or not exists(select 1 from public.contacts where id=m.contact_id and workspace_id=m.workspace_id) then return null;end if;
 is_machine:=coalesce(p_machine_hint,false) or m.created_at>clock_timestamp()-interval '8 seconds';
 insert into public.marketing_email_engagement_events(message_id,workspace_id,contact_id,kind,url,machine,url_key,processed_at)
 values(m.id,m.workspace_id,m.contact_id,p_kind,p_url,is_machine,encode(sha256(convert_to(coalesce(p_url,''),'UTF8')),'hex'),case when is_machine then clock_timestamp() else null end)
 on conflict(message_id,kind,machine,url_key) do nothing returning id into event_id;
 if found then
  insert into public.message_events(workspace_id,message_id,contact_id,type,url,machine) values(m.workspace_id,m.id,m.contact_id,p_kind,p_url,is_machine);
 end if;
 return m.workspace_id;
end $$;

create function public.process_marketing_email_engagement(p_limit integer default 50,p_workspace uuid default null)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare e record;a record;c public.contacts%rowtype;cfg jsonb;done integer:=0;failed integer:=0;
begin
 if p_limit is null or p_limit not between 1 and 100 then raise exception 'Invalid batch size';end if;
 for e in select * from public.marketing_email_engagement_events where processed_at is null and not machine and next_attempt_at<=clock_timestamp() and (p_workspace is null or workspace_id=p_workspace)
 order by next_attempt_at,id limit p_limit for update skip locked
 loop
  begin
   select * into strict c from public.contacts where id=e.contact_id and workspace_id=e.workspace_id;
   for a in select id,trigger_config from public.automations where workspace_id=e.workspace_id and active and trigger_type=case e.kind when 'opened' then 'email_opened' else 'email_clicked' end order by id
   loop
    cfg:=coalesce(a.trigger_config,'{}'::jsonb);
    if not public.marketing_contact_policy(c,coalesce(cfg->'test_only'='true'::jsonb,false)) or c.email_opt_out then continue;end if;
    if e.kind='clicked' and coalesce(cfg->>'click_url','')<>'' and cfg->>'click_url' is distinct from e.url then continue;end if;
    if cfg?'require_tags' then
     if jsonb_typeof(cfg->'require_tags')<>'array' then raise exception 'Invalid engagement audience';end if;
     if not(coalesce(c.tags,array[]::text[]) @> array(select jsonb_array_elements_text(cfg->'require_tags'))) then continue;end if;
    end if;
    if cfg?'exclude_tags' then
     if jsonb_typeof(cfg->'exclude_tags')<>'array' then raise exception 'Invalid engagement audience';end if;
     if coalesce(c.tags,array[]::text[]) && array(select jsonb_array_elements_text(cfg->'exclude_tags')) then continue;end if;
    end if;
    perform public.enrol_automation_once(e.workspace_id,a.id,e.contact_id,jsonb_build_object('url',e.url,'message_id',e.message_id,'engagement_event_id',e.id),true);
   end loop;
   update public.marketing_email_engagement_events set processed_at=clock_timestamp(),attempts=attempts+1,last_error=null where id=e.id;
   done:=done+1;
  exception when others then
   update public.marketing_email_engagement_events set attempts=attempts+1,next_attempt_at=clock_timestamp()+make_interval(secs=>least(3600,30*(1<<least(attempts,7)))),last_error='Engagement automation processing failed' where id=e.id;
   failed:=failed+1;
  end;
 end loop;
 return jsonb_build_object('processed',done,'failed',failed);
end $$;
revoke all on function public.record_email_engagement(uuid,text,text,boolean),public.process_marketing_email_engagement(integer,uuid) from public,anon,authenticated;
grant execute on function public.record_email_engagement(uuid,text,text,boolean),public.process_marketing_email_engagement(integer,uuid) to service_role;
