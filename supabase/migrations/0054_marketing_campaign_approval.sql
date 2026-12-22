-- Draft, approve and release are separate actions. Approval never sends.
create table public.marketing_campaign_drafts(
 id uuid primary key default gen_random_uuid(),workspace_id uuid not null references public.workspaces(id) on delete cascade,
 request_key uuid not null,created_by uuid not null,created_at timestamptz not null default now(),
 channel text not null check(channel in ('email','sms','whatsapp')),source_tag text,list_id uuid,list_filter jsonb,
 subject text,body text,wa_template text,wa_lang text,due_at timestamptz,
 status text not null default 'draft' check(status in ('draft','approved','released','cancelled')),
 approved_by uuid,approved_at timestamptz,released_by uuid,released_at timestamptz,delivery_kind text check(delivery_kind in ('pilot','legacy')),delivery_id uuid,
 unique(workspace_id,request_key),check((source_tag is not null and list_id is null and list_filter is null) or (source_tag is null and list_id is not null and list_filter is not null)),
 check((status in ('draft','cancelled')) or (approved_by is not null and approved_at is not null)),
 check(status<>'released' or (released_by is not null and released_at is not null and delivery_kind is not null and delivery_id is not null))
);
alter table public.marketing_campaign_drafts enable row level security;
revoke all on public.marketing_campaign_drafts from public,anon,authenticated;
grant select,insert,update on public.marketing_campaign_drafts to service_role;
create index marketing_campaign_drafts_recent on public.marketing_campaign_drafts(workspace_id,created_at desc);
-- Prevent ordinary client writes from bypassing the new approval gate. Existing schedules keep their previous status.
revoke insert,update,delete on public.scheduled_sends from anon,authenticated;

create function public.save_marketing_campaign_draft(p_workspace uuid,p_key uuid,p_actor uuid,p_channel text,p_tag text,p_list uuid,p_subject text,p_body text,p_template text,p_language text,p_due timestamptz)
returns uuid language plpgsql security definer set search_path=public,pg_temp as $$
declare d public.marketing_campaign_drafts%rowtype; f jsonb;
begin
 if p_key is null or p_actor is null or p_channel is null or p_channel not in ('email','sms','whatsapp') or ((p_tag is null)=(p_list is null)) or (p_tag is not null and length(btrim(p_tag)) not between 1 and 100) or (p_due is not null and p_due<=clock_timestamp()) then raise exception 'Invalid draft';end if;
 if p_channel='email' and (p_subject is null or length(btrim(p_subject)) not between 1 and 250) then raise exception 'Email subject required';end if;
 if p_channel in ('email','sms') and (p_body is null or length(btrim(p_body)) not between 1 and 20000) then raise exception 'Message required';end if;
 if p_channel='whatsapp' and (p_template is null or p_template !~ '^[a-z0-9_]+$' or p_language is null or p_language !~ '^[a-z]{2,3}(_[A-Z]{2})?$') then raise exception 'Approved template name and language required';end if;
 if length(coalesce(p_body,''))>20000 then raise exception 'Message too long';end if;
 if p_list is not null then select filter into f from public.smart_lists where id=p_list and workspace_id=p_workspace; if not found then raise exception 'List unavailable';end if;perform public.validate_pilot_list_filter(f);end if;
 insert into public.marketing_campaign_drafts(workspace_id,request_key,created_by,channel,source_tag,list_id,list_filter,subject,body,wa_template,wa_lang,due_at)
 values(p_workspace,p_key,p_actor,p_channel,btrim(p_tag),p_list,f,p_subject,p_body,p_template,p_language,p_due) on conflict(workspace_id,request_key) do nothing;
 select * into d from public.marketing_campaign_drafts where workspace_id=p_workspace and request_key=p_key;
 if d.channel is distinct from p_channel or d.source_tag is distinct from btrim(p_tag) or d.list_id is distinct from p_list or d.list_filter is distinct from f or d.subject is distinct from p_subject or d.body is distinct from p_body or d.wa_template is distinct from p_template or d.wa_lang is distinct from p_language or d.due_at is distinct from p_due then raise exception 'Draft key conflicts with a different payload';end if;
 return d.id;
