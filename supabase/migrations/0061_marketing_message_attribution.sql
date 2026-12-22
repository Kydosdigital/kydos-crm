-- Preserve the actual mode and originating campaign on the outbound audit record.
alter table public.messages add column marketing_mode text check(marketing_mode in ('live','test')),
 add column marketing_campaign_draft_id uuid references public.marketing_campaign_drafts(id) on delete set null,
 add column marketing_campaign_test_id uuid references public.marketing_campaign_tests(id) on delete set null,
 add constraint message_campaign_test_mode_check check(marketing_campaign_test_id is null or (marketing_mode is not distinct from 'test' and marketing_campaign_draft_id is not null));
create index messages_marketing_performance on public.messages(workspace_id,created_at desc) where direction='out' and marketing_mode='live';
create index messages_campaign_attribution on public.messages(workspace_id,marketing_campaign_draft_id) where marketing_campaign_draft_id is not null;
-- Report at message level, not raw event count. Only explicitly live-marked outbound records count.
create function public.marketing_performance(p_workspace uuid,p_days integer default 30)
returns jsonb language plpgsql stable security definer set search_path=public,pg_temp as $$
declare report jsonb;
begin
 if p_days is null or p_days not between 1 and 90 then raise exception 'Invalid reporting window';end if;
 with msg as materialized (
  select m.*,coalesce(m.provider_id<>'',false) as accepted,
    exists(select 1 from public.message_events e where e.workspace_id=m.workspace_id and e.message_id=m.id and e.contact_id=m.contact_id and not e.machine and e.type in ('opened','read')) as opened,
    exists(select 1 from public.message_events e where e.workspace_id=m.workspace_id and e.message_id=m.id and e.contact_id=m.contact_id and not e.machine and e.type='clicked') as clicked,
    (m.status='delivered' or exists(select 1 from public.message_events e where e.workspace_id=m.workspace_id and e.message_id=m.id and e.contact_id=m.contact_id and e.type='delivered')) as delivered,
    exists(select 1 from public.marketing_action_redemptions r where r.workspace_id=m.workspace_id and r.message_id=m.id and r.contact_id=m.contact_id) as confirmed
  from public.messages m where m.workspace_id=p_workspace and m.direction='out' and m.marketing_mode='live' and m.created_at>=statement_timestamp()-make_interval(days=>p_days)
 ),
 breakdown as (
  select 'workflow'::text as kind,a.id as source_id,a.name as title,m.automation_step_position as step,m.channel,count(*) as records,
   count(*) filter(where accepted) as accepted,count(*) filter(where accepted and delivered) as delivered,
   count(*) filter(where accepted and opened) as opened,count(*) filter(where accepted and clicked) as clicked,
   count(*) filter(where accepted and confirmed) as confirmed,count(*) filter(where not accepted and m.status='failed') as not_confirmed,
   count(*) filter(where not accepted and m.status='queued') as queued
  from msg m join public.automation_runs r on r.id=m.automation_run_id and r.workspace_id=m.workspace_id and r.contact_id=m.contact_id
  join public.automations a on a.id=r.automation_id and a.workspace_id=m.workspace_id
  group by a.id,a.name,m.automation_step_position,m.channel
  union all
  select 'campaign',d.id,coalesce(d.subject,d.wa_template,'SMS campaign'),null::integer,m.channel,count(*),
   count(*) filter(where accepted),count(*) filter(where accepted and delivered),count(*) filter(where accepted and opened),count(*) filter(where accepted and clicked),
   count(*) filter(where accepted and confirmed),count(*) filter(where not accepted and m.status='failed'),count(*) filter(where not accepted and m.status='queued')
  from msg m join public.marketing_campaign_drafts d on d.id=m.marketing_campaign_draft_id and d.workspace_id=m.workspace_id and d.channel=m.channel
  group by d.id,d.subject,d.wa_template,m.channel
 ), page as (select * from breakdown order by kind,records desc,source_id,step,channel limit 200)
 select jsonb_build_object('rows',coalesce((select jsonb_agg(to_jsonb(p) order by p.kind,p.records desc,p.source_id,p.step,p.channel) from page p),'[]'::jsonb),
  'total_groups',(select count(*) from breakdown),'window_days',p_days) into report;
 return report;
end $$;
revoke all on function public.marketing_performance(uuid,integer) from public,anon,authenticated;
grant execute on function public.marketing_performance(uuid,integer) to service_role;
