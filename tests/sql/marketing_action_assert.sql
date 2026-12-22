do $$
declare w uuid:='10000000-0000-0000-0000-000000000001';other uuid:='10000000-0000-0000-0000-000000000002';c uuid:=gen_random_uuid();m uuid:=gen_random_uuid();l uuid:=gen_random_uuid();n uuid:=gen_random_uuid();x uuid:=gen_random_uuid();
begin
 insert into contacts(id,workspace_id,tags) values(c,w,array['audience']);
 insert into messages(id,workspace_id,contact_id,channel,direction,status) values(m,w,c,'email','out','sent');
 insert into marketing_action_links(id,workspace_id,slug,label,tag,required_tag) values(l,w,'yes','Request details','interested','audience'),(x,other,'yes','Other workspace','wrong',null);
 insert into marketing_action_links(id,workspace_id,slug,label,tag,stop_marketing) values(n,w,'stop','Stop','no contact',true);
 if confirm_marketing_action(m,x)<>'unavailable' then raise exception 'cross tenant action';end if;
 if confirm_marketing_action(m,l)<>'confirmed' or confirm_marketing_action(m,l)<>'confirmed' then raise exception 'action not idempotent';end if;
 if (select count(*) from marketing_action_redemptions where link_id=l)<>1 then raise exception 'duplicate redemption';end if;
 if not (select 'interested'=any(tags) from contacts where id=c) then raise exception 'tag not applied';end if;
 if confirm_marketing_action(m,n)<>'confirmed' then raise exception 'opt-out not confirmed';end if;
 if not (select email_opt_out and sms_opt_out and whatsapp_opt_out from contacts where id=c) then raise exception 'opt-out not all channels';end if;
 if has_function_privilege('authenticated','public.confirm_marketing_action(uuid,uuid)','execute') then raise exception 'client RPC exposed';end if;
end $$;
select 'CONFIRMED_MARKETING_ACTION_PASS';
