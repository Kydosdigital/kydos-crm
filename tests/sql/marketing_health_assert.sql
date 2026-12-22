do $$
declare w uuid:='10000000-0000-0000-0000-000000000001';other uuid:='10000000-0000-0000-0000-000000000002';c uuid:=gen_random_uuid();m uuid:=gen_random_uuid();h jsonb;
begin
 insert into contacts(id,workspace_id) values(c,w);
 insert into messages(id,workspace_id,contact_id,channel,direction,status,created_at) values(m,w,c,'email','out','sent',now()-interval '1 hour');
 perform record_email_engagement(m,'opened',null,false);
 h:=marketing_health_summary(w);
 if (h->>'engagement_pending')::integer<1 then raise exception 'Pending receipt not counted';end if;
 if (marketing_health_summary(other)->>'engagement_pending')::integer<>0 then raise exception 'Foreign workspace event count';end if;
 if not record_marketing_worker_result('automations',now(),'ok') then raise exception 'Heartbeat failed';end if;
 if record_marketing_worker_result('automations',now()-interval '2 minutes','failed') then raise exception 'Old result overwrote new result';end if;
 if (select result from marketing_worker_health where worker='automations')<>'ok' then raise exception 'Heartbeat result wrong';end if;
 if not record_marketing_worker_result('email_campaign',now(),'paused') or record_marketing_worker_result('unexpected',now(),'ok') then raise exception 'Worker validation failed';end if;
 if has_function_privilege('authenticated','marketing_health_summary(uuid)','execute') or has_table_privilege('authenticated','marketing_worker_health','select') then raise exception 'Worker health exposed';end if;
end $$;
select 'MARKETING_OPERATIONAL_HEALTH_PASS';
