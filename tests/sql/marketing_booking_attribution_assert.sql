do $$
declare w uuid:='10000000-0000-0000-0000-000000000001';other uuid:='10000000-0000-0000-0000-000000000002';c uuid:=gen_random_uuid();d uuid;m uuid:=gen_random_uuid();test_m uuid:=gen_random_uuid();r jsonb;bk uuid;start_at timestamptz:=now()+interval '4 days';
begin
 insert into contacts(id,workspace_id,email) values(c,w,'attribution-fixture@example.invalid');
 d:=save_marketing_campaign_draft(w,gen_random_uuid(),gen_random_uuid(),'email','attribution-fixture',null,'Attribution fixture','Body',null,null,null);
 insert into messages(id,workspace_id,contact_id,channel,direction,status,provider_id,marketing_mode,marketing_campaign_draft_id,created_at) values
 (m,w,c,'email','out','sent','attribution-receipt','live',d,now()-interval '2 days'),
 (test_m,w,c,'email','out','sent','attribution-test-receipt','test',d,now()-interval '1 day');
 insert into message_events(workspace_id,message_id,contact_id,type,machine,created_at) values(w,m,c,'clicked',false,now()-interval '1 day'),(w,test_m,c,'clicked',false,now()-interval '1 hour');
 r:=record_calcom_booking_event(w,'BOOKING_CREATED','attribution-booking',null,'attribution-fixture@example.invalid','Test','Test',start_at,null);
 bk:=(r->>'booking_id')::uuid;
 if not exists(select 1 from marketing_booking_attributions where booking_id=bk and message_id=m and campaign_id=d and method='click') then raise exception 'Last live click not attributed';end if;
 perform record_calcom_booking_event(w,'BOOKING_CREATED','attribution-booking',null,'attribution-fixture@example.invalid','Test','Test',start_at,null);
 perform record_calcom_booking_event(w,'BOOKING_RESCHEDULED','attribution-booking-rescheduled','attribution-booking','attribution-fixture@example.invalid','Test','Test',start_at+interval '1 day',null);
 if (select count(*) from marketing_booking_attributions where contact_id=c)<>1 then raise exception 'Duplicate/reschedule inflated conversions';end if;
 if not exists(select 1 from jsonb_array_elements(marketing_booking_report(w,30)->'rows') where value->>'source_id'=d::text and value->>'bookings'='1') then raise exception 'Report missing booking';end if;
 if exists(select 1 from jsonb_array_elements(marketing_booking_report(other,30)->'rows') where value->>'source_id'=d::text) then raise exception 'Foreign report exposed';end if;
 if has_function_privilege('authenticated','marketing_booking_report(uuid,integer)','execute') then raise exception 'Browser RPC exposed';end if;
end $$;
select 'MARKETING_BOOKING_ATTRIBUTION_PASS';
