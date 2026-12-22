
do $test$
declare
  w uuid:='10000000-0000-0000-0000-000000000001'; fw uuid:='10000000-0000-0000-0000-000000000002';
  a uuid:=gen_random_uuid(); b uuid:=gen_random_uuid(); invalid uuid:=gen_random_uuid(); big uuid:=gen_random_uuid();
  c uuid:=gen_random_uuid(); d uuid:=gen_random_uuid(); f uuid:=gen_random_uuid(); malformed uuid:=gen_random_uuid();
  ts timestamptz:='2026-12-22 12:00:00+00'; n integer;
begin
  if has_function_privilege('anon','process_due_date_triggers(timestamptz)','execute') or has_function_privilege('authenticated','process_due_date_triggers(timestamptz)','execute') or not has_function_privilege('service_role','process_due_date_triggers(timestamptz)','execute') then raise exception 'date trigger ACL wrong'; end if;
  insert into automations(id,workspace_id,trigger_type,trigger_config) values
    (a,w,'date_reached','{"field":"renewal","offset_days":"-7","yearly":"0"}'),
    (b,w,'date_reached','{"field":"birthday","offset_days":"0","yearly":"1"}'),
    (invalid,w,'date_reached','{"field":"renewal","offset_days":"oops"}'),
    (big,w,'date_reached','{"field":"oversize"}');
  insert into contacts(id,workspace_id,custom) values
    (c,w,'{"renewal":"2026-12-29","birthday":"1990-01-01"}'),
    (d,w,'{"renewal":"2026-12-01","birthday":"1990-12-22"}'),
    (f,fw,'{"renewal":"2026-12-29","birthday":"1990-12-22"}'),
    (malformed,w,'{"renewal":"2026-12-32","birthday":"1990-12-99"}');
  insert into contacts(workspace_id,custom) select w,'{"oversize":"2026-12-22"}' from generate_series(1,501);
  if exists(select 1 from process_due_date_triggers('2026-12-22 07:59:59+00')) then raise exception 'early run'; end if;
  select coalesce(sum(enrolled),0) into n from process_due_date_triggers(ts);
  if n<>2 then raise exception 'expected exactly two scoped enrolments, got %',n; end if;
  if not exists(select 1 from automation_runs r where r.automation_id=a and r.contact_id=c) or not exists(select 1 from automation_runs r where r.automation_id=b and r.contact_id=d) then raise exception 'matching pair missing'; end if;
  if exists(select 1 from automation_runs r where r.automation_id in (a,b,invalid,big) and not ((r.automation_id=a and r.contact_id=c) or (r.automation_id=b and r.contact_id=d))) then raise exception 'unmatched/foreign/oversized enrolment'; end if;
  if exists(select 1 from automations x where x.id in (a,b) and x.last_date_check is distinct from date '2026-12-22') then raise exception 'success date not recorded'; end if;
  if exists(select 1 from automations x where x.id in (invalid,big) and (x.last_date_check is not null or x.date_trigger_error is null or x.date_trigger_retry_after is distinct from ts+interval '10 minutes')) then raise exception 'failure not recorded safely'; end if;
  -- Even completed runs must not repeat on the same calendar day.
  update automation_runs set status='done' where automation_id in (a,b);
  if exists(select 1 from process_due_date_triggers(ts+interval '1 minute')) then raise exception 'same day reprocessed'; end if;
  update automations set trigger_config='{"field":"nonexistent"}' where id=invalid;
  select count(*) into n from process_due_date_triggers(ts+interval '11 minutes') p where p.automation_id=invalid and not p.failed;
  if n<>1 then raise exception 'fixed date trigger was not retried'; end if;
  if date_trigger_contact_date('2023-02-29') is not null or date_trigger_contact_date('2024-02-29') is distinct from date '2024-02-29' then raise exception 'invalid date handling'; end if;
end $test$;
select 'DATE_TRIGGER_SQL_PASS';
