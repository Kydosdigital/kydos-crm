-- Disposable PostgreSQL fixture: exercise queue claim and receipt semantics.
set role service_role;
insert into public.social_accounts(id,workspace_id,platform,external_id,display_name,connection_status) values
 ('60000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000001','facebook','111','Facebook A','connected'),
 ('60000000-0000-0000-0000-000000000002','10000000-0000-0000-0000-000000000001','instagram','222','Instagram A','connected'),
 ('60000000-0000-0000-0000-000000000003','10000000-0000-0000-0000-000000000002','facebook','333','Facebook B','connected');
insert into public.social_account_credentials(account_id,workspace_id,encrypted_token,provider_page_id,provider_user_id,connected_by) values
 ('60000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000001','fake-one','111','777','20000000-0000-0000-0000-000000000001'),
 ('60000000-0000-0000-0000-000000000002','10000000-0000-0000-0000-000000000001','fake-two','111','777','20000000-0000-0000-0000-000000000001'),
 ('60000000-0000-0000-0000-000000000003','10000000-0000-0000-0000-000000000002','fake-three','333','888','20000000-0000-0000-0000-000000000002');
insert into public.content_posts(id,workspace_id,client,platform,caption,scheduled_at,status) values
 ('70000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000001','A','facebook','approved photo',now(),'approved'),
 ('70000000-0000-0000-0000-000000000002','10000000-0000-0000-0000-000000000001','A','facebook','unapproved',now(),'draft'),
 ('70000000-0000-0000-0000-000000000003','10000000-0000-0000-0000-000000000001','A','facebook','scheduled text',now()+interval '1 day','approved'),
 ('70000000-0000-0000-0000-000000000004','10000000-0000-0000-0000-000000000001','A','facebook','stale claim',now(),'approved');
reset role;
set role authenticated;
select set_config('request.jwt.claim.sub','20000000-0000-0000-0000-000000000001',false);
insert into public.post_media(workspace_id,post_id,asset_id,position) values('10000000-0000-0000-0000-000000000001','70000000-0000-0000-0000-000000000001','30000000-0000-0000-0000-000000000001',0);
reset role;
set role service_role;
do $$ begin
 begin
 perform public.queue_meta_post('10000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-000000000001','70000000-0000-0000-0000-000000000002',array['60000000-0000-0000-0000-000000000001'::uuid],true);
 raise exception 'unexpected draft queue';
 exception when raise_exception then if sqlerrm<>'Post must be approved' then raise;end if;end;
 begin
 perform public.queue_meta_post('10000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-000000000001','70000000-0000-0000-0000-000000000001',array['60000000-0000-0000-0000-000000000003'::uuid],true);
 raise exception 'unexpected other workspace queue';
 exception when raise_exception then if sqlerrm<>'Invalid destinations' then raise;end if;end;
end $$;
select public.test_assert(public.queue_meta_post('10000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-000000000001','70000000-0000-0000-0000-000000000001',array['60000000-0000-0000-0000-000000000001'::uuid,'60000000-0000-0000-0000-000000000002'::uuid],true)=2,'two selected destinations queued atomically');
reset role;
set role authenticated;
select set_config('request.jwt.claim.sub','20000000-0000-0000-0000-000000000001',false);
do $$ begin
 begin
 update public.content_posts set caption='changed' where id='70000000-0000-0000-0000-000000000001';
 raise exception 'unexpected edited dispatched post';
 exception when raise_exception then if sqlerrm<>'Dispatched posts cannot be edited' then raise;end if;end;
 begin
 delete from public.post_media where post_id='70000000-0000-0000-0000-000000000001';
 raise exception 'unexpected deleted attachment';
 exception when raise_exception then if sqlerrm<>'Dispatched media cannot be changed' then raise;end if;end;
end $$;
reset role;
set role service_role;
create temp table pub_claim_one as select * from public.claim_meta_publish('10000000-0000-0000-0000-000000000001','70000000-0000-0000-0000-000000000001');
create temp table pub_claim_two as select * from public.claim_meta_publish('10000000-0000-0000-0000-000000000001','70000000-0000-0000-0000-000000000001');
select public.test_assert((select count(*)=0 from public.claim_meta_publish('10000000-0000-0000-0000-000000000001','70000000-0000-0000-0000-000000000001')),'claimed jobs not claimed twice');
select public.test_assert((select count(*)=1 from pub_claim_one c cross join lateral public.inspect_meta_publish('10000000-0000-0000-0000-000000000001',c.job_id,c.token)),'claim resolves exact scope and ready media');
select public.test_assert((select public.finish_meta_publish('10000000-0000-0000-0000-000000000001',job_id,token,'succeeded','111_123') from pub_claim_one),'record provider receipt');
select public.test_assert((select status='approved' from public.content_posts where id='70000000-0000-0000-0000-000000000001'),'not published until every destination succeeds');
select public.test_assert((select public.finish_meta_publish('10000000-0000-0000-0000-000000000001',job_id,token,'succeeded','222_456') from pub_claim_two),'second receipt');
select public.test_assert((select status='published' from public.content_posts where id='70000000-0000-0000-0000-000000000001'),'all destinations confirmed');
select public.test_assert(public.queue_meta_post('10000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-000000000001','70000000-0000-0000-0000-000000000003',array['60000000-0000-0000-0000-000000000001'::uuid],false)=1,'scheduled text queued');
select public.test_assert((select count(*)=0 from public.claim_meta_publish('10000000-0000-0000-0000-000000000001','70000000-0000-0000-0000-000000000003')),'not claimed before due');
select public.test_assert(public.cancel_meta_post('10000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-000000000001','70000000-0000-0000-0000-000000000003')=1,'cancel queued only');
select public.test_assert(public.queue_meta_post('10000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-000000000001','70000000-0000-0000-0000-000000000004',array['60000000-0000-0000-0000-000000000001'::uuid],true)=1,'stale claim setup');
create temp table pub_stale as select * from public.claim_meta_publish('10000000-0000-0000-0000-000000000001','70000000-0000-0000-0000-000000000004');
update public.publishing_jobs set claimed_at=now()-interval '20 minutes' where id=(select job_id from pub_stale);
select public.test_assert((select count(*)=0 from public.claim_meta_publish('10000000-0000-0000-0000-000000000001','70000000-0000-0000-0000-000000000004')),'stale public attempt never requeued');
select public.test_assert((select status='unknown' from public.publishing_jobs where id=(select job_id from pub_stale)),'stale job unknown for manual reconciliation');
reset role;
select public.test_assert(not has_function_privilege('authenticated','public.claim_meta_publish(uuid,uuid)','EXECUTE'),'worker service only');
select 'META_PUBLISH_SQL_PASS' as result;
