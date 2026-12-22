do $$
declare w uuid:='10000000-0000-0000-0000-000000000001';other uuid:='10000000-0000-0000-0000-000000000002';c uuid:=gen_random_uuid();a uuid:=gen_random_uuid();b uuid:=gen_random_uuid();waiting uuid:=gen_random_uuid();r uuid:=gen_random_uuid();result jsonb;
begin
 insert into contacts(id,workspace_id,email,tags) values(c,w,'durable-email-reply@example.invalid',array['email-fixture-campaign']);
 insert into automations(id,workspace_id,active,trigger_type,trigger_config) values(a,w,true,'reply_received','{"reply_channel":"email","reply_text":"Yes","require_tags":["email-fixture-campaign"]}'),(b,w,true,'reply_received','{"reply_channel":"whatsapp","require_tags":["email-fixture-campaign"]}'),(waiting,w,true,'contact_created','{"stop_on_reply":true}');
 insert into automation_runs(id,workspace_id,automation_id,contact_id,next_run_at) values(r,w,waiting,c,now()+interval '5 days');
 if record_outlook_inbound(other,'durable-email-reply@example.invalid','email-fixture-id',now(),'subject','Yes',false)<>'unmatched' then raise exception 'Foreign tenant matched';end if;
 if record_outlook_inbound(w,'durable-email-reply@example.invalid','email-auto-fixture-id',now(),'OOO','Away',true)<>'stored' then raise exception 'Automatic reply not stored';end if;
 if (select status from automation_runs where id=r)<>'active' or exists(select 1 from marketing_reply_events where contact_id=c) then raise exception 'Automatic mail triggered workflow';end if;
 if record_outlook_inbound(w,'DURABLE-EMAIL-REPLY@example.invalid','email-fixture-id',now(),'subject','Yes',false)<>'stored' then raise exception 'Reply missing';end if;
 if record_outlook_inbound(w,'durable-email-reply@example.invalid','email-fixture-id',now(),'subject','Yes',false)<>'duplicate' then raise exception 'Replay not blocked';end if;
 if (select status from automation_runs where id=r)<>'stopped' or (select count(*) from marketing_reply_events where contact_id=c)<>1 then raise exception 'Immediate exit/receipt failed';end if;
 result:=process_marketing_reply_events(100,w);
 if result->>'failed'<>'0' then raise exception 'Email reply processing failed %',result;end if;
 if (select count(*) from automation_runs where contact_id=c and automation_id=a)<>1 or exists(select 1 from automation_runs where contact_id=c and automation_id=b) then raise exception 'Reply channel matching failed';end if;
 if record_outlook_inbound(w,'durable-email-reply@example.invalid','email-stop-fixture',now(),'subject',' STOP ',false)<>'stored' then raise exception 'Stop reply missing';end if;
 if not (select marketing_suppressed from contacts where id=c) or (select count(*) from marketing_reply_events where contact_id=c)<>1 then raise exception 'STOP not isolated';end if;
 if has_function_privilege('authenticated','record_outlook_inbound(uuid,text,text,timestamptz,text,text,boolean)','execute') then raise exception 'Unsafe RPC grant';end if;
end $$;
select 'DURABLE_EMAIL_REPLY_PASS';
