-- Run after the two concurrent claim sessions complete.
do $test$
declare token uuid; n int; b uuid := '50000000-0000-0000-0000-000000000001'; r uuid := '60000000-0000-0000-0000-000000000001';
begin
  if has_function_privilege('authenticated','public.claim_due_automation_runs(integer,uuid[])','execute')
     or has_function_privilege('anon','public.expire_stale_automation_claims()','execute')
     or not has_function_privilege('service_role','public.claim_due_automation_runs(integer,uuid[])','execute') then raise exception 'claim RPC privilege mismatch'; end if;
  if has_table_privilege('authenticated','public.automation_runs','UPDATE') or has_table_privilege('anon','public.automation_runs','INSERT') then raise exception 'browser can alter claims'; end if;
  select claim_token into token from automation_runs where id='40000000-0000-0000-0000-000000000001';
  if token is null then raise exception 'claim missing'; end if;
  if exists(select 1 from automation_runs where id<>'40000000-0000-0000-0000-000000000001' and claim_token is not null) then raise exception 'paused or foreign automation claimed'; end if;
  if exists(select 1 from claim_due_automation_runs(1)) then raise exception 'committed lease reclaimed'; end if;
  update automation_runs set step_position=99 where id='40000000-0000-0000-0000-000000000001' and claim_token=gen_random_uuid();
  get diagnostics n=row_count;
  if n<>0 then raise exception 'wrong token updated a run'; end if;
  update automation_runs set claim_expires_at=now()-interval '1 second' where id='40000000-0000-0000-0000-000000000001';
  select count(*) into n from expire_stale_automation_claims();
  if n<>1 then raise exception 'not quarantined'; end if;
  if not exists(select 1 from automation_runs where id='40000000-0000-0000-0000-000000000001' and status='failed' and claim_token is null) then raise exception 'expired claim status mismatch'; end if;
  if exists(select 1 from claim_due_automation_runs(1)) then raise exception 'quarantined run replayed'; end if;
  if exists(select 1 from expire_stale_automation_claims()) then raise exception 'expiry not idempotent'; end if;

  insert into retainers(id) values(r);
  if not retainer_mark_paid(r,'evt_synthetic',now()) then raise exception 'Stripe initial event failed'; end if;
  if retainer_mark_paid(r,'evt_synthetic',now()) then raise exception 'Stripe replay counted'; end if;
  if (select paid_count from retainers where id=r)<>1 then raise exception 'Stripe paid count incorrect'; end if;
  if has_function_privilege('authenticated','retainer_mark_paid(uuid,text,timestamptz)','execute') or not has_function_privilege('service_role','retainer_mark_paid(uuid,text,timestamptz)','execute') then raise exception 'retainer role mismatch'; end if;

  insert into contacts(workspace_id,email,tags) select '10000000-0000-0000-0000-000000000001', 'synthetic-'||i||'@example.invalid', array['test'] from generate_series(1,250) i;
  insert into contacts(workspace_id,email,tags,email_opt_out) values ('10000000-0000-0000-0000-000000000001','blocked@example.invalid',array['test'],true),('10000000-0000-0000-0000-000000000002','foreign@example.invalid',array['test'],false);
  insert into campaign_batches(id,workspace_id,source_tag) values(b,'10000000-0000-0000-0000-000000000001','test');
  perform prepare_email_campaign_batch(b);
  if not exists(select 1 from campaign_batches where id=b and selected_count=251 and queued_count=250 and excluded_count=1) then raise exception 'campaign audience truncated or crossed tenant'; end if;
  perform prepare_email_campaign_batch(b);
  if (select count(*) from campaign_batch_recipients where batch_id=b)<>251 then raise exception 'campaign snapshot replay changed rows'; end if;
  select count(*) into n from claim_email_campaign_recipients(b,100);
  if n<>20 then raise exception 'campaign claim not bounded'; end if;
  if has_table_privilege('authenticated','campaign_batch_recipients','SELECT') then raise exception 'browser can read private recipient queue'; end if;
  begin
    insert into campaign_batch_recipients(batch_id,workspace_id,contact_id,status) values(b,'10000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-000000000002','queued');
    raise exception 'foreign contact was accepted';
  exception when check_violation then null;
  end;
end $test$;
select 'CORE_MIGRATION_CHAIN_PASS';
