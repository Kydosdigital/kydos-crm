-- 0040: deliberately gated, one-workspace tagged email campaign pilot.
-- Existing queue foundation remains non-sending unless an explicit dispatch key is present.
alter table public.campaign_batches
  add column dispatch_key uuid,
  add column dispatch_subject text,
  add column dispatch_body text,
  add column dispatch_due_at timestamptz,
  add column dispatch_error text,
  add constraint campaign_dispatch_payload check (
    dispatch_key is null or (
      dispatch_subject is not null and length(btrim(dispatch_subject)) between 1 and 250
      and dispatch_body is not null and length(btrim(dispatch_body)) between 1 and 20000
    )
  );
create unique index campaign_dispatch_request_unique on public.campaign_batches(workspace_id,dispatch_key);
create index campaign_dispatch_due on public.campaign_batches(workspace_id,dispatch_due_at,created_at)
  where dispatch_key is not null and status in ('draft','prepared');

create function public.enqueue_pilot_email_campaign(p_workspace uuid, p_key uuid, p_tag text, p_subject text, p_body text, p_due_at timestamptz default null)
returns uuid language plpgsql security definer set search_path=public,pg_temp as $$
declare b public.campaign_batches%rowtype;
begin
  if p_key is null or p_tag is null or length(btrim(p_tag)) not between 1 and 100 or p_subject is null
     or length(btrim(p_subject)) not between 1 and 250 or p_body is null or length(btrim(p_body)) not between 1 and 20000 then
    raise exception 'Invalid campaign request';
  end if;
  select * into b from public.campaign_batches where workspace_id=p_workspace and dispatch_key=p_key;
  if not found then
    if p_due_at is not null and p_due_at <= clock_timestamp() then raise exception 'Campaign schedule must be in the future'; end if;
    insert into public.campaign_batches(workspace_id,source_tag,dispatch_key,dispatch_subject,dispatch_body,dispatch_due_at)
      values(p_workspace,btrim(p_tag),p_key,p_subject,p_body,p_due_at)
      on conflict(workspace_id,dispatch_key) do nothing;
    select * into b from public.campaign_batches where workspace_id=p_workspace and dispatch_key=p_key;
  end if;
  if not found or b.source_tag<>btrim(p_tag) or b.dispatch_subject<>p_subject or b.dispatch_body<>p_body or b.dispatch_due_at is distinct from p_due_at then
    raise exception 'Campaign request key conflicts with a different payload';
  end if;
  return b.id;
end $$;

-- One due draft per sweep. The row lock and existing preparation function
-- guarantee an immutable, complete snapshot. A failed snapshot never dispatches.
create function public.prepare_due_pilot_email_campaign(p_workspace uuid)
returns uuid language plpgsql security definer set search_path=public,pg_temp as $$
declare v_id uuid;
begin
  select b.id into v_id from public.campaign_batches b
    where b.workspace_id=p_workspace and b.dispatch_key is not null and b.status='draft'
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

create function public.claim_pilot_email_recipient(p_workspace uuid)
returns setof public.campaign_batch_recipients language sql security definer set search_path=public,pg_temp as $$
  with chosen as (
    select r.id from public.campaign_batch_recipients r
    join public.campaign_batches b on b.id=r.batch_id and b.workspace_id=r.workspace_id
    where r.workspace_id=p_workspace and b.dispatch_key is not null and b.status='prepared'
      and r.status='queued' and r.claim_token is null and coalesce(b.dispatch_due_at,b.created_at)<=clock_timestamp()
    order by coalesce(b.dispatch_due_at,b.created_at),r.created_at,r.id limit 1 for update of r skip locked
  )
  update public.campaign_batch_recipients r set status='sending',claim_token=gen_random_uuid(),
    claim_started_at=clock_timestamp(),claim_expires_at=clock_timestamp()+interval '10 minutes',
    attempt_count=r.attempt_count+1,updated_at=clock_timestamp()
  from chosen where r.id=chosen.id returning r.*;
$$;

-- Verify latest consent, identity, address, tag, batch state and lease in the DB.
create function public.preflight_pilot_email_recipient(p_workspace uuid,p_recipient uuid,p_token uuid)
returns text language sql security definer set search_path=public,pg_temp as $$
  select coalesce((
    select case when c.id is null or c.email_opt_out is distinct from false
        or lower(btrim(c.email)) is distinct from r.destination_key
        or not coalesce(c.tags @> array[b.source_tag],false) then 'excluded' else 'ready' end
    from public.campaign_batch_recipients r
    join public.campaign_batches b on b.id=r.batch_id and b.workspace_id=r.workspace_id
    left join public.contacts c on c.id=r.contact_id and c.workspace_id=r.workspace_id
    where r.id=p_recipient and r.workspace_id=p_workspace and r.claim_token=p_token
      and r.status='sending' and r.claim_expires_at>clock_timestamp()
      and b.status='prepared' and b.dispatch_key is not null
  ),'lost');
$$;

