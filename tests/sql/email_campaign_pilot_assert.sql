do $test$
declare w uuid := '10000000-0000-0000-0000-000000000001'; foreign_w uuid := '10000000-0000-0000-0000-000000000002';
  request uuid := '71000000-0000-0000-0000-000000000001'; batch uuid; future_batch uuid; r public.campaign_batch_recipients%rowtype; n int;
begin
  if has_function_privilege('authenticated','enqueue_pilot_email_campaign(uuid,uuid,text,text,text,timestamptz)','execute')
     or has_function_privilege('anon','claim_pilot_email_recipient(uuid)','execute')
     or not has_function_privilege('service_role','claim_pilot_email_recipient(uuid)','execute') then raise exception 'campaign pilot permissions wrong'; end if;
  batch:=enqueue_pilot_email_campaign(w,request,'test','Synthetic title','Synthetic message',null);
  if enqueue_pilot_email_campaign(w,request,'test','Synthetic title','Synthetic message',null)<>batch then raise exception 'duplicate request was not idempotent'; end if;
  begin
    perform enqueue_pilot_email_campaign(w,request,'test','Different title','Synthetic message',null);
    raise exception 'payload conflict accepted';
  exception when raise_exception then
    if sqlerrm = 'payload conflict accepted' then raise; end if;
  end;
  future_batch:=enqueue_pilot_email_campaign(w,gen_random_uuid(),'test','Future','Synthetic',now()+interval '1 day');
  if prepare_due_pilot_email_campaign(w)<>batch then raise exception 'wrong batch prepared'; end if;
  if prepare_due_pilot_email_campaign(w) is not null then raise exception 'future batch prepared too early'; end if;
  if not exists(select 1 from campaign_batches where id=batch and queued_count=250 and excluded_count=1) then raise exception 'large campaign snapshot wrong'; end if;
  if exists(select 1 from claim_pilot_email_recipient(foreign_w)) then raise exception 'foreign workspace claimed recipient'; end if;
  select * into r from claim_pilot_email_recipient(w);
  if r.batch_id<>batch or r.claim_token is null then raise exception 'wrong recipient claim'; end if;
  if preflight_pilot_email_recipient(w,r.id,r.claim_token)<>'ready' then raise exception 'eligible recipient rejected'; end if;
  update contacts set email_opt_out=true where id=r.contact_id;
  if preflight_pilot_email_recipient(w,r.id,r.claim_token)<>'excluded' then raise exception 'late opt-out missed'; end if;
  if not finish_pilot_email_recipient(w,r.id,r.claim_token,'excluded',null) then raise exception 'exclusion not finalised'; end if;
  select * into r from claim_pilot_email_recipient(w);
  if finish_pilot_email_recipient(w,r.id,gen_random_uuid(),'sent','fake') then raise exception 'wrong token accepted'; end if;
  begin
    perform finish_pilot_email_recipient(w,r.id,r.claim_token,'sent',null);
    raise exception 'receipt missing accepted';
  exception when raise_exception then
    if sqlerrm='receipt missing accepted' then raise; end if;
  end;
  if not finish_pilot_email_recipient(w,r.id,r.claim_token,'sent','synthetic-receipt') then raise exception 'receipt not finalised'; end if;
  if finish_pilot_email_recipient(w,r.id,r.claim_token,'sent','synthetic-receipt') then raise exception 'same receipt replay changed row'; end if;
  select * into r from claim_pilot_email_recipient(w);
  update campaign_batch_recipients set claim_expires_at=now()-interval '1 second' where id=r.id;
  if quarantine_pilot_email_claims(w)<>1 then raise exception 'expired claim not quarantined'; end if;
  if not exists(select 1 from campaign_batch_recipients where id=r.id and status='unknown' and claim_token is null) then raise exception 'unknown receipt mishandled'; end if;
  if exists(select 1 from list_pilot_email_campaigns(foreign_w)) then raise exception 'foreign workspace summary leaked'; end if;
  if not exists(select 1 from list_pilot_email_campaigns(w) p where p.id=batch and p.sent=1 and p.unknown=1 and p.excluded=2) then raise exception 'summary counts wrong'; end if;
  if not cancel_pilot_email_campaign(w,batch) then raise exception 'cancel failed'; end if;
  if exists(select 1 from claim_pilot_email_recipient(w)) then raise exception 'cancelled or future batch dispatched'; end if;
  select count(*) into n from campaign_batch_recipients where batch_id=batch and status='excluded';
  if n<>249 then raise exception 'cancelled recipient count wrong: %',n; end if;
end $test$;
select 'EMAIL_CAMPAIGN_PILOT_SQL_PASS';
