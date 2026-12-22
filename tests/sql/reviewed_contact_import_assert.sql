do $test$
declare w uuid:='10000000-0000-0000-0000-000000000001';
 c uuid:=gen_random_uuid();other_contact uuid:=gen_random_uuid();rows jsonb;result jsonb;before_count integer;
 p jsonb:=jsonb_build_object('email','review-fixture@example.invalid','phone',null,'tags',jsonb_build_array('review-fixture'),'custom',jsonb_build_object('greeting_name','New'),'source','import','marketing_consent',jsonb_build_object('email',jsonb_build_object('status','confirmed','source','fixture','date','2026-01-01'),'whatsapp',jsonb_build_object('status','declined')),'email_opt_out',false,'whatsapp_opt_out',true);
begin
 insert into contacts(id,workspace_id,email,email_opt_out,whatsapp_opt_out,custom,tags) values(c,w,'Review-Fixture@example.invalid',true,false,'{"greeting_name":"Existing"}',array['old']);
 insert into contacts(id,workspace_id,phone,email_opt_out) values(other_contact,w,'+447700900987',true);
 rows:=jsonb_build_array(jsonb_build_object('row',2,'contact',p),jsonb_build_object('row',3,'contact',p||'{"email":"new-review-fixture@example.invalid","email_opt_out":true,"marketing_consent":{"email":{"status":"unconfirmed"},"whatsapp":{"status":"unconfirmed"}}}'));
 select count(*) into before_count from contacts where workspace_id=w;
 result:=inspect_contact_import(w,rows);
 if result->>'created'<>'1' or result->>'merged'<>'1' or jsonb_array_length(result->'issues')<>0 then raise exception 'unexpected preview %',result;end if;
 if (select count(*) from contacts where workspace_id=w)<>before_count then raise exception 'preview wrote data';end if;
 result:=commit_reviewed_contact_import(w,rows);
 if result->>'created'<>'1' or result->>'merged'<>'1' then raise exception 'unexpected commit %',result;end if;
 if not exists(select 1 from contacts where id=c and email_opt_out and whatsapp_opt_out and custom->>'greeting_name'='Existing' and tags @> array['old','review-fixture']) then raise exception 'existing protection lost';end if;
 if not exists(select 1 from contacts where workspace_id=w and email='new-review-fixture@example.invalid' and email_opt_out and whatsapp_opt_out and sms_opt_out) then raise exception 'new unconfirmed contact not suppressed';end if;
 result:=inspect_contact_import(w,jsonb_build_array(jsonb_build_object('row',2,'contact',p||'{"phone":"+447700900987"}')));
 if jsonb_array_length(result->'issues')<>1 then raise exception 'split identity accepted';end if;
 rows:=jsonb_build_array(jsonb_build_object('row',2,'contact',p||'{"email":"rollback-review-fixture@example.invalid"}'),jsonb_build_object('row',3,'contact',p),jsonb_build_object('row',4,'contact',p));
 begin
  perform commit_reviewed_contact_import(w,rows);
  raise exception 'duplicate accepted';
 exception when raise_exception then
  if sqlerrm='duplicate accepted' then raise;end if;
 end;
 if exists(select 1 from contacts where workspace_id=w and email='rollback-review-fixture@example.invalid') then raise exception 'partial write';end if;
 if has_function_privilege('authenticated','public.commit_reviewed_contact_import(uuid,jsonb)','EXECUTE') or has_function_privilege('anon','public.inspect_contact_import(uuid,jsonb)','EXECUTE') then raise exception 'unexpected RPC grants';end if;
end $test$;
select 'REVIEWED_CONTACT_IMPORT_PASS';
