-- A complete, server-evaluated 90-day engagement state, shared by preview and send-time eligibility.
create index messages_contact_engagement_lookup on public.messages(workspace_id,contact_id,created_at desc);
create index message_events_contact_engagement_lookup on public.message_events(workspace_id,contact_id,created_at desc);
create function public.marketing_contact_engagement_state(c public.contacts,p_asof timestamptz)
returns text language sql stable set search_path=public,pg_temp as $$
 with m as (
  select count(*) filter(where direction='out' and status not in ('failed','queued')) as sent,
   max(created_at) filter(where direction='out' and status not in ('failed','queued')) as last_out,
   max(created_at) filter(where direction='in') as last_in
  from public.messages where workspace_id=c.workspace_id and contact_id=c.id and created_at>=p_asof-interval '90 days' and created_at<=p_asof
 ), e as (
  select coalesce(bool_or(type in ('opened','read') and not machine),false) as opened,
   coalesce(bool_or(type='clicked' and not machine),false) as clicked,
   coalesce(bool_or(type in ('bounced','complained')),false) as bounced
  from public.message_events where workspace_id=c.workspace_id and contact_id=c.id and created_at>=p_asof-interval '90 days' and created_at<=p_asof
 )
 select case when 'booked'=any(coalesce(c.tags,array[]::text[])) then 'booked'
 when m.last_in is not null and (m.last_out is null or m.last_in>m.last_out) then 'reply_waiting'
 when m.last_in is not null then 'replied'
 when e.bounced or c.email_opt_out then 'bounced'
 when m.last_out is null then 'new'
 when e.clicked then 'clicked'
 when e.opened then 'opened'
 when m.sent>=3 then 'cold'
 else 'unseen' end from m cross join e;
$$;
revoke all on function public.marketing_contact_engagement_state(public.contacts,timestamptz) from public,anon,authenticated;
grant execute on function public.marketing_contact_engagement_state(public.contacts,timestamptz) to service_role;

create or replace function public.validate_pilot_list_filter(f jsonb) returns void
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
    elsif k='state' then
      if jsonb_typeof(v)<>'string' or v#>>'{}' not in ('new','unseen','opened','clicked','reply_waiting','replied','booked','cold','bounced') then raise exception 'Invalid engagement state';end if;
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

create or replace function public.pilot_list_matches(c public.contacts,f jsonb,asof timestamptz) returns boolean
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
    and (not f?'state' or public.marketing_contact_engagement_state(c,asof)=f->>'state')
    and (not f?'q' or exists(select 1 from unnest(array[c.first_name,c.last_name,c.email,c.company]) x where strpos(lower(x),lower(f->>'q'))>0))
  ,false);
$$;


-- JSON response avoids an implicit PostgREST server row cap. Preview is explicitly bounded;
-- legacy send callers require completeness and fail closed instead of using a partial audience.
create function public.match_marketing_smart_list(p_workspace uuid,p_filter jsonb,p_require_complete boolean default false)
returns jsonb language plpgsql stable security definer set search_path=public,pg_temp as $$
declare results jsonb;n integer;
begin
 perform public.validate_pilot_list_filter(p_filter);
 with matched as materialized(
  select c.* from public.contacts c where c.workspace_id=p_workspace and public.pilot_list_matches(c,p_filter,statement_timestamp()) order by c.id limit 5001
 )
 select count(*),coalesce((select jsonb_agg(to_jsonb(x) order by x.id) from (select * from matched limit 5000) x),'[]'::jsonb)
 into n,results from matched;
 if coalesce(p_require_complete,false) and n>5000 then raise exception 'Legacy audience exceeds 5000-contact evaluation bound';end if;
 return jsonb_build_object('rows',results,'truncated',n>5000);
end $$;
revoke all on function public.match_marketing_smart_list(uuid,jsonb,boolean) from public,anon,authenticated;
grant execute on function public.match_marketing_smart_list(uuid,jsonb,boolean) to service_role;
