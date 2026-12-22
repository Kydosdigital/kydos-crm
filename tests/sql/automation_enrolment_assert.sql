do $test$
declare w uuid:='10000000-0000-0000-0000-000000000001'; contact uuid:='20000000-0000-0000-0000-000000000001';
  a uuid:='30000000-0000-0000-0000-000000000003'; booking_auto uuid:='30000000-0000-0000-0000-000000000004'; r record; first_id uuid;
begin
  if has_function_privilege('authenticated','enrol_automation_once(uuid,uuid,uuid,jsonb,boolean)','execute') or not has_function_privilege('service_role','enrol_automation_once(uuid,uuid,uuid,jsonb,boolean)','execute') then raise exception 'enrolment role mismatch'; end if;
  if (select count(*) from automation_runs where workspace_id=w and automation_id=a and contact_id=contact and status='active')<>1 then raise exception 'concurrent enrolments duplicated'; end if;
  select * into r from enrol_automation_once(w,a,contact);
  if r.created then raise exception 'existing active run duplicated'; end if;
  update automation_runs set status='done' where id=r.run_id;
  select * into r from enrol_automation_once(w,a,contact,'{}',true);
  if r.created then raise exception 'noisy event replayed within a day'; end if;
  select * into r from enrol_automation_once(w,a,contact);
  if not r.created then raise exception 'manual enrolment after completion refused'; end if;

  select * into r from enrol_automation_once(w,booking_auto,contact,'{"booking_id":"80000000-0000-0000-0000-000000000001"}');
  if not r.created then raise exception 'first booking not enrolled'; end if;
  first_id:=r.run_id;
  select * into r from enrol_automation_once(w,booking_auto,contact,'{"booking_id":"80000000-0000-0000-0000-000000000001"}');
  if r.created or r.run_id<>first_id then raise exception 'same active booking duplicated'; end if;
  select * into r from enrol_automation_once(w,booking_auto,contact,'{"booking_id":"80000000-0000-0000-0000-000000000002"}');
  if not r.created then raise exception 'distinct booking improperly blocked'; end if;
  begin
    perform enrol_automation_once(w,booking_auto,contact,'{"booking_id":"80000000-0000-0000-0000-000000000003"}');
    raise exception 'foreign booking accepted';
  exception when raise_exception then if sqlerrm='foreign booking accepted' then raise; end if; end;
  begin
    perform enrol_automation_once(w,a,'20000000-0000-0000-0000-000000000002');
    raise exception 'foreign contact accepted';
  exception when raise_exception then if sqlerrm='foreign contact accepted' then raise; end if; end;
  begin
    perform enrol_automation_once(w,'30000000-0000-0000-0000-000000000002',contact);
    raise exception 'paused automation accepted';
  exception when raise_exception then if sqlerrm='paused automation accepted' then raise; end if; end;
end $test$;
select 'AUTOMATION_ENROLMENT_SQL_PASS';