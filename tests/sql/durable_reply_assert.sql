do $$
declare w uuid:='10000000-0000-0000-0000-000000000001';other uuid:='10000000-0000-0000-0000-000000000002';
 c uuid:=gen_random_uuid(); t uuid:=gen_random_uuid(); s uuid:=gen_random_uuid();a uuid:=gen_random_uuid();b uuid:=gen_random_uuid();bad uuid:=gen_random_uuid();cross_a uuid:=gen_random_uuid();test_a uuid:=gen_random_uuid();waiting uuid:=gen_random_uuid();run uuid:=gen_random_uuid();result jsonb;
begin
 insert into contacts(id,workspace_id,tags,marketing_test_contact) values(c,w,array['campaign'],false),(t,w,array['campaign'],true),(s,w,array['campaign'],false);
 insert into automations(id,workspace_id,active,trigger_type,trigger_config) values
 (a,w,true,'reply_received','{"reply_channel":"whatsapp","reply_text":"Yes, send details","require_tags":["campaign"]}'),
 (b,w,true,'reply_received','{"reply_channel":"email"}'),
 (cross_a,other,true,'reply_received','{}'),
 (test_a,w,true,'reply_received','{"test_only":true,"require_tags":["campaign"]}'),
 (waiting,w,true,'tag_added','{"stop_on_reply":true}'),
 (bad,w,true,'reply_received','{"require_tags":"malformed"}');
 insert into automation_runs(id,workspace_id,automation_id,contact_id,next_run_at) values(run,w,waiting,c,now()+interval '7 days');
 if not record_meta_whatsapp_inbound(w,c,'synthetic-durable-reply',now(),' YES, send details ',false) then raise exception 'Receipt failed';end if;
 if record_meta_whatsapp_inbound(w,c,'synthetic-durable-reply',now(),' YES, send details ',false) then raise exception 'Duplicate receipt';end if;
 if (select status from automation_runs where id=run)<>'stopped' then raise exception 'Waiting run not stopped at receipt';end if;
 if (select count(*) from marketing_reply_events where contact_id=c)<>1 then raise exception 'Duplicate or missing event';end if;
 result:=process_marketing_reply_events(20,other);
 if result->>'processed'<>'0' then raise exception 'Other tenant drained event';end if;
 result:=process_marketing_reply_events(20,w);
 if result->>'failed'<>'1' then raise exception 'Failure not reported: %',result;end if;
 if exists(select 1 from automation_runs where contact_id=c and automation_id=a) then raise exception 'Partial enrolment survived failed attempt';end if;
 if not exists(select 1 from marketing_reply_events where contact_id=c and processed_at is null and attempts=1 and next_attempt_at>now()) then raise exception 'Retry not scheduled';end if;
 update automations set active=false where id=bad;
 update marketing_reply_events set next_attempt_at=now() where contact_id=c;
 result:=process_marketing_reply_events(20,w);
 if result->>'processed'<>'1' or result->>'failed'<>'0' then raise exception 'Retry failed: %',result;end if;
 perform process_marketing_reply_events(20,w);
 if (select count(*) from automation_runs where contact_id=c and automation_id=a)<>1 then raise exception 'Exact reply not enrolled once';end if;
 if exists(select 1 from automation_runs where contact_id=c and automation_id in (b,cross_a,test_a)) then raise exception 'Reply scope violated';end if;
 if not record_meta_whatsapp_inbound(w,t,'synthetic-test-reply',now(),'Yes, send details',false) then raise exception 'Test receipt failed';end if;
 if not record_meta_whatsapp_inbound(w,s,'synthetic-durable-stop',now(),'STOP',true) then raise exception 'STOP receipt failed';end if;
 perform process_marketing_reply_events(20,w);
 if not exists(select 1 from automation_runs where contact_id=t and automation_id=test_a) or exists(select 1 from automation_runs where contact_id=t and automation_id=a) then raise exception 'Test isolation violated';end if;
 if exists(select 1 from marketing_reply_events where contact_id=s) or not (select marketing_suppressed from contacts where id=s) then raise exception 'STOP not safely suppressed';end if;
 if has_function_privilege('authenticated','public.process_marketing_reply_events(integer,uuid)','execute') or has_table_privilege('authenticated','public.marketing_reply_events','select') then raise exception 'Reply event browser access';end if;
end $$;
select 'DURABLE_WHATSAPP_REPLY_PASS';
