do $$
declare w uuid:='10000000-0000-0000-0000-000000000001';fw uuid:='10000000-0000-0000-0000-000000000002';c uuid:=gen_random_uuid();t uuid:=gen_random_uuid();f uuid:=gen_random_uuid();r uuid:=gen_random_uuid();actor uuid:=gen_random_uuid();a jsonb;b uuid;
begin
 insert into contacts(id,workspace_id,email,phone,tags) values(c,w,'synthetic-suppressed@example.invalid','+447700900111',array['protect-test']),(t,w,'synthetic-test@example.invalid','+447700900222',array['protect-test']),(f,fw,'synthetic-suppressed@example.invalid','+447700900111',array['protect-test']);
 if not marketing_dispatch_allowed(w,c,'email','synthetic-suppressed@example.invalid',false) then raise exception 'normal eligible contact blocked';end if;
 if marketing_dispatch_allowed(fw,c,'email','synthetic-suppressed@example.invalid',false) then raise exception 'cross tenant allowed';end if;
 if marketing_dispatch_allowed(w,c,'email','other@example.invalid',false) then raise exception 'changed recipient allowed';end if;
 if not set_marketing_contact_protection(w,t,actor,false,true,'synthetic test identity') then raise exception 'test flag not set';end if;
 if marketing_workflow_allowed(w,t,false) or not marketing_workflow_allowed(w,t,true) or marketing_workflow_allowed(w,c,true) then raise exception 'test/live isolation failed';end if;
 if not set_marketing_contact_protection(w,c,actor,true,false,'synthetic suppression') then raise exception 'suppression not set';end if;
 if marketing_dispatch_allowed(w,c,'email','synthetic-suppressed@example.invalid',false) or marketing_dispatch_allowed(w,c,'sms','+447700900111',false) then raise exception 'suppression bypassed';end if;
 if not marketing_dispatch_allowed(fw,f,'email','synthetic-suppressed@example.invalid',false) then raise exception 'suppression crossed workspace';end if;
 delete from contacts where id=c;
 insert into contacts(id,workspace_id,email,phone,tags) values(r,w,'Synthetic-Suppressed@example.invalid','+447700900111',array['protect-test']);
 if marketing_workflow_allowed(w,r,false) then raise exception 'reimport evaded preserved suppression';end if;
 a:=marketing_tag_audience(w,'protect-test','email',90);if (a->>'total')::int<>0 then raise exception 'protected contacts returned by bulk audience';end if;
 if exists(select 1 from marketing_eligible_ids(w,array[r,t,f])) then raise exception 'list eligibility leaked';end if;
 b:=enqueue_pilot_email_campaign(w,gen_random_uuid(),'protect-test','Synthetic','Synthetic',null);
 perform prepare_email_campaign_batch(b);
 if exists(select 1 from campaign_batch_recipients where batch_id=b and status='queued') then raise exception 'protected contacts queued';end if;
 if has_function_privilege('authenticated','public.marketing_dispatch_allowed(uuid,uuid,text,text,boolean)','execute') or has_table_privilege('authenticated','public.marketing_suppressions','select') then raise exception 'marketing suppression data exposed';end if;
end $$;
select 'MARKETING_PROTECTION_PASS';
