-- An approved WhatsApp campaign can be handed to a durable recipient queue.
alter table public.marketing_campaign_drafts drop constraint marketing_campaign_drafts_delivery_kind_check;
alter table public.marketing_campaign_drafts add constraint marketing_campaign_drafts_delivery_kind_check check(delivery_kind in ('pilot','legacy','whatsapp_queue'));
create table public.whatsapp_campaign_batches(
 id uuid primary key references public.marketing_campaign_drafts(id),workspace_id uuid not null references public.workspaces(id) on delete cascade,
 due_at timestamptz not null,status text not null default 'pending' check(status in ('pending','prepared','cancelled','blocked')),
 created_at timestamptz not null default clock_timestamp(),last_error text
);
create table public.whatsapp_campaign_recipients(
 id uuid primary key default gen_random_uuid(),batch_id uuid not null references public.whatsapp_campaign_batches(id) on delete cascade,
 workspace_id uuid not null references public.workspaces(id) on delete cascade,contact_id uuid not null,destination text,
 status text not null check(status in ('queued','sending','sent','excluded','failed','unknown')),
 claim_token uuid,claim_expires_at timestamptz,retry_after timestamptz,provider_id text,reason text,created_at timestamptz not null default clock_timestamp(),
 unique(batch_id,contact_id)
);
create index whatsapp_campaign_batches_due on public.whatsapp_campaign_batches(workspace_id,due_at) where status in ('pending','prepared');
create index whatsapp_campaign_recipients_due on public.whatsapp_campaign_recipients(workspace_id,batch_id,status,retry_after);
alter table public.whatsapp_campaign_batches enable row level security;
alter table public.whatsapp_campaign_recipients enable row level security;
revoke all on public.whatsapp_campaign_batches,public.whatsapp_campaign_recipients from public,anon,authenticated;
grant select on public.whatsapp_campaign_batches,public.whatsapp_campaign_recipients to service_role;

create function public.release_whatsapp_campaign(p_workspace uuid,p_draft uuid,p_actor uuid)
returns uuid language plpgsql security definer set search_path=public,pg_temp as $$
declare d public.marketing_campaign_drafts%rowtype;
begin
 if p_actor is null then raise exception 'Actor required';end if;
 select * into d from public.marketing_campaign_drafts where workspace_id=p_workspace and id=p_draft and channel='whatsapp' for update;
 if not found then raise exception 'Campaign unavailable';end if;
 if d.status='released' and d.delivery_kind='whatsapp_queue' then return d.delivery_id;end if;
 if d.status<>'approved' or (d.due_at is not null and d.due_at<=clock_timestamp()) then raise exception 'Campaign not approved or schedule elapsed';end if;
 if d.list_id is not null and not exists(select 1 from public.smart_lists where workspace_id=p_workspace and id=d.list_id and filter=d.list_filter) then raise exception 'List changed';end if;
 insert into public.whatsapp_campaign_batches(id,workspace_id,due_at) values(d.id,p_workspace,coalesce(d.due_at,clock_timestamp()));
 update public.marketing_campaign_drafts set status='released',released_by=p_actor,released_at=clock_timestamp(),delivery_kind='whatsapp_queue',delivery_id=d.id where id=d.id;
 return d.id;
end $$;

create function public.prepare_due_whatsapp_campaign(p_workspace uuid)
returns uuid language plpgsql security definer set search_path=public,pg_temp as $$
declare b public.whatsapp_campaign_batches%rowtype;d public.marketing_campaign_drafts%rowtype;n integer;
begin
 select * into b from public.whatsapp_campaign_batches where workspace_id=p_workspace and status='pending' and due_at<=clock_timestamp() order by due_at,id limit 1 for update skip locked;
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

create function public.claim_whatsapp_campaign_recipient(p_workspace uuid)
returns setof public.whatsapp_campaign_recipients language sql security definer set search_path=public,pg_temp as $$
 with chosen as(
  select r.id from public.whatsapp_campaign_recipients r join public.whatsapp_campaign_batches b on b.id=r.batch_id and b.workspace_id=r.workspace_id
  where r.workspace_id=p_workspace and r.status='queued' and r.claim_token is null and (r.retry_after is null or r.retry_after<=clock_timestamp()) and b.status='prepared' and b.due_at<=clock_timestamp()
  order by b.due_at,r.created_at,r.id limit 1 for update of r skip locked
 )
 update public.whatsapp_campaign_recipients r set status='sending',claim_token=gen_random_uuid(),claim_expires_at=clock_timestamp()+interval '10 minutes',retry_after=null from chosen where r.id=chosen.id returning r.*;
$$;
create function public.preflight_whatsapp_campaign_recipient(p_workspace uuid,p_recipient uuid,p_token uuid)
returns text language sql security definer set search_path=public,pg_temp as $$
 select coalesce((select case when c.id is null or not public.marketing_dispatch_allowed(p_workspace,c.id,'whatsapp',r.destination,false)
 or not coalesce(case when d.list_id is null then c.tags @> array[d.source_tag] else exists(select 1 from public.smart_lists l where l.workspace_id=p_workspace and l.id=d.list_id and l.filter=d.list_filter) and public.pilot_list_matches(c,d.list_filter,statement_timestamp()) end,false)
 then 'excluded' else 'ready' end
 from public.whatsapp_campaign_recipients r join public.whatsapp_campaign_batches b on b.id=r.batch_id and b.workspace_id=r.workspace_id
 join public.marketing_campaign_drafts d on d.id=b.id and d.workspace_id=b.workspace_id and d.status='released' and d.delivery_kind='whatsapp_queue' and d.delivery_id=b.id
 left join public.contacts c on c.id=r.contact_id and c.workspace_id=r.workspace_id
 where r.workspace_id=p_workspace and r.id=p_recipient and r.claim_token=p_token and r.status='sending' and r.claim_expires_at>clock_timestamp() and b.status='prepared'),'lost');
