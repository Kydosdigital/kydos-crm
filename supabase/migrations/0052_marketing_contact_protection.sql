-- Tenant-scoped marketing suppression survives contact deletion/reimport.
-- Normal workflows and bulk sends exclude test contacts; explicitly test-only workflows exclude real contacts.
alter table public.contacts add column marketing_suppressed boolean not null default false,
 add column marketing_test_contact boolean not null default false;
create table public.marketing_suppressions(
 workspace_id uuid not null references public.workspaces(id) on delete cascade,
 destination_type text not null check(destination_type in ('email','phone')),
 destination_key text not null check(length(destination_key) between 1 and 320),
 reason text not null check(length(reason) between 1 and 250),
 created_at timestamptz not null default now(),primary key(workspace_id,destination_type,destination_key)
);
create table public.marketing_policy_audit(
 id uuid primary key default gen_random_uuid(),workspace_id uuid not null references public.workspaces(id) on delete cascade,
 contact_id uuid not null,actor_id uuid, reason text not null,suppressed boolean not null,test_contact boolean not null,
 created_at timestamptz not null default now()
);
alter table public.marketing_suppressions enable row level security;
alter table public.marketing_policy_audit enable row level security;
revoke all on public.marketing_suppressions,public.marketing_policy_audit from public,anon,authenticated;
grant select,insert on public.marketing_suppressions,public.marketing_policy_audit to service_role;

create function public.marketing_contact_policy(c public.contacts,p_test_only boolean)
returns boolean language sql stable set search_path=public,pg_temp as $$
 select coalesce(not c.marketing_suppressed and c.marketing_test_contact=p_test_only and not exists(
  select 1 from public.marketing_suppressions s where s.workspace_id=c.workspace_id and
   ((s.destination_type='email' and s.destination_key=lower(btrim(c.email))) or
    (s.destination_type='phone' and s.destination_key=regexp_replace(c.phone,'[^0-9]','','g')))
 ),false);
$$;
-- Final send-time gate, with exact destination bound to the contact read by the caller.
create function public.marketing_dispatch_allowed(p_workspace uuid,p_contact uuid,p_channel text,p_destination text,p_test_only boolean)
returns boolean language sql stable security definer set search_path=public,pg_temp as $$
 select coalesce((select public.marketing_contact_policy(c,p_test_only) and case p_channel
 when 'email' then c.email_opt_out=false and lower(btrim(c.email))=lower(btrim(p_destination))
 when 'sms' then c.sms_opt_out=false and c.phone=p_destination
 when 'whatsapp' then coalesce(c.whatsapp_opt_out,c.sms_opt_out)=false and c.phone=p_destination
 else false end from public.contacts c where c.workspace_id=p_workspace and c.id=p_contact),false);
$$;
-- Browser roles cannot directly change protected flags; the service/admin paths can.
-- An already suppressed contact remains suppressed after ordinary edits, and new destinations are retained.
create function public.guard_marketing_contact_flags() returns trigger language plpgsql set search_path=public,pg_temp as $$
begin
 if current_user in ('authenticated','anon') then
  if tg_op='INSERT' then
   if new.marketing_suppressed or new.marketing_test_contact then raise exception 'Use the marketing protection controls';end if;
  elsif new.marketing_suppressed is distinct from old.marketing_suppressed or new.marketing_test_contact is distinct from old.marketing_test_contact then
   raise exception 'Use the marketing protection controls';
  end if;
 end if;
 if tg_op='UPDATE' and old.marketing_suppressed and not new.marketing_suppressed then raise exception 'Suppression removal requires a separate consent review';end if;
 return new;
end $$;
create trigger protect_marketing_contact_flags before insert or update on public.contacts for each row execute function public.guard_marketing_contact_flags();

create function public.retain_marketing_suppression() returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
begin
 if new.marketing_suppressed then
  if length(lower(btrim(new.email))) between 1 and 320 then
   insert into public.marketing_suppressions(workspace_id,destination_type,destination_key,reason) values(new.workspace_id,'email',lower(btrim(new.email)),'Contact suppression') on conflict do nothing;
  end if;
  if length(regexp_replace(new.phone,'[^0-9]','','g')) between 1 and 320 then
   insert into public.marketing_suppressions(workspace_id,destination_type,destination_key,reason) values(new.workspace_id,'phone',regexp_replace(new.phone,'[^0-9]','','g'),'Contact suppression') on conflict do nothing;
  end if;
 end if;
 return null;
end $$;
create trigger retain_contact_suppression after insert or update of marketing_suppressed,email,phone on public.contacts for each row execute function public.retain_marketing_suppression();