create function public.finish_pilot_email_recipient(p_workspace uuid,p_recipient uuid,p_token uuid,p_result text,p_provider_id text default null)
returns boolean language plpgsql security definer set search_path=public,pg_temp as $$
declare n integer;
begin
  if p_result not in ('sent','failed','unknown','excluded') or p_result is null then raise exception 'Invalid pilot outcome'; end if;
  if p_result='sent' and nullif(btrim(coalesce(p_provider_id,'')),'') is null then raise exception 'Provider receipt required'; end if;
  update public.campaign_batch_recipients r set
    status=p_result, provider_message_id=case when p_result='sent' then p_provider_id else null end,
    exclusion_reason=case when p_result='excluded' then 'consent_or_audience_changed' else null end,
    last_error=case when p_result='unknown' then 'Provider outcome uncertain; do not retry automatically.'
                    when p_result='failed' then 'Provider not called or configuration missing.' else null end,
    claim_token=null,claim_started_at=null,claim_expires_at=null,updated_at=clock_timestamp()
  where r.id=p_recipient and r.workspace_id=p_workspace and r.status='sending'
    and r.claim_token=p_token and r.claim_expires_at>clock_timestamp()
    and exists(select 1 from public.campaign_batches b where b.id=r.batch_id and b.workspace_id=p_workspace and b.dispatch_key is not null and b.status='prepared');
  get diagnostics n=row_count;
  return n=1;
end $$;

create function public.quarantine_pilot_email_claims(p_workspace uuid)
returns integer language sql security definer set search_path=public,pg_temp as $$
  with changed as (
    update public.campaign_batch_recipients r set status='unknown',last_error='Claim expired; verify provider outcome before retry.',
      claim_token=null,claim_started_at=null,claim_expires_at=null,updated_at=clock_timestamp()
    where r.workspace_id=p_workspace and r.status='sending' and r.claim_token is not null
      and r.claim_expires_at<=clock_timestamp()
      and exists(select 1 from public.campaign_batches b where b.id=r.batch_id and b.workspace_id=p_workspace and b.dispatch_key is not null)
    returning r.id
  ) select count(*)::integer from changed;
$$;

create function public.cancel_pilot_email_campaign(p_workspace uuid,p_batch uuid)
returns boolean language plpgsql security definer set search_path=public,pg_temp as $$
declare n integer;
begin
  update public.campaign_batches set status='cancelled' where id=p_batch and workspace_id=p_workspace and dispatch_key is not null and (status='draft' or (status='prepared' and exists(select 1 from public.campaign_batch_recipients r where r.batch_id=p_batch and r.workspace_id=p_workspace and r.status in ('queued','sending'))));
  get diagnostics n=row_count;
  if n=0 then return false; end if;
  update public.campaign_batch_recipients r set
    status=case when r.status='queued' then 'excluded' else 'unknown' end,
    exclusion_reason=case when r.status='queued' then 'campaign_cancelled' else null end,
    last_error=case when r.status='sending' then 'Cancelled during dispatch; verify provider outcome.' else null end,
    claim_token=null,claim_started_at=null,claim_expires_at=null,updated_at=clock_timestamp()
  where r.batch_id=p_batch and r.workspace_id=p_workspace and r.status in ('queued','sending');
  return true;
end $$;

-- Only summary rows are returned. No recipient addresses or delivery tokens.
create function public.list_pilot_email_campaigns(p_workspace uuid)
returns table(id uuid,subject text,source_tag text,due_at timestamptz,created_at timestamptz,batch_status text,dispatch_error text,
  queued bigint,sending bigint,sent bigint,failed bigint,unknown bigint,excluded bigint)
language sql security definer set search_path=public,pg_temp as $$
  select b.id,b.dispatch_subject,b.source_tag,b.dispatch_due_at,b.created_at,b.status,b.dispatch_error,
    count(r.id) filter(where r.status='queued'),count(r.id) filter(where r.status='sending'),
    count(r.id) filter(where r.status='sent'),count(r.id) filter(where r.status='failed'),
    count(r.id) filter(where r.status='unknown'),count(r.id) filter(where r.status='excluded')
  from public.campaign_batches b left join public.campaign_batch_recipients r on r.batch_id=b.id and r.workspace_id=b.workspace_id
  where b.workspace_id=p_workspace and b.dispatch_key is not null
  group by b.id order by b.created_at desc limit 20;
$$;

revoke all on function public.enqueue_pilot_email_campaign(uuid,uuid,text,text,text,timestamptz),
  public.prepare_due_pilot_email_campaign(uuid),public.claim_pilot_email_recipient(uuid),
  public.preflight_pilot_email_recipient(uuid,uuid,uuid),public.finish_pilot_email_recipient(uuid,uuid,uuid,text,text),
  public.quarantine_pilot_email_claims(uuid),public.cancel_pilot_email_campaign(uuid,uuid),public.list_pilot_email_campaigns(uuid)
  from public,anon,authenticated;
grant execute on function public.enqueue_pilot_email_campaign(uuid,uuid,text,text,text,timestamptz),
  public.prepare_due_pilot_email_campaign(uuid),public.claim_pilot_email_recipient(uuid),
  public.preflight_pilot_email_recipient(uuid,uuid,uuid),public.finish_pilot_email_recipient(uuid,uuid,uuid,text,text),
  public.quarantine_pilot_email_claims(uuid),public.cancel_pilot_email_campaign(uuid,uuid),public.list_pilot_email_campaigns(uuid)
  to service_role;
