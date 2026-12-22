
do $test$
declare
  w uuid:='10000000-0000-0000-0000-000000000001';
  foreign_w uuid:='10000000-0000-0000-0000-000000000002';
  l uuid:=gen_random_uuid(); foreign_l uuid:=gen_random_uuid(); k uuid:=gen_random_uuid();
  batch uuid; changed uuid; r public.campaign_batch_recipients%rowtype;
  f jsonb:='{"tags_all":["smart-fixture"],"tags_any":["one","two"],"tags_none":["exclude"],"source":"synthetic","has_email":true,"has_phone":true,"created_within_days":2,"field":"region=UK","q":"literal%"}';
begin
  if has_function_privilege('authenticated','enqueue_pilot_email_list_campaign(uuid,uuid,uuid,text,text,timestamptz)','execute')
    or has_function_privilege('anon','preview_pilot_email_list(uuid,uuid)','execute')
    or has_function_privilege('authenticated','pilot_list_matches(public.contacts,jsonb,timestamptz)','execute')
    or not has_function_privilege('service_role','enqueue_pilot_email_list_campaign(uuid,uuid,uuid,text,text,timestamptz)','execute') then raise exception 'list RPC privileges wrong'; end if;
  insert into smart_lists(id,workspace_id,name,filter) values(l,w,'Synthetic list',f),(foreign_l,foreign_w,'Foreign',f);
  insert into contacts(workspace_id,first_name,email,phone,tags,source,custom,email_opt_out)
  values(w,'literal%','smart@example.invalid','111',array['smart-fixture','one'],'synthetic','{"region":"uk"}',false),
        (w,'literal%',' SMART@example.invalid ','222',array['smart-fixture','two'],'synthetic','{"region":"UK"}',false),
        (w,'literal%','optout@example.invalid','333',array['smart-fixture','one'],'synthetic','{"region":"UK"}',true),
        (w,'literalX','wildcard@example.invalid','444',array['smart-fixture','one'],'synthetic','{"region":"UK"}',false),
        (w,'literal%','excluded@example.invalid','555',array['smart-fixture','one','exclude'],'synthetic','{"region":"UK"}',false),
        (foreign_w,'literal%','foreign@example.invalid','666',array['smart-fixture','one'],'synthetic','{"region":"UK"}',false);
  if preview_pilot_email_list(w,l)<>3 then raise exception 'list preview wrong'; end if;
  begin
    perform enqueue_pilot_email_list_campaign(w,k,foreign_l,'Subject','Body',null);
    raise exception 'foreign list accepted';
  exception when raise_exception then if sqlerrm='foreign list accepted' then raise; end if; end;
  batch:=enqueue_pilot_email_list_campaign(w,k,l,'Subject','Body',null);
  if enqueue_pilot_email_list_campaign(w,k,l,'Subject','Body',null)<>batch then raise exception 'request replay wrong';end if;
  begin
    perform enqueue_pilot_email_campaign(w,k,'List: Synthetic list','Subject','Body',null);
    raise exception 'cross-type request replay accepted';
  exception when raise_exception then if sqlerrm='cross-type request replay accepted' then raise; end if; end;
  if prepare_due_pilot_email_campaign(w)<>batch then raise exception 'list batch not prepared'; end if;
  if not exists(select 1 from campaign_batches where id=batch and selected_count=3 and queued_count=1 and excluded_count=2) then raise exception 'snapshot wrong'; end if;
  if exists(select 1 from campaign_batch_recipients where batch_id=batch and workspace_id<>w) then raise exception 'foreign rows snapshotted'; end if;
  select * into r from claim_pilot_email_recipient(w);
  if r.batch_id is distinct from batch or preflight_pilot_email_recipient(w,r.id,r.claim_token)<>'ready' then raise exception 'eligible list recipient rejected'; end if;
  update contacts set source='changed' where id=r.contact_id;
  if preflight_pilot_email_recipient(w,r.id,r.claim_token)<>'excluded' then raise exception 'changed list membership missed'; end if;
  update contacts set source='synthetic' where id=r.contact_id;
  update smart_lists set filter='{}' where id=l;
  if preflight_pilot_email_recipient(w,r.id,r.claim_token)<>'excluded' then raise exception 'edited list not excluded'; end if;
  perform finish_pilot_email_recipient(w,r.id,r.claim_token,'excluded',null);
  update smart_lists set filter=f where id=l;
  changed:=enqueue_pilot_email_list_campaign(w,gen_random_uuid(),l,'Subject','Body',null);
  delete from smart_lists where id=l;
  if prepare_due_pilot_email_campaign(w) is distinct from changed then raise exception 'wrong deleted-list batch prepared'; end if;
  if not exists(select 1 from campaign_batches where id=changed and status='cancelled') then raise exception 'deleted list did not fail closed'; end if;
  if exists(select 1 from campaign_batch_recipients where batch_id=changed) then raise exception 'deleted list recipients created'; end if;
  insert into smart_lists values(l,w,'Invalid','{"state":"active"}');
  begin
    perform enqueue_pilot_email_list_campaign(w,gen_random_uuid(),l,'Subject','Body',null);
    raise exception 'unsupported state accepted';
  exception when raise_exception then if sqlerrm='unsupported state accepted' then raise; end if; end;
  update smart_lists set filter='{"tags_any":"smart-fixture"}' where id=l;
  begin
    perform preview_pilot_email_list(w,l);
    raise exception 'invalid filter accepted';
  exception when raise_exception then if sqlerrm='invalid filter accepted' then raise; end if; end;
  update smart_lists set filter='{"tags_all":["oversize-fixture"]}' where id=l;
  insert into contacts(workspace_id,tags,email) select w,array['oversize-fixture'],'over'||i||'@example.invalid' from generate_series(1,10001) i;
  changed:=enqueue_pilot_email_list_campaign(w,gen_random_uuid(),l,'Oversize','Body',null);
  if prepare_due_pilot_email_campaign(w) is distinct from changed then raise exception 'wrong oversized batch prepared'; end if;
  if not exists(select 1 from campaign_batches where id=changed and status='cancelled') then raise exception 'oversized list did not fail closed'; end if;
  if exists(select 1 from campaign_batch_recipients where batch_id=changed) then raise exception 'partial oversized queue persisted'; end if;
end $test$;
select 'SMART_LIST_EMAIL_PILOT_SQL_PASS';
