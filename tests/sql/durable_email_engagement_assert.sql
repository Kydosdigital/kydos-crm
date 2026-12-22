do $$
declare w uuid:='10000000-0000-0000-0000-000000000001';other uuid:='10000000-0000-0000-0000-000000000002';c uuid:=gen_random_uuid();t uuid:=gen_random_uuid();m uuid:=gen_random_uuid();mt uuid:=gen_random_uuid();badm uuid:=gen_random_uuid();a uuid:=gen_random_uuid();b uuid:=gen_random_uuid();o uuid:=gen_random_uuid();ta uuid:=gen_random_uuid();foreign_a uuid:=gen_random_uuid();bad uuid:=gen_random_uuid();result jsonb;
begin
 insert into contacts(id,workspace_id,tags,marketing_test_contact) values(c,w,array['engagement-fixture'],false),(t,w,array['engagement-fixture'],true);
 insert into messages(id,workspace_id,contact_id,channel,direction,status,created_at) values(m,w,c,'email','out','sent',now()-interval '1 hour'),(mt,w,t,'email','out','sent',now()-interval '1 hour'),(badm,w,c,'whatsapp','out','sent',now()-interval '1 hour');
 insert into automations(id,workspace_id,active,trigger_type,trigger_config) values
 (a,w,true,'email_clicked','{"click_url":"https://example.invalid/book","require_tags":["engagement-fixture"]}'),
 (b,w,true,'email_clicked','{"click_url":"https://example.invalid/other"}'),
 (o,w,true,'email_opened','{"require_tags":["engagement-fixture"]}'),
 (ta,w,true,'email_clicked','{"test_only":true,"require_tags":["engagement-fixture"]}'),
 (foreign_a,other,true,'email_clicked','{}'),
 (bad,w,true,'email_clicked','{"require_tags":"invalid"}');
 if record_email_engagement(badm,'clicked','https://example.invalid/book',false) is not null then raise exception 'Non-email event accepted';end if;
 if record_email_engagement(m,'clicked','javascript:alert(1)',false) is not null then raise exception 'Unsafe URL accepted';end if;
 if record_email_engagement(m,'clicked','https://example.invalid/book',true)<>w then raise exception 'Machine event not recorded';end if;
 perform record_email_engagement(m,'clicked','https://example.invalid/book',true);
 if (select count(*) from message_events where message_id=m)<>1 then raise exception 'Machine duplicate recorded';end if;
 if (process_marketing_email_engagement(20,w)->>'processed')<>'0' then raise exception 'Machine event triggered workflow';end if;
 perform record_email_engagement(m,'clicked','https://example.invalid/book',false);
 perform record_email_engagement(m,'clicked','https://example.invalid/book',false);
 if (select count(*) from message_events where message_id=m)<>2 then raise exception 'Human event dedupe failed';end if;
 if (process_marketing_email_engagement(20,other)->>'processed')<>'0' then raise exception 'Cross workspace drain';end if;
 result:=process_marketing_email_engagement(20,w);
 if result->>'failed'<>'1' or exists(select 1 from automation_runs where contact_id=c and automation_id=a) then raise exception 'Failed attempt did not roll back: %',result;end if;
 update automations set active=false where id=bad;
 update marketing_email_engagement_events set next_attempt_at=now() where message_id=m and not machine;
 result:=process_marketing_email_engagement(20,w);
 if result->>'processed'<>'1' or not exists(select 1 from automation_runs where contact_id=c and automation_id=a) then raise exception 'Retry failed: %',result;end if;
 if exists(select 1 from automation_runs where contact_id=c and automation_id in(b,ta,foreign_a)) then raise exception 'Trigger scope violated';end if;
 perform record_email_engagement(m,'opened',null,false);
 perform record_email_engagement(mt,'clicked','https://example.invalid/book',false);
 perform process_marketing_email_engagement(20,w);
 if not exists(select 1 from automation_runs where contact_id=c and automation_id=o) or not exists(select 1 from automation_runs where contact_id=t and automation_id=ta) or exists(select 1 from automation_runs where contact_id=t and automation_id=a) then raise exception 'Open or test isolation failed';end if;
 perform process_marketing_email_engagement(20,w);
 if (select count(*) from automation_runs where contact_id=c and automation_id=a)<>1 then raise exception 'Repeat enrolment';end if;
 if has_function_privilege('authenticated','public.record_email_engagement(uuid,text,text,boolean)','execute') or has_table_privilege('authenticated','public.marketing_email_engagement_events','select') then raise exception 'Browser engagement RPC exposed';end if;
end $$;
select 'DURABLE_EMAIL_ENGAGEMENT_PASS';
