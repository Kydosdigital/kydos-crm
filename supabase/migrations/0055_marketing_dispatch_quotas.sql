-- Shared rolling quotas for automated and bulk marketing, not one quota per job.
create table public.marketing_rate_limits(
 workspace_id uuid not null references public.workspaces(id) on delete cascade,channel text not null check(channel in ('email','sms','whatsapp')),
 hourly_limit integer not null check(hourly_limit between 0 and 1000),daily_limit integer not null check(daily_limit between 0 and 10000),
 updated_by uuid not null,updated_at timestamptz not null default now(),primary key(workspace_id,channel),check(hourly_limit<=daily_limit)
);
create table public.marketing_dispatch_reservations(
 workspace_id uuid not null references public.workspaces(id) on delete cascade,channel text not null check(channel in ('email','sms','whatsapp')),
 message_id uuid not null, reserved_at timestamptz not null default clock_timestamp(),primary key(workspace_id,message_id)
);
create index marketing_dispatch_reservation_window on public.marketing_dispatch_reservations(workspace_id,channel,reserved_at desc);
alter table public.marketing_rate_limits enable row level security;
alter table public.marketing_dispatch_reservations enable row level security;
revoke all on public.marketing_rate_limits,public.marketing_dispatch_reservations from public,anon,authenticated;
grant select,insert,update on public.marketing_rate_limits to service_role;
grant select,insert on public.marketing_dispatch_reservations to service_role;
create function public.reserve_marketing_dispatch(p_workspace uuid,p_contact uuid,p_message uuid,p_channel text,p_destination text,p_test_only boolean)
returns text language plpgsql security definer set search_path=public,pg_temp as $$
declare h integer;d integer;hour_used integer;day_used integer;at_time timestamptz;
begin
 if p_channel is null or p_channel not in ('email','sms','whatsapp') or p_test_only is null then return 'blocked';end if;
 -- Serialize quota reservations and config updates for this exact workspace/channel.
 perform pg_advisory_xact_lock(hashtextextended('marketing-quota:'||p_workspace::text||':'||p_channel,0));
 if not public.marketing_dispatch_allowed(p_workspace,p_contact,p_channel,p_destination,p_test_only) then return 'blocked';end if;
 if not exists(select 1 from public.messages m where m.id=p_message and m.workspace_id=p_workspace and m.contact_id=p_contact and m.channel=case when p_channel='email' then 'email' else p_channel end and m.direction='out' and m.status='queued') then return 'blocked';end if;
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
create function public.set_marketing_rate_limit(p_workspace uuid,p_channel text,p_hour integer,p_day integer,p_actor uuid)
returns boolean language plpgsql security definer set search_path=public,pg_temp as $$
begin
 if p_actor is null or p_channel not in ('email','sms','whatsapp') or p_channel is null or p_hour is null or p_day is null or p_hour not between 0 and 1000 or p_day not between p_hour and 10000 then return false;end if;
 perform pg_advisory_xact_lock(hashtextextended('marketing-quota:'||p_workspace::text||':'||p_channel,0));
 insert into public.marketing_rate_limits(workspace_id,channel,hourly_limit,daily_limit,updated_by) values(p_workspace,p_channel,p_hour,p_day,p_actor)
 on conflict(workspace_id,channel) do update set hourly_limit=excluded.hourly_limit,daily_limit=excluded.daily_limit,updated_by=excluded.updated_by,updated_at=clock_timestamp();
 return true;
end $$;
revoke all on function public.reserve_marketing_dispatch(uuid,uuid,uuid,text,text,boolean),public.set_marketing_rate_limit(uuid,text,integer,integer,uuid) from public,anon,authenticated;
grant execute on function public.reserve_marketing_dispatch(uuid,uuid,uuid,text,text,boolean),public.set_marketing_rate_limit(uuid,text,integer,integer,uuid) to service_role;

-- Only a known pre-provider quota deferral may requeue an owned email claim.
alter table public.campaign_batch_recipients add column retry_after timestamptz;
create or replace function public.claim_pilot_email_recipient(p_workspace uuid)
returns setof public.campaign_batch_recipients language sql security definer set search_path=public,pg_temp as $$
 with chosen as (
  select r.id from public.campaign_batch_recipients r join public.campaign_batches b on b.id=r.batch_id and b.workspace_id=r.workspace_id
  where r.workspace_id=p_workspace and b.dispatch_key is not null and b.status='prepared' and r.status='queued' and r.claim_token is null and coalesce(b.dispatch_due_at,b.created_at)<=clock_timestamp() and (r.retry_after is null or r.retry_after<=clock_timestamp())
  order by coalesce(b.dispatch_due_at,b.created_at),r.created_at,r.id limit 1 for update of r skip locked
 ) update public.campaign_batch_recipients r set status='sending',claim_token=gen_random_uuid(),claim_started_at=clock_timestamp(),claim_expires_at=clock_timestamp()+interval '10 minutes',attempt_count=r.attempt_count+1,updated_at=clock_timestamp(),retry_after=null from chosen where r.id=chosen.id returning r.*;
$$;
create function public.defer_pilot_email_recipient(p_workspace uuid,p_recipient uuid,p_token uuid,p_daily boolean)
returns boolean language plpgsql security definer set search_path=public,pg_temp as $$
begin
 update public.campaign_batch_recipients r set status='queued',claim_token=null,claim_started_at=null,claim_expires_at=null,retry_after=clock_timestamp()+case when p_daily then interval '24 hours' else interval '1 hour' end,updated_at=clock_timestamp(),last_error='Deferred by marketing sending limit',attempt_count=greatest(0,attempt_count-1)
 where r.id=p_recipient and r.workspace_id=p_workspace and r.status='sending' and r.claim_token=p_token and r.claim_expires_at>clock_timestamp() and exists(select 1 from public.campaign_batches b where b.id=r.batch_id and b.workspace_id=p_workspace and b.status='prepared' and b.dispatch_key is not null);
 return found;
end $$;
revoke all on function public.defer_pilot_email_recipient(uuid,uuid,uuid,boolean) from public,anon,authenticated;
grant execute on function public.defer_pilot_email_recipient(uuid,uuid,uuid,boolean) to service_role;
