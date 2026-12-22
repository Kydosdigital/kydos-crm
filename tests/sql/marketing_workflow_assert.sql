
do $test$
declare w uuid:='10000000-0000-0000-0000-000000000001'; fw uuid:='10000000-0000-0000-0000-000000000002';
 c uuid:=gen_random_uuid(); a uuid:=gen_random_uuid(); b uuid:=gen_random_uuid(); d uuid:=gen_random_uuid(); foreign_a uuid:=gen_random_uuid(); draft uuid:=gen_random_uuid();
 r uuid; tok uuid:=gen_random_uuid();
begin
 if has_function_privilege('authenticated','mutate_workflow_tags(uuid,uuid,text[],text[])','execute') or has_function_privilege('anon','finish_workflow_with_cleanup(uuid,uuid,uuid,text,text)','execute') then raise exception 'marketing ACL wrong';end if;
 insert into contacts(id,workspace_id,tags) values(c,w,array['audience','active marker']);
 insert into automations(id,workspace_id,active,trigger_type,trigger_config) values
  (a,w,true,'tag_added','{"tag":"start","require_tags":["audience"],"exclude_tags":["client"]}'),
  (b,w,true,'tag_removed','{"tag":"active marker","require_tags":["audience"]}'),
  (d,w,true,'tag_added','{"tag":"start","require_tags":["missing"]}'),
  (foreign_a,fw,true,'tag_added','{"tag":"start"}');
 insert into automations(id,workspace_id,trigger_type,trigger_config) values(draft,w,'tag_added','{"tag":"start"}');
 if exists(select 1 from automations where id=draft and active) then raise exception 'new workflow not paused';end if;
 if mutate_workflow_tags(w,c,array['start'],array[]::text[])<>1 then raise exception 'tag enable transition incorrect';end if;
 if mutate_workflow_tags(w,c,array['start'],array[]::text[])<>0 then raise exception 'repeated tag replay';end if;
 if exists(select 1 from automation_runs where contact_id=c and automation_id in (d,foreign_a,draft)) then raise exception 'scope leaked';end if;
 select id into r from automation_runs where contact_id=c and automation_id=a;
 update automation_runs set claim_token=tok,claim_started_at=clock_timestamp(),claim_expires_at=clock_timestamp()+interval '5 minutes' where id=r;
 if finish_workflow_with_cleanup(w,r,gen_random_uuid(),'done','active marker') then raise exception 'wrong cleanup token';end if;
 if not finish_workflow_with_cleanup(w,r,tok,'done','active marker') then raise exception 'cleanup failed';end if;
 if exists(select 1 from contacts where id=c and 'active marker'=any(tags)) then raise exception 'cleanup tag retained';end if;
 if not exists(select 1 from automation_runs where contact_id=c and automation_id=b) then raise exception 'tag removal did not enrol';end if;
 if finish_workflow_with_cleanup(w,r,tok,'done','active marker') then raise exception 'cleanup replay';end if;
 begin
  perform mutate_workflow_tags(fw,c,array['foreign'],array[]::text[]);
  raise exception 'foreign contact mutation accepted';
 exception when raise_exception then if sqlerrm='foreign contact mutation accepted' then raise;end if;end;
end $test$;
select 'MARKETING_WORKFLOW_SQL_PASS';
