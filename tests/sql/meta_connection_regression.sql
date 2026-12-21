-- Disposable fixture only. No provider calls or real credentials.
grant select on public.workspace_members to service_role;
set role service_role;
insert into public.meta_connect_sessions(id,workspace_id,user_id,state_hash,status,provider_user_id) values
 ('40000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-000000000001','hash-a','ready','987'),
 ('40000000-0000-0000-0000-000000000002','10000000-0000-0000-0000-000000000002','20000000-0000-0000-0000-000000000002','hash-b','ready','654');
insert into public.meta_connect_candidates(id,workspace_id,session_id,platform,external_id,provider_page_id,display_name,encrypted_token) values
 ('50000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000001','40000000-0000-0000-0000-000000000001','facebook','123','123','page-a','synthetic-encrypted-a'),
 ('50000000-0000-0000-0000-000000000002','10000000-0000-0000-0000-000000000002','40000000-0000-0000-0000-000000000002','facebook','123','123','page-b','synthetic-encrypted-b');
select public.test_assert(public.meta_connect_complete('10000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-000000000001','40000000-0000-0000-0000-000000000001',array['50000000-0000-0000-0000-000000000001'::uuid])=1,'atomic connect');
select public.test_assert((select count(*)=1 from public.social_account_credentials),'credential created');
select public.test_assert((select count(*)=0 from public.meta_connect_candidates where session_id='40000000-0000-0000-0000-000000000001'),'selected candidates purged');
do $$ begin
 begin
 perform public.meta_connect_complete('10000000-0000-0000-0000-000000000002','20000000-0000-0000-0000-000000000002','40000000-0000-0000-0000-000000000002',array['50000000-0000-0000-0000-000000000002'::uuid]);
 raise exception 'unexpected success';
 exception when raise_exception then if sqlerrm <> 'Destination already belongs to another workspace' then raise; end if; end;
 begin
 perform public.meta_connect_complete('10000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-000000000001','40000000-0000-0000-0000-000000000001',array['50000000-0000-0000-0000-000000000001'::uuid]);
 raise exception 'unexpected replay';
 exception when raise_exception then if sqlerrm <> 'Connection expired' then raise; end if; end;
end $$;
select public.test_assert((select count(*)=1 from public.social_accounts),'no cross workspace partial connection');
select public.test_assert((select public.meta_disconnect_account(workspace_id,'20000000-0000-0000-0000-000000000001',id) from public.social_accounts),'disconnect');
select public.test_assert((select encrypted_token is null from public.social_account_credentials),'token erased');
select public.test_assert(public.meta_delete_provider_user('987',now()-interval '1 day','old-callback') is not null,'old callback acknowledged');
select public.test_assert((select count(*)=1 from public.social_account_credentials),'old callback cannot erase newer connection');
create temp table receipts as select public.meta_delete_provider_user('987',now(),'new-callback') as code;
select public.test_assert((select public.meta_delete_provider_user('987',now(),'new-callback')=code from receipts),'idempotent replay returns receipt');
select public.test_assert((select count(*)=0 from public.social_account_credentials),'provider-linked credential record deleted');
select public.test_assert((select external_id like 'deleted:%' and display_name='Removed Meta account' from public.social_accounts),'provider identifier anonymised');
reset role;
select public.test_assert(not has_table_privilege('authenticated','public.social_account_credentials','SELECT'),'client cannot read credentials');
select public.test_assert(not has_function_privilege('authenticated','public.meta_connect_complete(uuid,uuid,uuid,uuid[])','EXECUTE'),'connect function service only');
select public.test_assert(not has_function_privilege('authenticated','public.meta_delete_provider_user(text,timestamptz,text)','EXECUTE'),'delete function service only');
select 'META_CONNECTION_SQL_PASS' as result;
