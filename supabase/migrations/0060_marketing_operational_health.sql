-- A non-tenant-specific worker heartbeat contains only operational timestamps and result classes.
create table public.marketing_worker_health(
 worker text primary key check(worker in ('automations','email_campaign','whatsapp_campaign')),
 started_at timestamptz not null,finished_at timestamptz not null,
 result text not null check(result in ('ok','degraded','paused','failed')),last_ok_at timestamptz
);
alter table public.marketing_worker_health enable row level security;
revoke all on public.marketing_worker_health from public,anon,authenticated;
grant select on public.marketing_worker_health to service_role;
create function public.record_marketing_worker_result(p_worker text,p_started timestamptz,p_result text)
returns boolean language plpgsql security definer set search_path=public,pg_temp as $$
begin
 if p_worker is null or p_worker not in ('automations','email_campaign','whatsapp_campaign') or p_result is null or p_result not in ('ok','degraded','paused','failed') or p_started is null or p_started>clock_timestamp()+interval '1 minute' or p_started<clock_timestamp()-interval '1 day' then return false;end if;
 insert into public.marketing_worker_health(worker,started_at,finished_at,result,last_ok_at) values(p_worker,p_started,clock_timestamp(),p_result,case when p_result='ok' then clock_timestamp() else null end)
 on conflict(worker) do update set started_at=excluded.started_at,finished_at=excluded.finished_at,result=excluded.result,last_ok_at=coalesce(excluded.last_ok_at,marketing_worker_health.last_ok_at)
 where excluded.started_at>=marketing_worker_health.started_at;
 return found;
end $$;
create function public.marketing_health_summary(p_workspace uuid)
returns jsonb language sql stable security definer set search_path=public,pg_temp as $$
 select jsonb_build_object(
  'as_of',statement_timestamp(),
  'reply_pending',(select count(*) from public.marketing_reply_events where workspace_id=p_workspace and processed_at is null),
  'reply_retrying',(select count(*) from public.marketing_reply_events where workspace_id=p_workspace and processed_at is null and attempts>0),
  'reply_oldest',(select min(created_at) from public.marketing_reply_events where workspace_id=p_workspace and processed_at is null),
  'engagement_pending',(select count(*) from public.marketing_email_engagement_events where workspace_id=p_workspace and processed_at is null),
  'engagement_retrying',(select count(*) from public.marketing_email_engagement_events where workspace_id=p_workspace and processed_at is null and attempts>0),
  'engagement_oldest',(select min(created_at) from public.marketing_email_engagement_events where workspace_id=p_workspace and processed_at is null),
  'workflow_due',(select count(*) from public.automation_runs where workspace_id=p_workspace and status='active' and next_run_at<=statement_timestamp()),
  'email_queued',(select count(*) from public.campaign_batch_recipients where workspace_id=p_workspace and status='queued'),
  'email_unknown',(select count(*) from public.campaign_batch_recipients where workspace_id=p_workspace and status='unknown'),
  'whatsapp_queued',(select count(*) from public.whatsapp_campaign_recipients where workspace_id=p_workspace and status='queued'),
  'whatsapp_unknown',(select count(*) from public.whatsapp_campaign_recipients where workspace_id=p_workspace and status='unknown'),
  'workers',coalesce((select jsonb_agg(to_jsonb(h) order by worker) from public.marketing_worker_health h),'[]'::jsonb)
 );
$$;
revoke all on function public.record_marketing_worker_result(text,timestamptz,text),public.marketing_health_summary(uuid) from public,anon,authenticated;
grant execute on function public.record_marketing_worker_result(text,timestamptz,text),public.marketing_health_summary(uuid) to service_role;
