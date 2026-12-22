-- A reviewed import is one bounded transaction, with exact normalised identity checks.
create index contacts_import_email_lookup on public.contacts(workspace_id,lower(btrim(email))) where email is not null;
create index contacts_import_phone_lookup on public.contacts(workspace_id,phone) where phone is not null;
create function public.inspect_contact_import(p_workspace uuid,p_rows jsonb)
returns jsonb language plpgsql stable security definer set search_path=public,pg_temp as $$
declare item jsonb;p jsonb;ids uuid[];seen uuid[]:=array[]::uuid[];emails text[]:=array[]::text[];phones text[]:=array[]::text[];
 email_key text;phone_key text;row_no integer;new_count integer:=0;merge_count integer:=0;skip_count integer:=0;issues jsonb:='[]';
begin
 if jsonb_typeof(p_rows) is distinct from 'array' or jsonb_array_length(p_rows) not between 1 and 5000 then raise exception 'Invalid import size';end if;
 for item in select value from jsonb_array_elements(p_rows) loop
  p:=item->'contact';row_no:=(item->>'row')::integer;email_key:=nullif(lower(btrim(p->>'email')),'');phone_key:=nullif(p->>'phone','');
  if email_key is null and phone_key is null then skip_count:=skip_count+1;continue;end if;
  if (email_key is not null and email_key=any(emails)) or (phone_key is not null and phone_key=any(phones)) then issues:=issues||jsonb_build_array(jsonb_build_object('row',row_no,'reason','Repeated email or phone in this file'));continue;end if;
  if email_key is not null then emails:=array_append(emails,email_key);end if;
  if phone_key is not null then phones:=array_append(phones,phone_key);end if;
  select array_agg(id) into ids from public.contacts where workspace_id=p_workspace and ((email_key is not null and lower(btrim(email))=email_key) or (phone_key is not null and phone=phone_key));
  if cardinality(ids)>1 or (cardinality(ids)=1 and ids[1]=any(seen)) then issues:=issues||jsonb_build_array(jsonb_build_object('row',row_no,'reason','Conflicting or repeated existing contact identity'));continue;end if;
  if cardinality(ids)=1 then merge_count:=merge_count+1;seen:=array_append(seen,ids[1]);else new_count:=new_count+1;end if;
 end loop;
 return jsonb_build_object('created',new_count,'merged',merge_count,'skipped',skip_count,'issues',issues);
end $$;

create function public.commit_reviewed_contact_import(p_workspace uuid,p_rows jsonb)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare inspection jsonb;item jsonb;p jsonb;current_contact public.contacts%rowtype;email_key text;phone_key text;
 custom_data jsonb;consent jsonb;k text;v jsonb;new_tags text[];created_count integer:=0;merged_count integer:=0;skipped_count integer:=0;
begin
 if not exists(select 1 from public.workspaces where id=p_workspace) then raise exception 'Workspace unavailable';end if;
 perform pg_advisory_xact_lock(hashtextextended(p_workspace::text||':reviewed-import',0));
 -- Other contact-writing routes do not take the import advisory lock. Fail quickly
 -- if they currently hold write locks; prevent identity races during this bounded commit.
 lock table public.contacts in share row exclusive mode nowait;
 inspection:=public.inspect_contact_import(p_workspace,p_rows);
 if jsonb_array_length(inspection->'issues')>0 then raise exception 'Import identities changed or conflict';end if;
 for item in select value from jsonb_array_elements(p_rows) loop
  p:=item->'contact';email_key:=nullif(lower(btrim(p->>'email')),'');phone_key:=nullif(p->>'phone','');
  if email_key is null and phone_key is null then skipped_count:=skipped_count+1;continue;end if;
  begin
   select * into strict current_contact from public.contacts where workspace_id=p_workspace and ((email_key is not null and lower(btrim(email))=email_key) or (phone_key is not null and phone=phone_key)) for update;
  exception when no_data_found then current_contact:=null;end;
  if current_contact.id is not null then
   merged_count:=merged_count+1;
   custom_data:=coalesce(current_contact.custom,'{}');
   for k,v in select key,value from jsonb_each(coalesce(p->'custom','{}')) loop
    if not(custom_data?k) or custom_data->k='null'::jsonb or custom_data->>k='' then custom_data:=jsonb_set(custom_data,array[k],v);end if;
   end loop;
   consent:=coalesce(current_contact.marketing_consent,'{}');
   foreach k in array array['email','whatsapp'] loop
    if p->'marketing_consent'->k->>'status'='declined' or (not consent?k and p->'marketing_consent'->k->>'status'='confirmed') then consent:=jsonb_set(consent,array[k],p->'marketing_consent'->k);end if;
   end loop;
   select coalesce(array_agg(distinct t order by t),'{}') into new_tags from unnest(coalesce(current_contact.tags,array[]::text[])||array(select jsonb_array_elements_text(p->'tags'))) t;
   update public.contacts set tags=new_tags,custom=custom_data,company=coalesce(current_contact.company,p->>'company'),marketing_consent=consent,
    email_opt_out=coalesce(current_contact.email_opt_out,true) or coalesce(p->'marketing_consent'->'email'->>'status'='declined',false),
    whatsapp_opt_out=case when p->'marketing_consent'->'whatsapp'->>'status'='declined' then true else current_contact.whatsapp_opt_out end
    where id=current_contact.id and workspace_id=p_workspace;
  else
   created_count:=created_count+1;
   insert into public.contacts(workspace_id,first_name,last_name,email,phone,company,tags,custom,source,created_at,marketing_consent,email_opt_out,sms_opt_out,whatsapp_opt_out,consent_note)
   values(p_workspace,p->>'first_name',p->>'last_name',email_key,phone_key,p->>'company',array(select jsonb_array_elements_text(p->'tags')),coalesce(p->'custom','{}'),p->>'source',coalesce((p->>'created_at')::timestamptz,now()),coalesce(p->'marketing_consent','{}'),
    coalesce((p->>'email_opt_out')::boolean,true),true,coalesce((p->>'whatsapp_opt_out')::boolean,true),p->>'consent_note');
  end if;
 end loop;
 if created_count<>(inspection->>'created')::integer or merged_count<>(inspection->>'merged')::integer or skipped_count<>(inspection->>'skipped')::integer then raise exception 'Contact identities changed during import';end if;
 return jsonb_build_object('created',created_count,'merged',merged_count,'skipped',skipped_count,'issues','[]'::jsonb);
end $$;
revoke all on function public.inspect_contact_import(uuid,jsonb),public.commit_reviewed_contact_import(uuid,jsonb) from public,anon,authenticated;
grant execute on function public.inspect_contact_import(uuid,jsonb),public.commit_reviewed_contact_import(uuid,jsonb) to service_role;