create function public.set_marketing_contact_protection(p_workspace uuid,p_contact uuid,p_actor uuid,p_suppress boolean,p_test boolean,p_reason text)
returns boolean language plpgsql security definer set search_path=public,pg_temp as $$
declare c public.contacts%rowtype;
begin
 if p_actor is null or p_suppress is null or p_test is null or p_reason is null or length(btrim(p_reason)) not between 1 and 250 then raise exception 'A reason and valid protection settings are required';end if;
 select * into c from public.contacts where workspace_id=p_workspace and id=p_contact for update;
 if not found then return false;end if;
 update public.contacts set marketing_suppressed=c.marketing_suppressed or p_suppress,marketing_test_contact=p_test where id=c.id and workspace_id=p_workspace;
 insert into public.marketing_policy_audit(workspace_id,contact_id,actor_id,reason,suppressed,test_contact) values(p_workspace,p_contact,p_actor,btrim(p_reason),c.marketing_suppressed or p_suppress,p_test);
 return true;
end $$;
-- Bulk audience lookup checks the ledger for a bounded batch of IDs, never permits cross-tenant rows.
create function public.marketing_eligible_ids(p_workspace uuid,p_ids uuid[])
returns table(id uuid) language sql stable security definer set search_path=public,pg_temp as $$
 select c.id from public.contacts c where c.workspace_id=p_workspace and c.id=any(p_ids) and cardinality(p_ids)<=400 and public.marketing_contact_policy(c,false);
$$;
revoke all on function public.marketing_contact_policy(public.contacts,boolean),public.marketing_dispatch_allowed(uuid,uuid,text,text,boolean),public.set_marketing_contact_protection(uuid,uuid,uuid,boolean,boolean,text),public.marketing_eligible_ids(uuid,uuid[]) from public,anon,authenticated;
grant execute on function public.marketing_contact_policy(public.contacts,boolean),public.marketing_dispatch_allowed(uuid,uuid,text,text,boolean),public.set_marketing_contact_protection(uuid,uuid,uuid,boolean,boolean,text),public.marketing_eligible_ids(uuid,uuid[]) to service_role;

create or replace function public.prepare_email_campaign_batch(p_batch_id uuid)
returns public.campaign_batches
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_batch public.campaign_batches%rowtype;
  v_selected integer;
  v_asof timestamptz:=clock_timestamp();
begin
  select * into v_batch
  from public.campaign_batches b where b.id = p_batch_id
  for update;
  if not found then raise exception 'Campaign batch not found'; end if;
  if v_batch.status = 'prepared' then return v_batch; end if;
  if v_batch.status <> 'draft' then raise exception 'Cannot prepare a cancelled batch'; end if;

  if v_batch.dispatch_list_id is not null then
    perform public.validate_pilot_list_filter(v_batch.dispatch_list_filter);
    perform 1 from public.smart_lists l where l.id=v_batch.dispatch_list_id and l.workspace_id=v_batch.workspace_id and l.filter=v_batch.dispatch_list_filter for share;
    if not found then raise exception 'Smart list changed or deleted'; end if;
  end if;

  with selected as materialized (
    select c.* from public.contacts c where c.workspace_id=v_batch.workspace_id
      and case when v_batch.dispatch_list_id is null then c.tags @> array[v_batch.source_tag]::text[]
               else public.pilot_list_matches(c,v_batch.dispatch_list_filter,v_asof) end
    limit 10001
  ), ranked as (
    select
      c.id as contact_id,
      c.workspace_id,
      c.email,
      lower(btrim(c.email)) as email_key,
      c.email_opt_out,
      public.marketing_contact_policy(c,false) as marketing_allowed,
      row_number() over (
        partition by lower(btrim(c.email))
        order by
          case when public.marketing_contact_policy(c,false) and c.email_opt_out = false
                     and btrim(c.email) ~* '^[a-z0-9._%+-]+@[a-z0-9.-]+[.][a-z]{2,}$' then 0 else 1 end,
          c.created_at, c.id
      ) as email_rank
    from selected c
  ),
  snapshot as (
    select r.*,
      case
        when r.email is null or btrim(r.email) = '' then 'missing_email'
        when r.email_key !~* '^[a-z0-9._%+-]+@[a-z0-9.-]+[.][a-z]{2,}$' then 'invalid_email'
        when r.email_opt_out is distinct from false or not r.marketing_allowed then 'opted_out'
        when r.email_rank > 1 then 'duplicate_destination'
        else null
      end as excluded_because
    from ranked r
  )
  insert into public.campaign_batch_recipients (
    batch_id, workspace_id, contact_id, recipient_email,
    destination_key, status, exclusion_reason
  )
  select v_batch.id, v_batch.workspace_id, s.contact_id, s.email,
    s.email_key,
    case when s.excluded_because is null then 'queued' else 'excluded' end,
    s.excluded_because
  from snapshot s
  on conflict (batch_id, contact_id) do nothing;
  get diagnostics v_selected=row_count;
  if v_selected>10000 then raise exception 'Audience exceeds safe 10000-contact snapshot limit'; end if;

  update public.campaign_batches b
  set status = 'prepared',
      prepared_at = clock_timestamp(),
      selected_count = v_selected,
      queued_count = (select count(*) from public.campaign_batch_recipients r
                      where r.batch_id = v_batch.id and r.status = 'queued'),
      excluded_count = (select count(*) from public.campaign_batch_recipients r
                        where r.batch_id = v_batch.id and r.status = 'excluded')
  where b.id = v_batch.id
  returning * into v_batch;

  if v_batch.selected_count <> v_batch.queued_count + v_batch.excluded_count then
    raise exception 'Campaign queue mismatch, snapshot rolled back';
  end if;
  return v_batch;
