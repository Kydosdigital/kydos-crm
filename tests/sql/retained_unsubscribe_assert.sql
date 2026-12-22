do $$
declare w uuid:='10000000-0000-0000-0000-000000000001';c uuid:=gen_random_uuid();r uuid:=gen_random_uuid();t uuid:=gen_random_uuid();
begin
 insert into contacts(id,workspace_id,email,phone) values(c,w,'unsubscribe-test@example.invalid','+447700900123'),(t,w,'wa-stop-test@example.invalid','+447700900124');
 if not unsubscribe_marketing_contact(c) or not unsubscribe_marketing_contact(c) then raise exception 'unsubscribe not idempotent';end if;
 if not (select marketing_suppressed and email_opt_out and sms_opt_out and whatsapp_opt_out from contacts where id=c) then raise exception 'unsubscribe flags missing';end if;
 delete from contacts where id=c;
 insert into contacts(id,workspace_id,email) values(r,w,'UNSUBSCRIBE-TEST@example.invalid');
 if marketing_workflow_allowed(w,r,false) then raise exception 'unsubscribe lost after reimport';end if;
 if not record_meta_whatsapp_inbound(w,t,'synthetic-stop-retained',now(),'STOP',true) then raise exception 'STOP event not accepted';end if;
 if (select marketing_suppressed from contacts where id=t) is distinct from true then raise exception 'STOP not retained';end if;
 if has_function_privilege('authenticated','public.unsubscribe_marketing_contact(uuid)','execute') then raise exception 'public database function exposed';end if;
end $$;
select 'RETAINED_UNSUBSCRIBE_PASS';