$$;
create function public.finish_whatsapp_campaign_recipient(p_workspace uuid,p_recipient uuid,p_token uuid,p_result text,p_provider_id text default null,p_daily boolean default false)
returns boolean language plpgsql security definer set search_path=public,pg_temp as $$
begin
 if p_result is null or p_result not in ('sent','excluded','failed','unknown','deferred') or (p_result='sent' and nullif(btrim(p_provider_id),'') is null) then return false;end if;
 update public.whatsapp_campaign_recipients r set status=case when p_result='deferred' then 'queued' else p_result end,
 claim_token=null,claim_expires_at=null,provider_id=case when p_result='sent' then p_provider_id else null end,
 retry_after=case when p_result='deferred' then clock_timestamp()+case when p_daily then interval '24 hours' else interval '1 hour' end else null end,
 reason=case when p_result='deferred' then 'Sending limit reached' when p_result='unknown' then 'Provider outcome unconfirmed; do not retry automatically' when p_result='excluded' then 'Recipient no longer eligible' when p_result='failed' then 'Dispatch could not start' else null end
 where r.workspace_id=p_workspace and r.id=p_recipient and r.claim_token=p_token and r.status='sending' and r.claim_expires_at>clock_timestamp()
 and exists(select 1 from public.whatsapp_campaign_batches b where b.id=r.batch_id and b.workspace_id=p_workspace and b.status='prepared');
 return found;
end $$;
create function public.quarantine_whatsapp_campaign_claims(p_workspace uuid)
returns integer language plpgsql security definer set search_path=public,pg_temp as $$
declare n integer;
begin
 update public.whatsapp_campaign_recipients set status='unknown',claim_token=null,claim_expires_at=null,reason='Expired claim; reconcile before retry'
 where workspace_id=p_workspace and status='sending' and claim_expires_at<=clock_timestamp();
 get diagnostics n=row_count;return n;
end $$;
create function public.cancel_whatsapp_campaign(p_workspace uuid,p_batch uuid)
returns boolean language plpgsql security definer set search_path=public,pg_temp as $$
begin
 update public.whatsapp_campaign_batches set status='cancelled' where workspace_id=p_workspace and id=p_batch and status in ('pending','prepared');
 if not found then return false;end if;
 update public.whatsapp_campaign_recipients set status=case when status='sending' then 'unknown' else 'excluded' end,claim_token=null,claim_expires_at=null,retry_after=null,reason='Cancelled; reconcile in-flight messages' where workspace_id=p_workspace and batch_id=p_batch and status in ('queued','sending');
 return true;
end $$;
create function public.list_whatsapp_campaigns(p_workspace uuid)
returns table(id uuid,subject text,due_at timestamptz,batch_status text,last_error text,queued bigint,sending bigint,sent bigint,excluded bigint,failed bigint,unknown bigint)
language sql security definer set search_path=public,pg_temp as $$
 select b.id,d.wa_template,b.due_at,b.status,b.last_error,count(*) filter(where r.status='queued'),count(*) filter(where r.status='sending'),count(*) filter(where r.status='sent'),count(*) filter(where r.status='excluded'),count(*) filter(where r.status='failed'),count(*) filter(where r.status='unknown')
 from public.whatsapp_campaign_batches b join public.marketing_campaign_drafts d on d.id=b.id and d.workspace_id=b.workspace_id
 left join public.whatsapp_campaign_recipients r on r.batch_id=b.id and r.workspace_id=b.workspace_id where b.workspace_id=p_workspace group by b.id,d.wa_template order by b.due_at desc limit 30;
$$;
revoke all on function public.release_whatsapp_campaign(uuid,uuid,uuid),public.prepare_due_whatsapp_campaign(uuid),public.claim_whatsapp_campaign_recipient(uuid),public.preflight_whatsapp_campaign_recipient(uuid,uuid,uuid),public.finish_whatsapp_campaign_recipient(uuid,uuid,uuid,text,text,boolean),public.quarantine_whatsapp_campaign_claims(uuid),public.cancel_whatsapp_campaign(uuid,uuid),public.list_whatsapp_campaigns(uuid) from public,anon,authenticated;
grant execute on function public.release_whatsapp_campaign(uuid,uuid,uuid),public.prepare_due_whatsapp_campaign(uuid),public.claim_whatsapp_campaign_recipient(uuid),public.preflight_whatsapp_campaign_recipient(uuid,uuid,uuid),public.finish_whatsapp_campaign_recipient(uuid,uuid,uuid,text,text,boolean),public.quarantine_whatsapp_campaign_claims(uuid),public.cancel_whatsapp_campaign(uuid,uuid),public.list_whatsapp_campaigns(uuid) to service_role;
