-- Pause keeps the approved snapshot and existing sent/unknown receipts intact.
alter table public.campaign_batches add column paused_at timestamptz,add column pause_actor uuid;
alter table public.whatsapp_campaign_batches add column paused_at timestamptz,add column pause_actor uuid;

create or replace function public.prepare_due_pilot_email_campaign(p_workspace uuid)
returns uuid language plpgsql security definer set search_path=public,pg_temp as $$
declare v_id uuid;
begin
  select b.id into v_id from public.campaign_batches b
    where b.workspace_id=p_workspace and b.dispatch_key is not null and b.status='draft' and b.paused_at is null
      and coalesce(b.dispatch_due_at,b.created_at)<=clock_timestamp()
    order by coalesce(b.dispatch_due_at,b.created_at),b.id limit 1 for update skip locked;
  if v_id is null then return null; end if;
  begin
    perform public.prepare_email_campaign_batch(v_id);
  exception when others then
    update public.campaign_batches set status='cancelled',dispatch_error='Audience snapshot failed; no recipients dispatched. Review before creating a replacement.' where id=v_id;
  end;
  return v_id;
end $$;
create or replace function public.claim_pilot_email_recipient(p_workspace uuid)
returns setof public.campaign_batch_recipients language sql security definer set search_path=public,pg_temp as $$
 with chosen as (
  select r.id from public.campaign_batch_recipients r join public.campaign_batches b on b.id=r.batch_id and b.workspace_id=r.workspace_id
  where r.workspace_id=p_workspace and b.dispatch_key is not null and b.status='prepared' and b.paused_at is null and r.status='queued' and r.claim_token is null and coalesce(b.dispatch_due_at,b.created_at)<=clock_timestamp() and (r.retry_after is null or r.retry_after<=clock_timestamp())
  order by coalesce(b.dispatch_due_at,b.created_at),r.created_at,r.id limit 1 for update of r skip locked
 ) update public.campaign_batch_recipients r set status='sending',claim_token=gen_random_uuid(),claim_started_at=clock_timestamp(),claim_expires_at=clock_timestamp()+interval '10 minutes',attempt_count=r.attempt_count+1,updated_at=clock_timestamp(),retry_after=null from chosen where r.id=chosen.id returning r.*;
$$;
create or replace function public.preflight_pilot_email_recipient(p_workspace uuid,p_recipient uuid,p_token uuid)
returns text language sql security definer set search_path=public,pg_temp as $$
  select coalesce((
    select case when b.paused_at is not null then 'paused' when not exists(select 1 from public.marketing_campaign_drafts d where d.id=b.dispatch_key and d.workspace_id=b.workspace_id and d.status='released' and d.delivery_kind='pilot' and d.delivery_id=b.id) or c.id is null or not public.marketing_contact_policy(c,false) or c.email_opt_out is distinct from false
        or lower(btrim(c.email)) is distinct from r.destination_key
        or not coalesce(case when b.dispatch_list_id is null then c.tags @> array[b.source_tag]
          else exists(select 1 from public.smart_lists l where l.id=b.dispatch_list_id and l.workspace_id=b.workspace_id and l.filter=b.dispatch_list_filter)
            and public.pilot_list_matches(c,b.dispatch_list_filter,statement_timestamp()) end,false) then 'excluded' else 'ready' end
    from public.campaign_batch_recipients r
    join public.campaign_batches b on b.id=r.batch_id and b.workspace_id=r.workspace_id
    left join public.contacts c on c.id=r.contact_id and c.workspace_id=r.workspace_id
    where r.id=p_recipient and r.workspace_id=p_workspace and r.claim_token=p_token
      and r.status='sending' and r.claim_expires_at>clock_timestamp()
      and b.status='prepared' and b.dispatch_key is not null

  ),'lost');
$$;
create or replace function public.list_pilot_email_campaigns(p_workspace uuid)
returns table(id uuid,subject text,source_tag text,due_at timestamptz,created_at timestamptz,batch_status text,dispatch_error text,
  queued bigint,sending bigint,sent bigint,failed bigint,unknown bigint,excluded bigint)
