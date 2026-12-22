-- A finite recurrence is explicitly approved and released as a series of independent durable campaigns.
create table public.marketing_campaign_series(
 id uuid primary key default gen_random_uuid(),workspace_id uuid not null references public.workspaces(id) on delete cascade,
 request_key uuid not null,source_draft_id uuid not null references public.marketing_campaign_drafts(id),
 channel text not null check(channel in ('email','whatsapp')),cadence text not null check(cadence in ('weekly','fortnightly','monthly')),
 first_local timestamp not null,occurrences integer not null check(occurrences between 2 and 12),
 status text not null default 'draft' check(status in ('draft','approved','released','cancelled')),
 created_by uuid not null,approved_by uuid,released_by uuid,created_at timestamptz not null default now(),approved_at timestamptz,released_at timestamptz,
 unique(workspace_id,request_key)
);
alter table public.marketing_campaign_drafts add column series_id uuid references public.marketing_campaign_series(id),add column series_position integer,
 add constraint marketing_series_position_check check((series_id is null and series_position is null) or (series_id is not null and series_position between 1 and 12)),
 add constraint marketing_series_position_unique unique(series_id,series_position);
alter table public.marketing_campaign_series enable row level security;
revoke all on public.marketing_campaign_series from public,anon,authenticated;
grant select on public.marketing_campaign_series to service_role;
create function public.create_marketing_campaign_series(p_workspace uuid,p_key uuid,p_source uuid,p_actor uuid,p_cadence text,p_first timestamp,p_count integer)
returns uuid language plpgsql security definer set search_path=public,pg_temp as $$
declare d public.marketing_campaign_drafts%rowtype;s public.marketing_campaign_series%rowtype;i integer;due timestamptz;local_due timestamp;new_id uuid;
begin
 if p_key is null or p_actor is null or p_count is null or p_count not between 2 and 12 or p_cadence is null or p_cadence not in ('weekly','fortnightly','monthly') or p_first is null or not isfinite(p_first) then raise exception 'Invalid campaign series';end if;
 perform pg_advisory_xact_lock(hashtextextended(p_workspace::text||':series:'||p_key::text,0));
 select * into s from public.marketing_campaign_series where workspace_id=p_workspace and request_key=p_key;
 if found then
  if s.source_draft_id<>p_source or s.cadence<>p_cadence or s.first_local<>p_first or s.occurrences<>p_count then raise exception 'Series request conflicts';end if;
  return s.id;
 end if;
 select * into d from public.marketing_campaign_drafts where workspace_id=p_workspace and id=p_source and channel in ('email','whatsapp') and status<>'cancelled' for share;
 if not found then raise exception 'Source campaign unavailable';end if;
 if d.list_id is not null then perform 1 from public.smart_lists where workspace_id=p_workspace and id=d.list_id and filter=d.list_filter for share;if not found then raise exception 'Source audience changed';end if;end if;
 insert into public.marketing_campaign_series(workspace_id,request_key,source_draft_id,channel,cadence,first_local,occurrences,created_by)
 values(p_workspace,p_key,p_source,d.channel,p_cadence,p_first,p_count,p_actor) returning * into s;
 for i in 0..p_count-1 loop
  local_due:=p_first+case p_cadence when 'monthly' then make_interval(months=>i) when 'weekly' then make_interval(days=>7*i) else make_interval(days=>14*i) end;
  due:=local_due at time zone 'Europe/London';
  if due<=clock_timestamp() or due>clock_timestamp()+interval '18 months' or (due at time zone 'Europe/London')<>local_due then raise exception 'Series date outside bound or invalid local time';end if;
  -- Reject ambiguous autumn clock-change hour instead of silently choosing an offset.
  if ((due-interval '1 hour') at time zone 'Europe/London')=local_due or ((due+interval '1 hour') at time zone 'Europe/London')=local_due then raise exception 'Ambiguous local time';end if;
  new_id:=public.save_marketing_campaign_draft(p_workspace,gen_random_uuid(),p_actor,d.channel,d.source_tag,d.list_id,d.subject,d.body,d.wa_template,d.wa_lang,due);
  update public.marketing_campaign_drafts set series_id=s.id,series_position=i+1 where id=new_id and workspace_id=p_workspace;
 end loop;
 return s.id;
