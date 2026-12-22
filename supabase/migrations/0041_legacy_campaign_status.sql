-- Legacy scheduler reports blocked or partial/unknown sends honestly.
alter table public.scheduled_sends drop constraint if exists scheduled_sends_status_check;
alter table public.scheduled_sends add constraint scheduled_sends_status_check check(status in ('scheduled','sending','sent','cancelled','blocked','failed'));
alter table public.scheduled_sends add column if not exists last_error text;