language sql security definer set search_path=public,pg_temp as $$
  select b.id,b.dispatch_subject,b.source_tag,b.dispatch_due_at,b.created_at,case when b.paused_at is not null and (b.status='draft' or (b.status='prepared' and count(r.id) filter(where r.status in ('queued','sending'))>0)) then 'paused' else b.status end,b.dispatch_error,
    count(r.id) filter(where r.status='queued'),count(r.id) filter(where r.status='sending'),
    count(r.id) filter(where r.status='sent'),count(r.id) filter(where r.status='failed'),
    count(r.id) filter(where r.status='unknown'),count(r.id) filter(where r.status='excluded')
  from public.campaign_batches b left join public.campaign_batch_recipients r on r.batch_id=b.id and r.workspace_id=b.workspace_id
  where b.workspace_id=p_workspace and b.dispatch_key is not null
  group by b.id order by b.created_at desc limit 20;
$$;
create or replace function public.prepare_due_whatsapp_campaign(p_workspace uuid)
returns uuid language plpgsql security definer set search_path=public,pg_temp as $$
declare b public.whatsapp_campaign_batches%rowtype;d public.marketing_campaign_drafts%rowtype;n integer;
begin
 select * into b from public.whatsapp_campaign_batches where workspace_id=p_workspace and status='pending' and paused_at is null and due_at<=clock_timestamp() order by due_at,id limit 1 for update skip locked;
 if not found then return null;end if;
 select * into d from public.marketing_campaign_drafts where workspace_id=p_workspace and id=b.id and status='released' and delivery_kind='whatsapp_queue' and delivery_id=b.id;
 if not found then update whatsapp_campaign_batches set status='blocked',last_error='Missing approved release' where id=b.id;return b.id;end if;
 if d.list_id is not null and not exists(select 1 from public.smart_lists where workspace_id=p_workspace and id=d.list_id and filter=d.list_filter) then
  update whatsapp_campaign_batches set status='blocked',last_error='Approved list changed' where id=b.id;return b.id;
 end if;
 -- A bounded snapshot is either complete or rolled back; never silently truncate.
 begin
  with selected as materialized(
   select c.* from public.contacts c where c.workspace_id=p_workspace and case when d.list_id is null then c.tags @> array[d.source_tag] else public.pilot_list_matches(c,d.list_filter,statement_timestamp()) end limit 10001
  ), eligible as(
   select c.*,coalesce(c.phone ~ '^\+[1-9][0-9]{6,14}$' and public.marketing_contact_policy(c,false) and not coalesce(c.whatsapp_opt_out,c.sms_opt_out),false) as allowed from selected c
  ), ranked as (
   select e.*,row_number() over(partition by e.phone order by e.allowed desc,e.created_at,e.id) as rank from eligible e
  )
  insert into public.whatsapp_campaign_recipients(batch_id,workspace_id,contact_id,destination,status,reason)
   select b.id,p_workspace,r.id,r.phone,case when r.allowed and r.rank=1 then 'queued' else 'excluded' end,
   case when not r.allowed then 'Ineligible or missing/invalid destination' when r.rank>1 then 'Duplicate destination' else null end from ranked r;
  get diagnostics n=row_count;
  if n>10000 then raise exception 'Audience exceeds safe snapshot bound';end if;
  update public.whatsapp_campaign_batches set status='prepared' where id=b.id;
 exception when others then
  update public.whatsapp_campaign_batches set status='blocked',last_error='Audience could not be completely and safely prepared' where id=b.id;
 end;
 return b.id;
end $$;
create or replace function public.claim_whatsapp_campaign_recipient(p_workspace uuid)
returns setof public.whatsapp_campaign_recipients language sql security definer set search_path=public,pg_temp as $$
 with chosen as(
  select r.id from public.whatsapp_campaign_recipients r join public.whatsapp_campaign_batches b on b.id=r.batch_id and b.workspace_id=r.workspace_id
  where r.workspace_id=p_workspace and r.status='queued' and r.claim_token is null and (r.retry_after is null or r.retry_after<=clock_timestamp()) and b.status='prepared' and b.paused_at is null and b.due_at<=clock_timestamp()
  order by b.due_at,r.created_at,r.id limit 1 for update of r skip locked
 )
 update public.whatsapp_campaign_recipients r set status='sending',claim_token=gen_random_uuid(),claim_expires_at=clock_timestamp()+interval '10 minutes',retry_after=null from chosen where r.id=chosen.id returning r.*;
