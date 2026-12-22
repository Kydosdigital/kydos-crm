do $$
declare w uuid:='10000000-0000-0000-0000-000000000001';other uuid:='10000000-0000-0000-0000-000000000002';actor uuid:=gen_random_uuid();d uuid;r public.whatsapp_campaign_recipients%rowtype;second public.whatsapp_campaign_recipients%rowtype;
begin
 insert into contacts(id,workspace_id,tags,phone) select gen_random_uuid(),w,array['wa-queue-451-fixture'],'+447700'||lpad(i::text,6,'0') from generate_series(1,451) i;
 insert into contacts(id,workspace_id,tags,phone,marketing_test_contact,marketing_suppressed) values
 (gen_random_uuid(),w,array['wa-queue-451-fixture'],'+447755900001',true,false),
 (gen_random_uuid(),w,array['wa-queue-451-fixture'],'+447755900002',false,true),
 (gen_random_uuid(),other,array['wa-queue-451-fixture'],'+447755900003',false,false);
 d:=save_marketing_campaign_draft(w,gen_random_uuid(),actor,'whatsapp','wa-queue-451-fixture',null,null,'{{first_name:-there}}','example_approved_template','en_GB',null);
 begin perform release_whatsapp_campaign(w,d,actor);raise exception 'Unapproved release accepted';exception when others then if sqlerrm='Unapproved release accepted' then raise;end if;end;
 if not transition_marketing_campaign_draft(w,d,actor,'approve') then raise exception 'Approval failed';end if;
 if release_whatsapp_campaign(w,d,actor)<>d or release_whatsapp_campaign(w,d,actor)<>d then raise exception 'Release not idempotent';end if;
 if prepare_due_whatsapp_campaign(other) is not null then raise exception 'Foreign batch available';end if;
 if prepare_due_whatsapp_campaign(w)<>d then raise exception 'Snapshot failed';end if;
 if (select count(*) from whatsapp_campaign_recipients where batch_id=d and status='queued')<>451 or (select count(*) from whatsapp_campaign_recipients where batch_id=d and status='excluded')<>2 then raise exception 'Incomplete or unsafe snapshot';end if;
 if exists(select 1 from claim_whatsapp_campaign_recipient(other)) then raise exception 'Foreign claim';end if;
 select * into r from claim_whatsapp_campaign_recipient(w);
 if r.id is null or preflight_whatsapp_campaign_recipient(w,r.id,r.claim_token)<>'ready' or preflight_whatsapp_campaign_recipient(other,r.id,r.claim_token)<>'lost' then raise exception 'Claim preflight failed';end if;
 if not finish_whatsapp_campaign_recipient(w,r.id,r.claim_token,'deferred',null,false) then raise exception 'Quota deferral failed';end if;
 if not exists(select 1 from whatsapp_campaign_recipients where id=r.id and status='queued' and retry_after>now()) then raise exception 'Deferred recipient retry missing';end if;
 select * into second from claim_whatsapp_campaign_recipient(w);
 if second.id=r.id or second.id is null then raise exception 'Deferred row reclaimed';end if;
 update contacts set marketing_suppressed=true where id=second.contact_id;
 if preflight_whatsapp_campaign_recipient(w,second.id,second.claim_token)<>'excluded' then raise exception 'Late suppression missed';end if;
 if not finish_whatsapp_campaign_recipient(w,second.id,second.claim_token,'excluded',null,false) then raise exception 'Exclusion failed';end if;
 select * into second from claim_whatsapp_campaign_recipient(w);
 if finish_whatsapp_campaign_recipient(w,second.id,second.claim_token,'sent',null,false) then raise exception 'Missing provider receipt accepted';end if;
 if not finish_whatsapp_campaign_recipient(w,second.id,second.claim_token,'sent','synthetic-receipt',false) then raise exception 'Receipt finish failed';end if;
 select * into second from claim_whatsapp_campaign_recipient(w);
 if not cancel_whatsapp_campaign(w,d) then raise exception 'Cancel failed';end if;
 if preflight_whatsapp_campaign_recipient(w,second.id,second.claim_token)<>'lost' or exists(select 1 from claim_whatsapp_campaign_recipient(w)) then raise exception 'Cancelled queue could send';end if;
 if (select status from whatsapp_campaign_recipients where id=second.id)<>'unknown' then raise exception 'In-flight cancellation not quarantined';end if;
 if has_function_privilege('authenticated','public.claim_whatsapp_campaign_recipient(uuid)','execute') or has_table_privilege('authenticated','public.whatsapp_campaign_recipients','select') then raise exception 'Browser queue access';end if;
end $$;
select 'DURABLE_WHATSAPP_CAMPAIGN_PASS';