end;
$fn$;

create or replace function public.preflight_pilot_email_recipient(p_workspace uuid,p_recipient uuid,p_token uuid)
returns text language sql security definer set search_path=public,pg_temp as $$
  select coalesce((
    select case when c.id is null or not public.marketing_contact_policy(c,false) or c.email_opt_out is distinct from false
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


create or replace function public.confirm_marketing_action(p_message uuid,p_link uuid)
returns text language plpgsql security definer set search_path=public,pg_temp as $$
declare m public.messages%rowtype;l public.marketing_action_links%rowtype;c public.contacts%rowtype;
begin
 select * into m from public.messages where id=p_message and channel='email' and direction='out' and status in ('sent','delivered');
 if not found then return 'unavailable';end if;
 select * into l from public.marketing_action_links where id=p_link and workspace_id=m.workspace_id for update;
 if not found or not l.active or (l.expires_at is not null and l.expires_at<=now()) then return 'unavailable';end if;
 select * into c from public.contacts where id=m.contact_id and workspace_id=m.workspace_id for update;
 if not found then return 'unavailable';end if;
 if exists(select 1 from public.marketing_action_redemptions where link_id=l.id and contact_id=c.id) then return 'confirmed';end if;
 if not l.stop_marketing and (c.email_opt_out or (l.required_tag is not null and not(l.required_tag=any(coalesce(c.tags,'{}'))))) then return 'unavailable';end if;
 insert into public.marketing_action_redemptions(link_id,message_id,workspace_id,contact_id) values(l.id,m.id,m.workspace_id,c.id);
 if l.stop_marketing then update public.contacts set email_opt_out=true,sms_opt_out=true,whatsapp_opt_out=true,marketing_suppressed=true where id=c.id and workspace_id=m.workspace_id;end if;
 perform public.mutate_workflow_tags(m.workspace_id,c.id,array[l.tag],array[]::text[]);
 return 'confirmed';
end $$;
create function public.marketing_workflow_allowed(p_workspace uuid,p_contact uuid,p_test_only boolean)
returns boolean language sql stable security definer set search_path=public,pg_temp as $$
 select coalesce((select public.marketing_contact_policy(c,p_test_only) from public.contacts c where c.workspace_id=p_workspace and c.id=p_contact),false);
$$;
create function public.marketing_tag_audience(p_workspace uuid,p_tag text,p_channel text,p_cap integer)
returns jsonb language plpgsql stable security definer set search_path=public,pg_temp as $$
declare n integer;people jsonb;
begin
 if p_cap not between 1 and 100 or p_tag is null or p_channel not in ('email','sms','whatsapp') then raise exception 'Invalid audience request';end if;
 with eligible as materialized (
  select c.* from public.contacts c where c.workspace_id=p_workspace and c.tags @> array[p_tag] and public.marketing_contact_policy(c,false) and case p_channel
   when 'email' then c.email_opt_out=false and length(btrim(c.email))>0
   when 'sms' then c.sms_opt_out=false and length(btrim(c.phone))>0
   when 'whatsapp' then coalesce(c.whatsapp_opt_out,c.sms_opt_out)=false and length(btrim(c.phone))>0 end
 ), tally as (select count(*) as n from eligible)
 select tally.n,case when tally.n<=p_cap then coalesce((select jsonb_agg(to_jsonb(e) order by e.id) from eligible e),'[]'::jsonb) else '[]'::jsonb end into n,people from tally;
 return jsonb_build_object('total',n,'people',people);
end $$;
revoke all on function public.marketing_workflow_allowed(uuid,uuid,boolean),public.marketing_tag_audience(uuid,text,text,integer) from public,anon,authenticated;
grant execute on function public.marketing_workflow_allowed(uuid,uuid,boolean),public.marketing_tag_audience(uuid,text,text,integer) to service_role;
