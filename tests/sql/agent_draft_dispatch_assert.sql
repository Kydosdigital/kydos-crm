
do $test$
declare w uuid:='10000000-0000-0000-0000-000000000001'; fw uuid:='10000000-0000-0000-0000-000000000002';
  c uuid:='20000000-0000-0000-0000-000000000001'; fc uuid:='20000000-0000-0000-0000-000000000002';
  d uuid:=gen_random_uuid(); rejected uuid:=gen_random_uuid(); foreign_d uuid:=gen_random_uuid(); auto_d uuid:=gen_random_uuid();
  r public.agent_drafts%rowtype;
begin
  if has_function_privilege('authenticated','claim_agent_draft(uuid,uuid,boolean,boolean,text,text)','execute') or has_table_privilege('authenticated','agent_drafts','UPDATE') or has_table_privilege('anon','agent_drafts','DELETE') then raise exception 'draft permissions wrong'; end if;
  insert into agent_drafts(id,workspace_id,contact_id,channel,body,status,source) values
    (d,w,c,'email','Saved','pending','manual'),(rejected,w,c,'email','Rejected','rejected','manual'),
    (foreign_d,w,fc,'email','Bad parent','pending','manual'),(auto_d,w,c,'email','AI','pending','ai');
  if exists(select 1 from claim_agent_draft(fw,d)) or exists(select 1 from claim_agent_draft(w,rejected)) or exists(select 1 from claim_agent_draft(w,foreign_d)) or exists(select 1 from claim_agent_draft(w,auto_d,true)) then raise exception 'unsafe claim accepted'; end if;
  select * into r from claim_agent_draft(w,d,false,true,'Edited subject','Edited body');
  if r.id is distinct from d or r.body<>'Edited body' or r.dispatch_token is null then raise exception 'claim payload incorrect'; end if;
  if exists(select 1 from claim_agent_draft(w,d)) then raise exception 'double claim'; end if;
  if finish_agent_draft(w,d,gen_random_uuid(),'sent') then raise exception 'wrong token finalised'; end if;
  if not finish_agent_draft(w,d,r.dispatch_token,'sent') then raise exception 'valid finalisation failed'; end if;
  if exists(select 1 from claim_agent_draft(w,d)) then raise exception 'sent draft reclaimed'; end if;
  update workspaces set agent_mode='auto' where id=w;
  update agent_drafts set state='reply_waiting' where id=auto_d;
  if exists(select 1 from claim_agent_draft(w,auto_d,true)) then raise exception 'reply auto-approved'; end if;
  update agent_drafts set state='opened' where id=auto_d;
  select * into r from claim_agent_draft(w,auto_d,true);
  if r.id is distinct from auto_d then raise exception 'enabled automatic claim denied'; end if;
  update agent_drafts set dispatch_started_at=clock_timestamp()-interval '11 minutes' where id=auto_d;
  if quarantine_agent_drafts()<>1 then raise exception 'stale draft not quarantined'; end if;
  if not exists(select 1 from agent_drafts where id=auto_d and status='unknown' and dispatch_token is null) or exists(select 1 from claim_agent_draft(w,auto_d)) then raise exception 'uncertain draft replayable'; end if;
end $test$;
select 'AGENT_DRAFT_DISPATCH_SQL_PASS';
