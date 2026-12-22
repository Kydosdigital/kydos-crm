-- The signed public HTTP endpoint is the only caller. Contact UUID is bound by the HMAC.
create function public.unsubscribe_marketing_contact(p_contact uuid)
returns boolean language plpgsql security definer set search_path=public,pg_temp as $$
begin
 update public.contacts set marketing_suppressed=true,email_opt_out=true,sms_opt_out=true,whatsapp_opt_out=true where id=p_contact;
 return found;
end $$;
revoke all on function public.unsubscribe_marketing_contact(uuid) from public,anon,authenticated;
grant execute on function public.unsubscribe_marketing_contact(uuid) to service_role;

create or replace function public.record_meta_whatsapp_inbound(p_workspace uuid,p_contact uuid,p_provider_id text,p_received_at timestamptz,p_body text,p_stop boolean)
returns boolean language plpgsql security definer set search_path=public,pg_temp as $$
begin
 if p_provider_id is null or length(p_provider_id)=0 or p_received_at is null or p_received_at>now() or p_received_at<'2000-01-01' then return false; end if;
 if not exists(select 1 from contacts where id=p_contact and workspace_id=p_workspace) then return false; end if;
 insert into messages(workspace_id,contact_id,channel,direction,body,status,provider_id,provider_received_at)
 values(p_workspace,p_contact,'whatsapp','in',p_body,'received',p_provider_id,p_received_at)
 on conflict(workspace_id,provider_id) where channel='whatsapp' and direction='in' and provider_received_at is not null do nothing;
 if not found then return false;end if;
 if p_stop then update contacts set whatsapp_opt_out=true,marketing_suppressed=true where id=p_contact and workspace_id=p_workspace;end if;
 return true;
end $$;
