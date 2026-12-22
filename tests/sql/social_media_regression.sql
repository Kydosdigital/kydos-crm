-- Real PostgreSQL semantics over a minimal Supabase-shaped fixture.
-- Storage objects in this database are metadata stubs, not real Storage API calls.
set role authenticated;
select set_config('request.jwt.claim.sub','20000000-0000-0000-0000-000000000001',false);
insert into public.media_assets(id,workspace_id,name,object_path,mime_type,size_bytes) values
 ('30000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000001','valid.jpg','10000000-0000-0000-0000-000000000001/30000000-0000-0000-0000-000000000001','image/jpeg',10),
 ('30000000-0000-0000-0000-000000000002','10000000-0000-0000-0000-000000000001','missing.jpg','10000000-0000-0000-0000-000000000001/30000000-0000-0000-0000-000000000002','image/jpeg',10),
 ('30000000-0000-0000-0000-000000000003','10000000-0000-0000-0000-000000000001','invalid.jpg','10000000-0000-0000-0000-000000000001/30000000-0000-0000-0000-000000000003','image/jpeg',10),
 ('30000000-0000-0000-0000-000000000004','10000000-0000-0000-0000-000000000001','unknown.jpg','10000000-0000-0000-0000-000000000001/30000000-0000-0000-0000-000000000004','image/jpeg',10);
insert into storage.objects(bucket_id,name,metadata) values
 ('crm-media','10000000-0000-0000-0000-000000000001/30000000-0000-0000-0000-000000000001','{"size":10,"mimetype":"image/jpeg"}'),
 ('crm-media','10000000-0000-0000-0000-000000000001/30000000-0000-0000-0000-000000000003','{"size":12,"mimetype":"image/jpeg"}'),
 ('crm-media','10000000-0000-0000-0000-000000000001/30000000-0000-0000-0000-000000000004','{}');
select public.test_assert((select count(*)=1 from public.ready_media_assets),'only matching actual object available');
select public.test_assert(not has_column_privilege('authenticated','public.media_assets','created_at','INSERT'),'cannot backdate reservation');
select public.test_assert(not has_column_privilege('authenticated','public.media_assets','cleanup_token','SELECT'),'lease token private');
select public.test_assert(not has_column_privilege('authenticated','public.media_assets','upload_state','UPDATE'),'cannot alter lifecycle');
select public.test_assert(not has_function_privilege('authenticated','public.media_cleanup_claim(uuid,integer)','EXECUTE'),'cleanup service only');
select public.create_post_with_media('10000000-0000-0000-0000-000000000001','client','facebook','caption',null,now(),false,array['30000000-0000-0000-0000-000000000001'::uuid]);
do $$ begin
 begin
 perform public.create_post_with_media('10000000-0000-0000-0000-000000000001','client','facebook','invalid',null,now(),false,array['30000000-0000-0000-0000-000000000002'::uuid]);
 raise exception 'unexpected success';
 exception when raise_exception then if sqlerrm <> 'Invalid or incomplete media attachment' then raise; end if; end;
 begin
 insert into public.post_media(workspace_id,post_id,asset_id) select '10000000-0000-0000-0000-000000000001',id,'30000000-0000-0000-0000-000000000003' from public.content_posts;
 raise exception 'unexpected success';
 exception when raise_exception then if sqlerrm <> 'Invalid or incomplete media attachment' then raise; end if; end;
end $$;
select public.test_assert((select count(*)=1 from public.content_posts),'atomic failed post left no row');
select set_config('request.jwt.claim.sub','20000000-0000-0000-0000-000000000002',false);
select public.test_assert((select count(*)=0 from public.ready_media_assets),'other tenant cannot read');
select public.test_assert((select count(*)=0 from storage.objects where bucket_id='crm-media'),'restrictive storage blocks other tenant');
select set_config('request.jwt.claim.sub','20000000-0000-0000-0000-000000000003',false);
select public.test_assert((select count(*)=1 from public.ready_media_assets),'client may view ready media');
do $$ begin
 begin
 insert into storage.objects(bucket_id,name,metadata) values('crm-media','10000000-0000-0000-0000-000000000001/30000000-0000-0000-0000-000000000002','{"size":10,"mimetype":"image/jpeg"}');
 raise exception 'unexpected client upload';
 exception when insufficient_privilege then null; end;
end $$;
reset role;

-- Fixture-only clock advancement bypasses browser grants.
update public.media_assets set created_at=now()-interval '2 days';
set role service_role;
select public.test_assert((select sum(total)=3 from public.media_cleanup_preview('10000000-0000-0000-0000-000000000001')),'preview counts only invalid reservations');
select public.test_assert((select count(*)=0 from public.media_cleanup_claim('10000000-0000-0000-0000-000000000002',10)),'cleanup scoped');
create temp table claims as select * from public.media_cleanup_claim('10000000-0000-0000-0000-000000000001',10);
select public.test_assert((select count(*)=3 from claims),'claim excludes valid referenced asset');
select public.test_assert((select count(*)=0 from public.media_cleanup_claim('10000000-0000-0000-0000-000000000001',10)),'second worker cannot claim leased rows');
select public.test_assert((select public.media_cleanup_inspect('10000000-0000-0000-0000-000000000001',asset_id,token)='remove' from claims where asset_id='30000000-0000-0000-0000-000000000003'),'known mismatch removal candidate');
select public.test_assert((select public.media_cleanup_inspect('10000000-0000-0000-0000-000000000001',asset_id,token)='hold' from claims where asset_id='30000000-0000-0000-0000-000000000004'),'unknown metadata held');
select public.test_assert((select not public.media_cleanup_finish('10000000-0000-0000-0000-000000000001',asset_id,token) from claims where asset_id='30000000-0000-0000-0000-000000000003'),'cannot report deleted when still present');
-- Simulate late committed valid upload and confirmed API removal in this mock.
insert into storage.objects(bucket_id,name,metadata) values('crm-media','10000000-0000-0000-0000-000000000001/30000000-0000-0000-0000-000000000002','{"size":10,"mimetype":"image/jpeg"}');
select public.test_assert((select public.media_cleanup_inspect('10000000-0000-0000-0000-000000000001',asset_id,token)='retain' from claims where asset_id='30000000-0000-0000-0000-000000000002'),'late matching object retained');
delete from storage.objects where bucket_id='crm-media' and name='10000000-0000-0000-0000-000000000001/30000000-0000-0000-0000-000000000003';
select public.test_assert((select bool_and(public.media_cleanup_finish('10000000-0000-0000-0000-000000000001',asset_id,token)) from claims),'finish all after reconciliation');
select public.test_assert((select count(*)=2 from public.ready_media_assets),'late valid asset restored');
select public.test_assert((select count(*)=2 from public.media_assets where upload_state='quarantined'),'invalid tombstones retained');
reset role;
select 'SOCIAL_MEDIA_SQL_PASS' as result;
