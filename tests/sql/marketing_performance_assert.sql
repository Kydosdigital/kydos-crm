do $$
declare w uuid:='10000000-0000-0000-0000-000000000001';other uuid:='10000000-0000-0000-0000-000000000002';c uuid:=gen_random_uuid();a uuid:=gen_random_uuid();r uuid:=gen_random_uuid();m uuid:=gen_random_uuid();d uuid;report jsonb;row_data jsonb;
begin
 insert into contacts(id,workspace_id) values(c,w);
 insert into automations(id,workspace_id,name) values(a,w,'Performance fixture');
 insert into automation_runs(id,workspace_id,automation_id,contact_id) values(r,w,a,c);
 insert into messages(id,workspace_id,contact_id,channel,direction,status,provider_id,marketing_mode,automation_run_id,automation_step_position)
 values(m,w,c,'email','out','delivered','fake-accepted','live',r,0),
 (gen_random_uuid(),w,c,'email','out','failed',null,'live',r,0),
 (gen_random_uuid(),w,c,'email','out','sent','fake-test','test',r,0),
 (gen_random_uuid(),w,c,'email','out','sent','fake-old',null,r,0);
 insert into message_events(workspace_id,message_id,contact_id,type,machine) values(w,m,c,'opened',false),(w,m,c,'opened',false),(w,m,c,'clicked',true);
 d:=save_marketing_campaign_draft(w,gen_random_uuid(),gen_random_uuid(),'email','fixture',null,'Campaign fixture','Body',null,'en_GB',null);
 insert into messages(id,workspace_id,contact_id,channel,direction,status,provider_id,marketing_mode,marketing_campaign_draft_id)
 values(gen_random_uuid(),w,c,'email','out','sent','campaign-accepted','live',d),(gen_random_uuid(),w,c,'email','out','sent','campaign-test','test',d);
 report:=marketing_performance(w,30);
 select value into row_data from jsonb_array_elements(report->'rows') where value->>'source_id'=a::text;
 if row_data is null or row_data->>'records'<>'2' or row_data->>'accepted'<>'1' or row_data->>'opened'<>'1' or row_data->>'clicked'<>'0' or row_data->>'not_confirmed'<>'1' then raise exception 'Workflow performance incorrect: %',row_data;end if;
 select value into row_data from jsonb_array_elements(report->'rows') where value->>'source_id'=d::text;
 if row_data is null or row_data->>'records'<>'1' or row_data->>'accepted'<>'1' then raise exception 'Campaign performance incorrect: %',row_data;end if;
 if exists(select 1 from jsonb_array_elements(marketing_performance(other,30)->'rows') where value->>'source_id' in (a::text,d::text)) then raise exception 'Foreign attribution visible';end if;
 if has_function_privilege('authenticated','marketing_performance(uuid,integer)','execute') then raise exception 'Browser reporting RPC exposed';end if;
end $$;
select 'MARKETING_PERFORMANCE_PASS';
