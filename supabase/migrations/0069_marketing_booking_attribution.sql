-- Immutable observed last-touch attribution, not proof that a message caused a booking.
create table public.marketing_booking_attributions(
 id uuid primary key default gen_random_uuid(),workspace_id uuid not null references public.workspaces(id) on delete cascade,
 booking_id uuid not null references public.bookings(id) on delete cascade,contact_id uuid not null references public.contacts(id) on delete cascade,
 booking_event_id uuid not null references public.calcom_booking_events(id) on delete cascade,
 message_id uuid not null references public.messages(id) on delete cascade,
 campaign_id uuid references public.marketing_campaign_drafts(id) on delete cascade,
 workflow_id uuid references public.automations(id) on delete cascade,step_position integer,
 channel text not null,method text not null check(method in ('click','confirmed_action','reply_after_message')),
 touch_at timestamptz not null,booked_at timestamptz not null,unique(workspace_id,booking_id),
 check((campaign_id is not null and workflow_id is null and step_position is null) or (campaign_id is null and workflow_id is not null and step_position is not null))
);
create index marketing_booking_report_lookup on public.marketing_booking_attributions(workspace_id,booked_at desc);
alter table public.marketing_booking_attributions enable row level security;
revoke all on public.marketing_booking_attributions from public,anon,authenticated;
grant select on public.marketing_booking_attributions to service_role;

create function public.attribute_marketing_booking() returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
declare touch record;
begin
 if new.event_kind<>'BOOKING_CREATED' or exists(select 1 from public.marketing_booking_attributions where workspace_id=new.workspace_id and booking_id=new.booking_id) then return new;end if;
 if exists(select 1 from public.contacts where workspace_id=new.workspace_id and id=new.contact_id and marketing_test_contact) then return new;end if;
 with candidates as materialized(
  select m.id,m.channel,m.created_at,cd.id as campaign_id,a.id as workflow_id,m.automation_step_position
  from public.messages m
  left join public.marketing_campaign_drafts cd on cd.id=m.marketing_campaign_draft_id and cd.workspace_id=m.workspace_id and cd.channel=m.channel
  left join public.automation_runs ar on ar.id=m.automation_run_id and ar.workspace_id=m.workspace_id and ar.contact_id=m.contact_id
  left join public.automations a on a.id=ar.automation_id and a.workspace_id=ar.workspace_id
  where m.workspace_id=new.workspace_id and m.contact_id=new.contact_id and m.direction='out' and m.marketing_mode='live'
   and coalesce(m.provider_id,'')<>'' and m.created_at between new.created_at-interval '30 days' and new.created_at
   and ((cd.id is not null and a.id is null) or (cd.id is null and a.id is not null and m.automation_step_position is not null))
 ), observations as(
  select c.*,e.created_at as touched,'click'::text as method from candidates c
   join public.message_events e on e.message_id=c.id and e.workspace_id=new.workspace_id and e.contact_id=new.contact_id and e.type='clicked' and not e.machine
   where e.created_at between c.created_at and new.created_at
  union all
  select c.*,r.confirmed_at,'confirmed_action' from candidates c
   join public.marketing_action_redemptions r on r.message_id=c.id and r.workspace_id=new.workspace_id and r.contact_id=new.contact_id
   join public.marketing_action_links l on l.id=r.link_id and l.workspace_id=r.workspace_id and not l.stop_marketing
   where r.confirmed_at between c.created_at and new.created_at
  union all
  -- Indicative reply association: latest accepted outbound on the same channel before the reply.
  select c.*,i.created_at,'reply_after_message' from public.messages i
   join lateral(select candidate.* from candidates candidate where candidate.channel=i.channel and candidate.created_at<=i.created_at order by candidate.created_at desc,candidate.id limit 1) c on true
   where i.workspace_id=new.workspace_id and i.contact_id=new.contact_id and i.direction='in' and not i.automatic_reply and lower(btrim(coalesce(i.body,''))) not in ('stop','unsubscribe','stopall','quit','not right now') and i.created_at between new.created_at-interval '30 days' and new.created_at
   and not exists(select 1 from public.messages newer where newer.workspace_id=new.workspace_id and newer.contact_id=new.contact_id and newer.direction='out' and newer.channel=i.channel and newer.created_at>c.created_at and newer.created_at<=i.created_at and coalesce(newer.provider_id,'')<>'')
 )
 select * into touch from observations order by touched desc,case method when 'confirmed_action' then 0 when 'click' then 1 else 2 end,id limit 1;
 if found then
  insert into public.marketing_booking_attributions(workspace_id,booking_id,contact_id,booking_event_id,message_id,campaign_id,workflow_id,step_position,channel,method,touch_at,booked_at)
  values(new.workspace_id,new.booking_id,new.contact_id,new.id,touch.id,touch.campaign_id,touch.workflow_id,case when touch.workflow_id is not null then touch.automation_step_position else null end,touch.channel,touch.method,touch.touched,new.created_at) on conflict(workspace_id,booking_id) do nothing;
 end if;
 return new;
end $$;
create trigger attribute_booking_after_receipt after insert on public.calcom_booking_events for each row execute function public.attribute_marketing_booking();

create function public.marketing_booking_report(p_workspace uuid,p_days integer)
returns jsonb language plpgsql stable security definer set search_path=public,pg_temp as $$
declare result jsonb;
begin
 if p_days is null or p_days not between 1 and 90 then raise exception 'Invalid reporting window';end if;
 with grouped as(
  select coalesce(x.campaign_id,x.workflow_id) as source_id,case when x.campaign_id is not null then 'campaign' else 'workflow' end as kind,
   coalesce(d.subject,d.wa_template,a.name,'Campaign') as title,x.step_position,x.channel,count(*) as bookings,
   count(*) filter(where x.method='click') as click_bookings,count(*) filter(where x.method='confirmed_action') as action_bookings,count(*) filter(where x.method='reply_after_message') as reply_bookings
  from public.marketing_booking_attributions x
  left join public.marketing_campaign_drafts d on d.id=x.campaign_id and d.workspace_id=x.workspace_id
  left join public.automations a on a.id=x.workflow_id and a.workspace_id=x.workspace_id
  where x.workspace_id=p_workspace and x.booked_at>=statement_timestamp()-make_interval(days=>p_days)
  group by 1,2,3,4,5
 ), page as(select * from grouped order by bookings desc,source_id,step_position,channel limit 200)
 select jsonb_build_object('rows',coalesce((select jsonb_agg(to_jsonb(page)) from page),'[]'::jsonb),'total_groups',(select count(*) from grouped),'total_bookings',coalesce((select sum(bookings) from grouped),0)) into result;
 return result;
end $$;
revoke all on function public.attribute_marketing_booking(),public.marketing_booking_report(uuid,integer) from public,anon,authenticated;
grant execute on function public.marketing_booking_report(uuid,integer) to service_role;
