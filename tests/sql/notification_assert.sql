do $$ begin
 if has_table_privilege('authenticated','public.workspace_notifications','select') or has_table_privilege('anon','public.workspace_notifications','select') then raise exception 'alert table exposed'; end if;
 if not has_table_privilege('service_role','public.workspace_notifications','insert') then raise exception 'service role cannot persist alerts';end if;
end $$;
select 'WORKSPACE_NOTIFICATION_ISOLATION_PASS';
