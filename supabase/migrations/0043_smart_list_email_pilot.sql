-- Smart-list dispatch is opt-in through the existing one-workspace pilot.
alter table public.campaign_batches add column dispatch_list_id uuid,
  add column dispatch_list_filter jsonb,
  add constraint campaign_dispatch_list_pair check (
    (dispatch_list_id is null and dispatch_list_filter is null) or
    (dispatch_key is not null and dispatch_list_id is not null and dispatch_list_filter is not null)
  );

-- Reject unknown/malformed filters rather than silently broadening the audience.
create function public.validate_pilot_list_filter(f jsonb) returns void
language plpgsql immutable set search_path=public,pg_temp as $$
declare k text; v jsonb; n numeric;
begin
  if f is null or jsonb_typeof(f)<>'object' or length(f::text)>12000 then raise exception 'Unsupported smart-list filter'; end if;
  for k,v in select key,value from jsonb_each(f) loop
    if k in ('tags_any','tags_all','tags_none') then
      if jsonb_typeof(v)<>'array' then raise exception 'Invalid tag filter'; end if;
      if jsonb_array_length(v)>100 or exists(select 1 from jsonb_array_elements(v) x where jsonb_typeof(x)<>'string' or length(x#>>'{}') not between 1 and 100) then raise exception 'Invalid tag filter'; end if;
    elsif k in ('source','q','field') then
      if jsonb_typeof(v)<>'string' or length(v#>>'{}') not between 1 and 250 then raise exception 'Invalid text filter'; end if;
      if k='field' and (length(v#>>'{}')-length(replace(v#>>'{}','=',''))<>1 or btrim(split_part(v#>>'{}','=',1))='' or btrim(split_part(v#>>'{}','=',2))='') then raise exception 'Invalid custom field filter'; end if;
    elsif k in ('has_email','has_phone') then
      if jsonb_typeof(v)<>'boolean' then raise exception 'Invalid presence filter'; end if;
    elsif k='created_within_days' then
      if jsonb_typeof(v)<>'number' then raise exception 'Invalid date filter'; end if;
      n=(v#>>'{}')::numeric;
      if n<>trunc(n) or n<1 or n>36500 then raise exception 'Invalid date filter'; end if;
    else raise exception 'Unsupported smart-list filter';
    end if;
  end loop;
end $$;

create function public.pilot_list_matches(c public.contacts,f jsonb,asof timestamptz) returns boolean
language sql stable set search_path=public,pg_temp as $$
  select coalesce(
    (not f?'tags_all' or c.tags @> array(select jsonb_array_elements_text(f->'tags_all')))
    and (not f?'tags_any' or jsonb_array_length(f->'tags_any')=0 or c.tags && array(select jsonb_array_elements_text(f->'tags_any')))
    and (not f?'tags_none' or not(c.tags && array(select jsonb_array_elements_text(f->'tags_none'))))
    and (not f?'source' or c.source=f->>'source')
    and (not coalesce((f->>'has_email')::boolean,false) or c.email is not null)
    and (not coalesce((f->>'has_phone')::boolean,false) or c.phone is not null)
    and (not f?'created_within_days' or c.created_at>=asof-make_interval(secs=>((f->>'created_within_days')::integer::double precision*86400)))
    and (not f?'field' or (jsonb_typeof(c.custom->btrim(split_part(f->>'field','=',1))) in ('string','number','boolean') and lower(c.custom->>btrim(split_part(f->>'field','=',1)))=lower(btrim(split_part(f->>'field','=',2)))))
    and (not f?'q' or exists(select 1 from unnest(array[c.first_name,c.last_name,c.email,c.company]) x where strpos(lower(x),lower(f->>'q'))>0))
  ,false);
$$;

create function public.enqueue_pilot_email_list_campaign(p_workspace uuid,p_key uuid,p_list uuid,p_subject text,p_body text,p_due_at timestamptz default null)
returns uuid language plpgsql security definer set search_path=public,pg_temp as $$
declare b public.campaign_batches%rowtype; l public.smart_lists%rowtype;
begin
  if p_key is null or p_list is null or p_subject is null or length(btrim(p_subject)) not between 1 and 250 or p_body is null or length(btrim(p_body)) not between 1 and 20000 then raise exception 'Invalid campaign request'; end if;
  select * into b from public.campaign_batches where workspace_id=p_workspace and dispatch_key=p_key;
  if not found then
    select * into l from public.smart_lists where id=p_list and workspace_id=p_workspace for share;
    if not found then raise exception 'Smart list unavailable'; end if;
    perform public.validate_pilot_list_filter(l.filter);
    if p_due_at is not null and p_due_at<=clock_timestamp() then raise exception 'Campaign schedule must be in the future'; end if;
    insert into public.campaign_batches(workspace_id,source_tag,dispatch_key,dispatch_subject,dispatch_body,dispatch_due_at,dispatch_list_id,dispatch_list_filter)
      values(p_workspace,left('List: '||l.name,100),p_key,p_subject,p_body,p_due_at,p_list,l.filter)
      on conflict(workspace_id,dispatch_key) do nothing;
    select * into b from public.campaign_batches where workspace_id=p_workspace and dispatch_key=p_key;
  end if;
  if not found or b.dispatch_list_id is distinct from p_list or b.dispatch_subject<>p_subject or b.dispatch_body<>p_body or b.dispatch_due_at is distinct from p_due_at then raise exception 'Campaign request key conflicts with a different payload'; end if;
  return b.id;
end $$;

create function public.preview_pilot_email_list(p_workspace uuid,p_list uuid) returns integer
language plpgsql security definer set search_path=public,pg_temp as $$
declare f jsonb; n integer;
begin
  select filter into f from public.smart_lists where id=p_list and workspace_id=p_workspace;
  if not found then raise exception 'Smart list unavailable'; end if;
  perform public.validate_pilot_list_filter(f);
  select count(*) into n from (select c.id from public.contacts c where c.workspace_id=p_workspace and public.pilot_list_matches(c,f,statement_timestamp()) limit 10001) matched;
  if n>10000 then raise exception 'Audience exceeds safe snapshot limit'; end if;
  return n;
end $$;

create or replace function public.enqueue_pilot_email_campaign(p_workspace uuid, p_key uuid, p_tag text, p_subject text, p_body text, p_due_at timestamptz default null)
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
  if not found or b.dispatch_list_id is not null or b.source_tag<>btrim(p_tag) or b.dispatch_subject<>p_subject or b.dispatch_body<>p_body or b.dispatch_due_at is distinct from p_due_at then
    raise exception 'Campaign request key conflicts with a different payload';
  end if;
  return b.id;
end $$;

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
      row_number() over (
        partition by lower(btrim(c.email))
        order by
          case when c.email_opt_out = false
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
        when r.email_opt_out is distinct from false then 'opted_out'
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
    select case when c.id is null or c.email_opt_out is distinct from false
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

revoke all on function public.validate_pilot_list_filter(jsonb),public.pilot_list_matches(public.contacts,jsonb,timestamptz),public.enqueue_pilot_email_list_campaign(uuid,uuid,uuid,text,text,timestamptz),public.preview_pilot_email_list(uuid,uuid) from public,anon,authenticated;
grant execute on function public.validate_pilot_list_filter(jsonb),public.pilot_list_matches(public.contacts,jsonb,timestamptz),public.enqueue_pilot_email_list_campaign(uuid,uuid,uuid,text,text,timestamptz),public.preview_pilot_email_list(uuid,uuid) to service_role;