$$;
create or replace function public.preflight_whatsapp_campaign_recipient(p_workspace uuid,p_recipient uuid,p_token uuid)
returns text language sql security definer set search_path=public,pg_temp as $$
 select coalesce((select case when b.paused_at is not null then 'paused' when c.id is null or not public.marketing_dispatch_allowed(p_workspace,c.id,'whatsapp',r.destination,false)
 or not coalesce(case when d.list_id is null then c.tags @> array[d.source_tag] else exists(select 1 from public.smart_lists l where l.workspace_id=p_workspace and l.id=d.list_id and l.filter=d.list_filter) and public.pilot_list_matches(c,d.list_filter,statement_timestamp()) end,false)
 then 'excluded' else 'ready' end
 from public.whatsapp_campaign_recipients r join public.whatsapp_campaign_batches b on b.id=r.batch_id and b.workspace_id=r.workspace_id
 join public.marketing_campaign_drafts d on d.id=b.id and d.workspace_id=b.workspace_id and d.status='released' and d.delivery_kind='whatsapp_queue' and d.delivery_id=b.id
 left join public.contacts c on c.id=r.contact_id and c.workspace_id=r.workspace_id
 where r.workspace_id=p_workspace and r.id=p_recipient and r.claim_token=p_token and r.status='sending' and r.claim_expires_at>clock_timestamp() and b.status='prepared'),'lost');
$$;
create or replace function public.list_whatsapp_campaigns(p_workspace uuid)
returns table(id uuid,subject text,due_at timestamptz,batch_status text,last_error text,queued bigint,sending bigint,sent bigint,excluded bigint,failed bigint,unknown bigint)
language sql security definer set search_path=public,pg_temp as $$
 select b.id,d.wa_template,b.due_at,case when b.paused_at is not null and (b.status='pending' or (b.status='prepared' and count(r.id) filter(where r.status in ('queued','sending'))>0)) then 'paused' else b.status end,b.last_error,count(*) filter(where r.status='queued'),count(*) filter(where r.status='sending'),count(*) filter(where r.status='sent'),count(*) filter(where r.status='excluded'),count(*) filter(where r.status='failed'),count(*) filter(where r.status='unknown')
 from public.whatsapp_campaign_batches b join public.marketing_campaign_drafts d on d.id=b.id and d.workspace_id=b.workspace_id
 left join public.whatsapp_campaign_recipients r on r.batch_id=b.id and r.workspace_id=b.workspace_id where b.workspace_id=p_workspace group by b.id,d.wa_template order by b.due_at desc limit 30;
$$;
create or replace function public.reserve_marketing_dispatch(p_workspace uuid,p_contact uuid,p_message uuid,p_channel text,p_destination text,p_test_only boolean)
returns text language plpgsql security definer set search_path=public,pg_temp as $$
declare h integer;d integer;hour_used integer;day_used integer;at_time timestamptz;
begin
 if p_channel is null or p_channel not in ('email','sms','whatsapp') or p_test_only is null then return 'blocked';end if;
 -- Serialize quota reservations and config updates for this exact workspace/channel.
 perform pg_advisory_xact_lock(hashtextextended('marketing-quota:'||p_workspace::text||':'||p_channel,0));
 if not public.marketing_dispatch_allowed(p_workspace,p_contact,p_channel,p_destination,p_test_only) then return 'blocked';end if;
 if not exists(select 1 from public.messages m where m.id=p_message and m.workspace_id=p_workspace and m.contact_id=p_contact and m.channel=case when p_channel='email' then 'email' else p_channel end and m.direction='out' and m.status='queued') then return 'blocked';end if;
 -- A last-moment campaign pause is a known pre-provider deferral, not an uncertain outcome.
 if not p_test_only and exists(select 1 from public.messages m join public.marketing_campaign_drafts cd on cd.id=m.marketing_campaign_draft_id and cd.workspace_id=m.workspace_id
 where m.id=p_message and m.workspace_id=p_workspace and (
  (cd.delivery_kind='pilot' and exists(select 1 from public.campaign_batches b where b.id=cd.delivery_id and b.workspace_id=p_workspace and b.paused_at is not null)) or
  (cd.delivery_kind='whatsapp_queue' and exists(select 1 from public.whatsapp_campaign_batches b where b.id=cd.delivery_id and b.workspace_id=p_workspace and b.paused_at is not null))
 )) then return 'campaign_paused';end if;
 if exists(select 1 from public.marketing_dispatch_reservations where workspace_id=p_workspace and message_id=p_message) then return 'duplicate';end if;
 select hourly_limit,daily_limit into h,d from public.marketing_rate_limits where workspace_id=p_workspace and channel=p_channel;
 if not found then h:=case p_channel when 'sms' then 30 else 100 end;d:=case p_channel when 'sms' then 100 else 500 end;end if;
 at_time:=clock_timestamp();
 select count(*) filter(where reserved_at>at_time-interval '1 hour'),count(*) into hour_used,day_used from public.marketing_dispatch_reservations where workspace_id=p_workspace and channel=p_channel and reserved_at>at_time-interval '24 hours';
 if d=0 or h=0 then return 'rate_limited';end if;
 if day_used>=d then return 'rate_limited_daily';end if;
 if hour_used>=h then return 'rate_limited';end if;
 insert into public.marketing_dispatch_reservations(workspace_id,channel,message_id,reserved_at) values(p_workspace,p_channel,p_message,at_time);
 return 'allowed';
