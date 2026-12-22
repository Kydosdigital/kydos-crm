do $$
declare w uuid:='10000000-0000-0000-0000-000000000001';other uuid:='10000000-0000-0000-0000-000000000002';actor uuid:=gen_random_uuid();k uuid:=gen_random_uuid();d uuid;b uuid;s uuid;l uuid:=gen_random_uuid();changed uuid;
begin
 d:=save_marketing_campaign_draft(w,k,actor,'email','synthetic-campaign',null,'Subject','Body',null,'en_GB',null);
 if d<>save_marketing_campaign_draft(w,k,actor,'email','synthetic-campaign',null,'Subject','Body',null,'en_GB',null) then raise exception 'duplicate draft';end if;
 if exists(select 1 from campaign_batches where dispatch_key=d) then raise exception 'draft queued';end if;
 begin perform release_marketing_campaign_draft(w,d,actor,'pilot');raise exception 'unapproved release succeeded';exception when raise_exception then if sqlerrm='unapproved release succeeded' then raise;end if;end;
 if transition_marketing_campaign_draft(other,d,actor,'approve') then raise exception 'cross-tenant approval';end if;
 if not transition_marketing_campaign_draft(w,d,actor,'approve') then raise exception 'approval failed';end if;
 if exists(select 1 from campaign_batches where dispatch_key=d) then raise exception 'approval queued unexpectedly';end if;
 b:=release_marketing_campaign_draft(w,d,actor,'pilot');if b<>release_marketing_campaign_draft(w,d,actor,'pilot') then raise exception 'release duplicated';end if;
 if (select count(*) from campaign_batches where dispatch_key=d)<>1 then raise exception 'duplicate email queue';end if;
 d:=save_marketing_campaign_draft(w,gen_random_uuid(),actor,'whatsapp','synthetic-campaign',null,null,'','welcome','en_GB',null);
 if not transition_marketing_campaign_draft(w,d,actor,'approve') then raise exception 'approval failed';end if;
 s:=release_marketing_campaign_draft(w,d,actor,'legacy');if not exists(select 1 from scheduled_sends where id=s and marketing_draft_id=d) then raise exception 'legacy handoff missing';end if;
 insert into smart_lists(id,workspace_id,name,filter) values(l,w,'Test','{"tags_all":["original"]}');
 changed:=save_marketing_campaign_draft(w,gen_random_uuid(),actor,'email',null,l,'Subject','Message',null,'en_GB',null);
 if not transition_marketing_campaign_draft(w,changed,actor,'approve') then raise exception 'list approval failed';end if;
 update smart_lists set filter='{"tags_all":["changed"]}' where id=l;
 begin perform release_marketing_campaign_draft(w,changed,actor,'pilot');raise exception 'changed list released';exception when raise_exception then if sqlerrm='changed list released' then raise;end if;end;
 if has_function_privilege('authenticated','public.release_marketing_campaign_draft(uuid,uuid,uuid,text)','execute') or has_table_privilege('authenticated','public.scheduled_sends','insert') then raise exception 'browser approval bypass';end if;
end $$;
select 'CAMPAIGN_APPROVAL_PASS';
