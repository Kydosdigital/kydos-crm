do $$
declare w uuid:='10000000-0000-0000-0000-000000000001';other uuid:='10000000-0000-0000-0000-000000000002';c uuid:=gen_random_uuid();
begin
 insert into contacts(id,workspace_id) values(c,w);
 if not record_meta_whatsapp_inbound(w,c,'synthetic-wa-1',now()-interval '1 hour','hello',false) then raise exception 'first receipt lost';end if;
 if record_meta_whatsapp_inbound(w,c,'synthetic-wa-1',now(),'STOP',true) then raise exception 'duplicate accepted';end if;
 if record_meta_whatsapp_inbound(other,c,'synthetic-wa-2',now(),'hello',false) then raise exception 'cross workspace accepted';end if;
 if record_meta_whatsapp_inbound(w,c,'synthetic-wa-2',now()+interval '1 day','hello',false) then raise exception 'future timestamp accepted';end if;
 if not record_meta_whatsapp_inbound(w,c,'synthetic-wa-2',now(),'STOP',true) then raise exception 'stop not recorded';end if;
 if not (select whatsapp_opt_out from contacts where id=c) then raise exception 'stop not enforced';end if;
 if (select count(*) from messages where contact_id=c)<>2 then raise exception 'unexpected receipts';end if;
 if has_function_privilege('authenticated','public.record_meta_whatsapp_inbound(uuid,uuid,text,timestamptz,text,boolean)','execute') then raise exception 'client RPC exposed';end if;
end $$;
select 'WHATSAPP_SESSION_SAFETY_PASS';
