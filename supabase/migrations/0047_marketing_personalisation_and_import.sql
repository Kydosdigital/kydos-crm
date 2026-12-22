-- Generic saved-template workflow steps and explicit import consent evidence.
alter table public.automation_steps drop constraint if exists automation_steps_type_check;
alter table public.automation_steps add constraint automation_steps_type_check check(type in
 ('send_email','send_email_template','send_sms','add_tag','remove_tag','move_stage','create_task','wait','stop_if_replied','notify','create_opportunity','wait_weekday','enrol','send_whatsapp','skip_if','skip_unless','end','wait_until','wait_before','wait_after','webhook','assign_owner','set_field','split'));
alter table public.contacts add column whatsapp_opt_out boolean, add column marketing_consent jsonb not null default '{}' check(jsonb_typeof(marketing_consent)='object');
alter table public.messages add column automation_run_id uuid, add column automation_step_position integer,
 add constraint message_automation_attribution_pair check ((automation_run_id is null and automation_step_position is null) or (automation_run_id is not null and automation_step_position>=0 and automation_step_position is not null));
create index messages_automation_attribution_idx on public.messages(workspace_id,automation_run_id,automation_step_position) where automation_run_id is not null;
