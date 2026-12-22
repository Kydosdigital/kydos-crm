do $$
declare w uuid:='10000000-0000-0000-0000-000000000001';other uuid:='10000000-0000-0000-0000-000000000002';c uuid:=gen_random_uuid();o uuid:=gen_random_uuid();scanner uuid:=gen_random_uuid();m uuid:=gen_random_uuid();mo uuid:=gen_random_uuid();ms uuid:=gen_random_uuid();l uuid:=gen_random_uuid();result jsonb;f jsonb:='{"state":"clicked","tags_all":["state-fixture"]}';
begin
 insert into contacts(id,workspace_id,tags,email) values(c,w,array['state-fixture'],'clicked@example.invalid'),(o,w,array['state-fixture'],'opened@example.invalid'),(scanner,w,array['state-fixture'],'machine@example.invalid');
 insert into messages(id,workspace_id,contact_id,channel,direction,status,created_at) values(m,w,c,'email','out','sent',now()-interval '1 hour'),(mo,w,o,'email','out','sent',now()-interval '1 hour'),(ms,w,scanner,'email','out','sent',now()-interval '1 hour');
 insert into message_events(workspace_id,message_id,contact_id,type,machine) values(w,m,c,'clicked',false),(w,mo,o,'opened',false),(w,ms,scanner,'clicked',true);
 perform validate_pilot_list_filter(f);
 if marketing_contact_engagement_state((select x from contacts x where id=c),now())<>'clicked' or marketing_contact_engagement_state((select x from contacts x where id=o),now())<>'opened' or marketing_contact_engagement_state((select x from contacts x where id=scanner),now())<>'unseen' then raise exception 'Wrong engagement state';end if;
 insert into smart_lists(id,workspace_id,name,filter) values(l,w,'Engagement fixture',f);
 if preview_pilot_email_list(w,l)<>1 then raise exception 'Queue preview mismatch';end if;
 result:=match_marketing_smart_list(w,f,true);
 if jsonb_array_length(result->'rows')<>1 or result->'rows'->0->>'id'<>c::text then raise exception 'Smart list matching wrong: %',result;end if;
 if jsonb_array_length(match_marketing_smart_list(other,f,true)->'rows')<>0 then raise exception 'Foreign workspace match';end if;
 insert into messages(workspace_id,contact_id,channel,direction,status,created_at) values(w,c,'email','in','received',now());
 if preview_pilot_email_list(w,l)<>0 then raise exception 'Reply did not exclude clicked-no-booking segment';end if;
 begin perform validate_pilot_list_filter('{"state":"unrecognised"}');raise exception 'Invalid state accepted';exception when others then if sqlerrm='Invalid state accepted' then raise;end if;end;
 if has_function_privilege('authenticated','match_marketing_smart_list(uuid,jsonb,boolean)','execute') then raise exception 'Browser matcher RPC exposed';end if;
end $$;
select 'ENGAGEMENT_SMART_LIST_PASS';
