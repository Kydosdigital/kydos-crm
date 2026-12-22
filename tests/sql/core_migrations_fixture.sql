-- Deliberately minimal, disposable PostgreSQL fixture for migrations 0028..0039.
-- Mirrors the columns used by the migrations, not the entire production schema.
create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;
create table public.workspaces(id uuid primary key);
create table public.contacts(id uuid primary key default gen_random_uuid(), workspace_id uuid not null references workspaces(id), email text, email_opt_out boolean not null default false, sms_opt_out boolean not null default false, tags text[] not null default '{}', created_at timestamptz not null default now());
create table public.automations(id uuid primary key, workspace_id uuid not null references workspaces(id), active boolean not null default true);
create table public.automation_runs(id uuid primary key, workspace_id uuid not null references workspaces(id), automation_id uuid not null references automations(id), contact_id uuid not null references contacts(id), status text not null default 'active' check(status in ('active','done','stopped','failed')), next_run_at timestamptz not null default now(), step_position int not null default 0, started_at timestamptz not null default now(), last_error text);
create table public.retainers(id uuid primary key, status text not null default 'active', last_paid_at timestamptz, paid_count int not null default 0);
alter table public.automation_runs enable row level security;
grant select, insert, update, delete on public.automation_runs to authenticated, anon, service_role;
-- Supabase-style default grants to verify explicit revocation of browser roles.
alter default privileges in schema public grant select,insert,update,delete on tables to anon, authenticated, service_role;
alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
insert into workspaces values ('10000000-0000-0000-0000-000000000001'),('10000000-0000-0000-0000-000000000002');
insert into contacts(id,workspace_id) values ('20000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000001'),('20000000-0000-0000-0000-000000000002','10000000-0000-0000-0000-000000000002');
insert into automations values ('30000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000001',true),('30000000-0000-0000-0000-000000000002','10000000-0000-0000-0000-000000000001',false);
insert into automation_runs(id,workspace_id,automation_id,contact_id,next_run_at) values
 ('40000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000001','30000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-000000000001',now()-interval '1 minute'),
 ('40000000-0000-0000-0000-000000000002','10000000-0000-0000-0000-000000000001','30000000-0000-0000-0000-000000000002','20000000-0000-0000-0000-000000000001',now()-interval '1 minute'),
 ('40000000-0000-0000-0000-000000000003','10000000-0000-0000-0000-000000000002','30000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-000000000002',now()-interval '1 minute');

create table public.scheduled_sends(id uuid primary key default gen_random_uuid(),workspace_id uuid,tag text,list_id uuid,subject text,body text,channel text,wa_template text,wa_lang text,send_at timestamptz,repeat text,status text not null default 'scheduled' check(status in ('scheduled','sending','sent','cancelled')));

alter table public.automation_runs alter column id set default gen_random_uuid();
alter table public.automation_runs add column context jsonb not null default '{}';
create table public.bookings(id uuid primary key,workspace_id uuid not null references workspaces(id),contact_id uuid not null references contacts(id));
insert into public.automations values('30000000-0000-0000-0000-000000000003','10000000-0000-0000-0000-000000000001',true),('30000000-0000-0000-0000-000000000004','10000000-0000-0000-0000-000000000001',true);
insert into public.bookings values('80000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-000000000001'),('80000000-0000-0000-0000-000000000002','10000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-000000000001'),('80000000-0000-0000-0000-000000000003','10000000-0000-0000-0000-000000000002','20000000-0000-0000-0000-000000000002');

alter table public.contacts add column first_name text,add column last_name text,add column company text,add column source text,add column phone text,add column custom jsonb not null default '{}';
create table public.smart_lists(id uuid primary key,workspace_id uuid not null references public.workspaces(id),name text not null,filter jsonb not null default '{}');

alter table public.automations add column trigger_type text not null default 'contact_created',add column trigger_config jsonb not null default '{}',add column last_date_check date;

alter table public.workspaces add column agent_mode text not null default 'off';
create table public.agent_drafts(id uuid primary key default gen_random_uuid(),workspace_id uuid not null references workspaces(id),contact_id uuid not null references contacts(id),channel text not null,subject text,body text not null,status text not null default 'pending' check(status in ('pending','approved','rejected','sent','failed')),source text not null default 'manual',state text,error text,decided_at timestamptz);

create table public.automation_steps(id uuid primary key default gen_random_uuid(),workspace_id uuid not null references workspaces(id),automation_id uuid not null references automations(id),position int not null,type text not null,config jsonb not null default '{}');
create table public.messages(id uuid primary key default gen_random_uuid(),workspace_id uuid not null references workspaces(id),contact_id uuid not null references contacts(id),channel text,direction text,subject text,body text,status text,provider_id text);

-- Engagement columns from 0001 and the table from 0007, used by the durable receipt regression.
alter table public.messages add column created_at timestamptz not null default now();
create table public.message_events(id uuid primary key default gen_random_uuid(),workspace_id uuid not null references workspaces(id),message_id uuid references messages(id) on delete cascade,contact_id uuid not null references contacts(id),type text not null check(type in ('delivered','opened','clicked','read','bounced','complained')),url text,machine boolean not null default false,created_at timestamptz not null default now());

alter table public.automations add column name text not null default 'Synthetic workflow';

-- Booking lifecycle columns from 0008.
alter table public.workspaces add column notify_email text;
alter table public.bookings alter column id set default gen_random_uuid(),add column uid text,add column title text,add column start_time timestamptz not null default now(),add column end_time timestamptz,add column status text not null default 'booked',add constraint bookings_workspace_uid unique(workspace_id,uid);
alter table public.contacts add column consent_note text;