end $$;

create function public.set_durable_campaign_pause(p_workspace uuid,p_batch uuid,p_channel text,p_paused boolean,p_actor uuid)
returns boolean language plpgsql security definer set search_path=public,pg_temp as $$
begin
 if p_actor is null or p_paused is null then return false;end if;
 if p_channel='email' then
  update public.campaign_batches b set paused_at=case when p_paused then clock_timestamp() else null end,pause_actor=p_actor
   where b.workspace_id=p_workspace and b.id=p_batch and b.dispatch_key is not null and (b.status='draft' or (b.status='prepared' and exists(select 1 from public.campaign_batch_recipients r where r.batch_id=b.id and r.workspace_id=p_workspace and r.status in ('queued','sending'))));
 elsif p_channel='whatsapp' then
  update public.whatsapp_campaign_batches b set paused_at=case when p_paused then clock_timestamp() else null end,pause_actor=p_actor
   where b.workspace_id=p_workspace and b.id=p_batch and (b.status='pending' or (b.status='prepared' and exists(select 1 from public.whatsapp_campaign_recipients r where r.batch_id=b.id and r.workspace_id=p_workspace and r.status in ('queued','sending'))));
 else return false;end if;
 return found;
end $$;
-- Called only when dispatch has not reached the provider (paused preflight/reservation).
create function public.release_paused_campaign_claim(p_workspace uuid,p_recipient uuid,p_token uuid,p_channel text)
returns boolean language plpgsql security definer set search_path=public,pg_temp as $$
begin
 if p_channel='email' then
  update public.campaign_batch_recipients r set status='queued',claim_token=null,claim_started_at=null,claim_expires_at=null,retry_after=null,updated_at=clock_timestamp(),attempt_count=greatest(0,attempt_count-1),last_error=null
   where r.id=p_recipient and r.workspace_id=p_workspace and r.status='sending' and r.claim_token=p_token and r.claim_expires_at>clock_timestamp()
   and exists(select 1 from public.campaign_batches b where b.id=r.batch_id and b.workspace_id=p_workspace and b.status='prepared' and b.dispatch_key is not null);
 elsif p_channel='whatsapp' then
  update public.whatsapp_campaign_recipients r set status='queued',claim_token=null,claim_expires_at=null,retry_after=null,reason=null
   where r.id=p_recipient and r.workspace_id=p_workspace and r.status='sending' and r.claim_token=p_token and r.claim_expires_at>clock_timestamp()
   and exists(select 1 from public.whatsapp_campaign_batches b where b.id=r.batch_id and b.workspace_id=p_workspace and b.status='prepared');
 else return false;end if;
 return found;
end $$;
revoke all on function public.set_durable_campaign_pause(uuid,uuid,text,boolean,uuid),public.release_paused_campaign_claim(uuid,uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.set_durable_campaign_pause(uuid,uuid,text,boolean,uuid),public.release_paused_campaign_claim(uuid,uuid,uuid,text) to service_role;
