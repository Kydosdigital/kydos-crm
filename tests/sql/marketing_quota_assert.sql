do $$
declare w uuid:='10000000-0000-0000-0000-000000000001';fw uuid:='10000000-0000-0000-0000-000000000002';c uuid:='94000000-0000-0000-0000-000000000001';f uuid:=gen_random_uuid();m uuid:=gen_random_uuid();m2 uuid:=gen_random_uuid();m3 uuid:=gen_random_uuid();actor uuid:=gen_random_uuid();
begin
 insert into contacts(id,workspace_id,email,phone) values(c,w,'quota-test@example.invalid','+447700900155'),(f,fw,'quota-test@example.invalid','+447700900155');
 insert into messages(id,workspace_id,contact_id,channel,direction,status) values(m,w,c,'sms','out','queued'),(m2,w,c,'sms','out','queued'),(m3,fw,f,'sms','out','queued');
 if not set_marketing_rate_limit(w,'sms',1,2,actor) then raise exception 'setting limit failed';end if;
 if reserve_marketing_dispatch(w,c,m,'sms','+447700900155',false)<>'allowed' then raise exception 'initial reservation failed';end if;
 if reserve_marketing_dispatch(w,c,m,'sms','+447700900155',false)<>'duplicate' then raise exception 'duplicate reservation accepted';end if;
 if reserve_marketing_dispatch(w,c,m2,'sms','+447700900155',false)<>'rate_limited' then raise exception 'hourly limit ignored';end if;
 update marketing_dispatch_reservations set reserved_at=now()-interval '2 hours' where workspace_id=w and message_id=m;
 if reserve_marketing_dispatch(w,c,m2,'sms','+447700900155',false)<>'allowed' then raise exception 'rolling hour did not reopen';end if;
 if reserve_marketing_dispatch(fw,f,m3,'sms','+447700900155',false)<>'allowed' then raise exception 'cross workspace quota contamination';end if;
 if reserve_marketing_dispatch(w,c,m3,'sms','+447700900155',false)<>'blocked' then raise exception 'foreign message accepted';end if;
 if has_function_privilege('authenticated','public.reserve_marketing_dispatch(uuid,uuid,uuid,text,text,boolean)','execute') then raise exception 'browser reservation exposed';end if;
end $$;
-- Independent fixed IDs for the concurrent email reservation test.
insert into messages(id,workspace_id,contact_id,channel,direction,status) values
 ('94000000-0000-0000-0000-000000000011','10000000-0000-0000-0000-000000000001','94000000-0000-0000-0000-000000000001','email','out','queued'),
 ('94000000-0000-0000-0000-000000000012','10000000-0000-0000-0000-000000000001','94000000-0000-0000-0000-000000000001','email','out','queued');
select set_marketing_rate_limit('10000000-0000-0000-0000-000000000001','email',1,1,'94000000-0000-0000-0000-000000000099');
