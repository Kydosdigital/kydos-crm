do $$
declare w uuid:='10000000-0000-0000-0000-000000000001';c uuid:=gen_random_uuid();a uuid:=gen_random_uuid();b uuid:=gen_random_uuid();d uuid:=gen_random_uuid();r uuid:=gen_random_uuid();s uuid:=gen_random_uuid();t uuid:=gen_random_uuid();
begin
 insert into contacts(id,workspace_id,tags) values(c,w,array['running']);
 insert into automations(id,workspace_id,active,trigger_config) values(a,w,true,'{"stop_on_reply":true,"cleanup_tag":"running"}'),(b,w,true,'{"stop_on_reply":true}'),(d,w,true,'{"stop_on_booking":true}');
 insert into automation_runs(id,workspace_id,automation_id,contact_id,next_run_at) values(r,w,a,c,now()+interval '7 days'),(s,w,b,c,now()),(t,w,d,c,now()+interval '7 days');
 update automation_runs set claim_token=gen_random_uuid(),claim_started_at=now(),claim_expires_at=now()+interval '1 minute' where id=s;
 if stop_waiting_workflows(w,c,'reply_received')<>1 then raise exception 'incorrect cancellation';end if;
 if (select status from automation_runs where id=r)<>'stopped' then raise exception 'waiting reply run retained';end if;
 if (select status from automation_runs where id=s)<>'active' then raise exception 'in-flight claim revoked';end if;
 if (select status from automation_runs where id=t)<>'active' then raise exception 'unrelated workflow stopped';end if;
 if exists(select 1 from contacts where id=c and 'running'=any(tags)) then raise exception 'cleanup marker retained';end if;
 if stop_waiting_workflows(w,c,'booking_created')<>1 then raise exception 'booking cancellation missing';end if;
 if stop_waiting_workflows(w,c,'booking_created')<>0 then raise exception 'duplicate cancellation';end if;
 if has_function_privilege('authenticated','public.stop_waiting_workflows(uuid,uuid,text)','execute') then raise exception 'browser RPC exposed';end if;
end $$;
select 'IMMEDIATE_WORKFLOW_EXIT_PASS';
