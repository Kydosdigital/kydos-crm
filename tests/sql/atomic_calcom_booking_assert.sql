do $$
declare w uuid:='10000000-0000-0000-0000-000000000001';c uuid:=gen_random_uuid();nurture uuid:=gen_random_uuid();reminder uuid:=gen_random_uuid();r uuid:=gen_random_uuid();bk uuid;replacement uuid;result jsonb;
begin
 insert into contacts(id,workspace_id,email,tags) values(c,w,'booking-fixture@example.invalid',array['active','campaign']);
 insert into automations(id,workspace_id,active,trigger_type,trigger_config) values
 (nurture,w,true,'contact_created','{"stop_on_booking":true,"cleanup_tag":"active"}'),
 (reminder,w,true,'booking_created','{"require_tags":["campaign"]}');
 insert into automation_runs(id,workspace_id,automation_id,contact_id,next_run_at) values(r,w,nurture,c,now()+interval '7 days');
 result:=record_calcom_booking_event(w,'BOOKING_CREATED','synthetic-uid',null,'booking-fixture@example.invalid','Synthetic','Test',now()+interval '1 day',now()+interval '1 day 20 minutes');
 if result->>'created'<>'true' then raise exception 'Booking not stored';end if;
 bk:=(result->>'booking_id')::uuid;
 if (select status from automation_runs where id=r)<>'stopped' or not exists(select 1 from contacts where id=c and 'booked'=any(tags) and not('active'=any(tags))) then raise exception 'Nurture not stopped';end if;
 if not exists(select 1 from automation_runs where workspace_id=w and contact_id=c and automation_id=reminder and context->>'booking_id'=bk::text and status='active') then raise exception 'Reminder not enrolled';end if;
 result:=record_calcom_booking_event(w,'BOOKING_CREATED','synthetic-uid',null,'booking-fixture@example.invalid','Synthetic','Test',now()+interval '1 day',now()+interval '1 day 20 minutes');
 if result->>'created'<>'false' then raise exception 'Duplicate booking replayed';end if;
 result:=record_calcom_booking_event(w,'BOOKING_RESCHEDULED','synthetic-new-uid','synthetic-uid','booking-fixture@example.invalid','Synthetic','Reschedule',now()+interval '2 days',now()+interval '2 days 20 minutes');
 replacement:=(result->>'booking_id')::uuid;
 if (select status from bookings where id=bk)<>'cancelled' or exists(select 1 from automation_runs where contact_id=c and automation_id=reminder and context->>'booking_id'=bk::text and status='active') then raise exception 'Old reminder remained active';end if;
 if not exists(select 1 from automation_runs where contact_id=c and automation_id=reminder and context->>'booking_id'=replacement::text and status='active') then raise exception 'New reminder missing';end if;
 result:=record_calcom_booking_event(w,'BOOKING_CANCELLED','synthetic-new-uid',null,'booking-fixture@example.invalid','Synthetic',null,null,null);
 if result->>'created'<>'true' or exists(select 1 from automation_runs where contact_id=c and automation_id=reminder and status='active') then raise exception 'Cancellation did not stop reminder';end if;
 if exists(select 1 from contacts where id=c and 'booked'=any(tags)) then raise exception 'Cancelled booking still marked active';end if;
 result:=record_calcom_booking_event(w,'BOOKING_CANCELLED','synthetic-new-uid',null,'booking-fixture@example.invalid','Synthetic',null,null,null);
 if result->>'created'<>'false' then raise exception 'Cancellation replayed';end if;
 result:=record_calcom_booking_event(w,'BOOKING_CREATED','synthetic-new-contact',null,'fresh-booking@example.invalid','Fresh Booking','Test',now()+interval '3 days',null);
 if not exists(select 1 from contacts where id=(result->>'contact_id')::uuid and email_opt_out and sms_opt_out and whatsapp_opt_out) then raise exception 'Booking inferred marketing consent';end if;
 if has_function_privilege('authenticated','record_calcom_booking_event(uuid,text,text,text,text,text,text,timestamptz,timestamptz)','execute') then raise exception 'Booking receipt RPC exposed';end if;
end $$;
select 'ATOMIC_CALCOM_BOOKING_PASS';
