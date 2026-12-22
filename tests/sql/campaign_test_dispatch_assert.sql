do $$
declare w uuid:='10000000-0000-0000-0000-000000000001';other uuid:='10000000-0000-0000-0000-000000000002';actor uuid:=gen_random_uuid();c uuid:=gen_random_uuid();live uuid:=gen_random_uuid();suppressed uuid:=gen_random_uuid();d uuid;k uuid:=gen_random_uuid();claim jsonb;
begin
 insert into contacts(id,workspace_id,email,marketing_test_contact,marketing_suppressed) values(c,w,'draft-test@example.invalid',true,false),(live,w,'draft-live@example.invalid',false,false),(suppressed,w,'draft-suppressed@example.invalid',true,true);
 d:=save_marketing_campaign_draft(w,gen_random_uuid(),actor,'email','campaign',null,'Test subject','Synthetic body',null,'en_GB',null);
 if claim_marketing_campaign_test(other,d,c,actor,k) is not null or claim_marketing_campaign_test(w,d,live,actor,k) is not null or claim_marketing_campaign_test(w,d,suppressed,actor,k) is not null then raise exception 'Unsafe test claim accepted';end if;
 claim:=claim_marketing_campaign_test(w,d,c,actor,k);
 if claim is null or claim->'contact'->>'id' is distinct from c::text or claim->'draft'->>'id' is distinct from d::text then raise exception 'Test claim failed';end if;
 if claim_marketing_campaign_test(w,d,c,actor,k) is not null then raise exception 'Duplicate test claim';end if;
 if finish_marketing_campaign_test(other,(claim->>'id')::uuid,actor,true) or finish_marketing_campaign_test(w,(claim->>'id')::uuid,gen_random_uuid(),true) then raise exception 'Cross-scope test completion';end if;
 if not finish_marketing_campaign_test(w,(claim->>'id')::uuid,actor,true) or finish_marketing_campaign_test(w,(claim->>'id')::uuid,actor,true) then raise exception 'Test completion failed';end if;
 if (select status from marketing_campaign_drafts where id=d)<>'draft' or exists(select 1 from scheduled_sends where marketing_draft_id=d) then raise exception 'Test released live campaign';end if;
 if has_function_privilege('authenticated','public.claim_marketing_campaign_test(uuid,uuid,uuid,uuid,uuid)','execute') then raise exception 'Browser test claim exposed';end if;
end $$;
select 'CAMPAIGN_TEST_DISPATCH_PASS';