end $$;
create function public.transition_marketing_campaign_draft(p_workspace uuid,p_draft uuid,p_actor uuid,p_action text)
returns boolean language plpgsql security definer set search_path=public,pg_temp as $$
declare d public.marketing_campaign_drafts%rowtype;
begin
 if p_actor is null or p_action not in ('approve','withdraw','cancel') or p_action is null then return false;end if;
 select * into d from public.marketing_campaign_drafts where id=p_draft and workspace_id=p_workspace for update;
 if not found then return false;end if;
 if p_action='approve' and d.status='draft' then
  if d.list_id is not null and not exists(select 1 from public.smart_lists where id=d.list_id and workspace_id=p_workspace and filter=d.list_filter) then return false;end if;
  if d.due_at is not null and d.due_at<=clock_timestamp() then return false;end if;
  update public.marketing_campaign_drafts set status='approved',approved_by=p_actor,approved_at=clock_timestamp() where id=d.id;
 elsif p_action='withdraw' and d.status='approved' then
  update public.marketing_campaign_drafts set status='draft',approved_by=null,approved_at=null where id=d.id;
 elsif p_action='cancel' and d.status in ('draft','approved') then
  update public.marketing_campaign_drafts set status='cancelled' where id=d.id;
 else return false;end if;
 return true;
end $$;
-- One transaction locks approved content and hands it to exactly one existing dispatch queue.
-- No provider runs here. A repeated release returns the same delivery reference.
create function public.release_marketing_campaign_draft(p_workspace uuid,p_draft uuid,p_actor uuid,p_delivery text)
returns uuid language plpgsql security definer set search_path=public,pg_temp as $$
declare d public.marketing_campaign_drafts%rowtype; result uuid;
begin
 if p_actor is null or p_delivery is null or p_delivery not in ('pilot','legacy') then raise exception 'Invalid release';end if;
 select * into d from public.marketing_campaign_drafts where id=p_draft and workspace_id=p_workspace for update;
 if not found then raise exception 'Draft unavailable';end if;
 if d.status='released' then return d.delivery_id;end if;
 if d.status<>'approved' then raise exception 'Campaign is not approved';end if;
 if d.due_at is not null and d.due_at<=clock_timestamp() then raise exception 'Approved schedule has elapsed';end if;
 if d.list_id is not null then
  perform 1 from public.smart_lists where id=d.list_id and workspace_id=p_workspace and filter=d.list_filter for share;
  if not found then raise exception 'Audience changed since approval';end if;
 end if;
 if p_delivery='pilot' then
  if d.channel<>'email' then raise exception 'Email queue only accepts email';end if;
  if d.list_id is not null then result:=public.enqueue_pilot_email_list_campaign(p_workspace,d.id,d.list_id,d.subject,d.body,d.due_at);
  else result:=public.enqueue_pilot_email_campaign(p_workspace,d.id,d.source_tag,d.subject,d.body,d.due_at);end if;
 else
  insert into public.scheduled_sends(workspace_id,tag,list_id,subject,body,channel,wa_template,wa_lang,send_at,status,repeat,marketing_draft_id,marketing_list_filter)
  values(p_workspace,d.source_tag,d.list_id,d.subject,d.body,d.channel,d.wa_template,d.wa_lang,coalesce(d.due_at,clock_timestamp()),'scheduled','none',d.id,d.list_filter) returning id into result;
 end if;
 update public.marketing_campaign_drafts set status='released',released_by=p_actor,released_at=clock_timestamp(),delivery_kind=p_delivery,delivery_id=result where id=d.id;
 return result;
end $$;
revoke all on function public.save_marketing_campaign_draft(uuid,uuid,uuid,text,text,uuid,text,text,text,text,timestamptz),public.transition_marketing_campaign_draft(uuid,uuid,uuid,text),public.release_marketing_campaign_draft(uuid,uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.save_marketing_campaign_draft(uuid,uuid,uuid,text,text,uuid,text,text,text,text,timestamptz),public.transition_marketing_campaign_draft(uuid,uuid,uuid,text),public.release_marketing_campaign_draft(uuid,uuid,uuid,text) to service_role;
alter table public.scheduled_sends add column marketing_draft_id uuid references public.marketing_campaign_drafts(id),add column marketing_list_filter jsonb;

create or replace function public.preflight_pilot_email_recipient(p_workspace uuid,p_recipient uuid,p_token uuid)
returns text language sql security definer set search_path=public,pg_temp as $$
  select coalesce((
    select case when not exists(select 1 from public.marketing_campaign_drafts d where d.id=b.dispatch_key and d.workspace_id=b.workspace_id and d.status='released' and d.delivery_kind='pilot' and d.delivery_id=b.id) or c.id is null or not public.marketing_contact_policy(c,false) or c.email_opt_out is distinct from false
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


