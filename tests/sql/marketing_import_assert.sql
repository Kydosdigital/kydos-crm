
do $test$
declare w uuid:='10000000-0000-0000-0000-000000000001';c uuid:=gen_random_uuid();a uuid:=gen_random_uuid();r uuid:=gen_random_uuid();
begin
 insert into contacts(id,workspace_id,email_opt_out,whatsapp_opt_out,marketing_consent)
 values(c,w,false,true,'{"email":{"status":"confirmed","source":"synthetic form","date":"2026-01-01"}}');
 insert into automations(id,workspace_id) values(a,w);
 insert into automation_steps(workspace_id,automation_id,position,type,config) values(w,a,0,'send_email_template','{"template":"Synthetic"}');
 insert into messages(workspace_id,contact_id,automation_run_id,automation_step_position) values(w,c,r,0);
 begin
  insert into messages(workspace_id,contact_id,automation_run_id) values(w,c,r);
  raise exception 'invalid attribution accepted';
 exception when check_violation then null;end;
 begin
  update contacts set marketing_consent='[]' where id=c;
  raise exception 'invalid evidence accepted';
 exception when check_violation then null;end;
end $test$;
select 'MARKETING_IMPORT_SCHEMA_PASS';