end $$;
create function public.transition_campaign_series(p_workspace uuid,p_series uuid,p_actor uuid,p_action text)
returns boolean language plpgsql security definer set search_path=public,pg_temp as $$
declare s public.marketing_campaign_series%rowtype;d record;n integer:=0;
begin
 if p_actor is null or p_action is null or p_action not in ('approve','release','cancel') then return false;end if;
 select * into s from public.marketing_campaign_series where workspace_id=p_workspace and id=p_series for update;
 if not found then return false;end if;
 if (p_action='approve' and s.status='approved') or (p_action='release' and s.status='released') or (p_action='cancel' and s.status='cancelled') then return true;end if;
 if (p_action='approve' and s.status<>'draft') or (p_action='release' and s.status<>'approved') or (p_action='cancel' and s.status not in ('draft','approved')) then return false;end if;
 for d in select id,status,due_at from public.marketing_campaign_drafts where workspace_id=p_workspace and series_id=s.id order by series_position for update loop
  n:=n+1;
  if p_action='release' then
   if d.status<>'approved' then raise exception 'Series membership changed';end if;
   if s.channel='email' then perform public.release_marketing_campaign_draft(p_workspace,d.id,p_actor,'pilot');
   else perform public.release_whatsapp_campaign(p_workspace,d.id,p_actor);end if;
  elsif not public.transition_marketing_campaign_draft(p_workspace,d.id,p_actor,p_action) then raise exception 'Series approval or cancellation failed';end if;
 end loop;
 if n<>s.occurrences then raise exception 'Series incomplete';end if;
 update public.marketing_campaign_series set status=case p_action when 'approve' then 'approved' when 'release' then 'released' else 'cancelled' end,
 approved_by=case when p_action='approve' then p_actor else approved_by end,approved_at=case when p_action='approve' then now() else approved_at end,
 released_by=case when p_action='release' then p_actor else released_by end,released_at=case when p_action='release' then now() else released_at end where id=s.id;
 return true;
end $$;
-- Cancel every remaining queue in a released series; completed and uncertain receipts remain.
create function public.cancel_campaign_series_remaining(p_workspace uuid,p_series uuid,p_actor uuid)
returns integer language plpgsql security definer set search_path=public,pg_temp as $$
declare s public.marketing_campaign_series%rowtype;d record;n integer:=0;
begin
 if p_actor is null then raise exception 'Actor required';end if;
 select * into s from public.marketing_campaign_series where workspace_id=p_workspace and id=p_series and status='released' for update;
 if not found then raise exception 'Released series unavailable';end if;
 for d in select delivery_id,delivery_kind from public.marketing_campaign_drafts where workspace_id=p_workspace and series_id=s.id and status='released' order by series_position loop
  if (d.delivery_kind='pilot' and public.cancel_pilot_email_campaign(p_workspace,d.delivery_id)) or (d.delivery_kind='whatsapp_queue' and exists(select 1 from public.whatsapp_campaign_batches b where b.id=d.delivery_id and b.workspace_id=p_workspace and (b.status='pending' or (b.status='prepared' and exists(select 1 from public.whatsapp_campaign_recipients r where r.batch_id=b.id and r.workspace_id=p_workspace and r.status in ('queued','sending'))))) and public.cancel_whatsapp_campaign(p_workspace,d.delivery_id)) then n:=n+1;end if;
 end loop;
 update public.marketing_campaign_series set status='cancelled' where id=s.id;
 return n;
end $$;
revoke all on function public.create_marketing_campaign_series(uuid,uuid,uuid,uuid,text,timestamp,integer),public.transition_campaign_series(uuid,uuid,uuid,text),public.cancel_campaign_series_remaining(uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.create_marketing_campaign_series(uuid,uuid,uuid,uuid,text,timestamp,integer),public.transition_campaign_series(uuid,uuid,uuid,text),public.cancel_campaign_series_remaining(uuid,uuid,uuid) to service_role;
