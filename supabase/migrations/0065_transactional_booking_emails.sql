-- Service-only booking email outbox; no marketing templates, consent mutation or tracking.
create table public.booking_email_settings(
 workspace_id uuid primary key references public.workspaces(id) on delete cascade,
 mode text not null default 'off' check(mode in ('off','test','live')),
 updated_by uuid not null,updated_at timestamptz not null default now()
);
create table public.booking_email_jobs(
 id uuid primary key default gen_random_uuid(),workspace_id uuid not null references public.workspaces(id) on delete cascade,
 booking_id uuid not null references public.bookings(id) on delete cascade,contact_id uuid not null references public.contacts(id) on delete cascade,
 event_id uuid not null references public.calcom_booking_events(id) on delete cascade,
 mode text not null check(mode in ('test','live')),kind text not null check(kind in ('confirmation','reschedule','cancellation','reminder_24h','reminder_1h')),
 audience text not null check(audience in ('attendee','owner')),destination text not null check(length(destination) between 3 and 320),
 start_time timestamptz not null,title text,due_at timestamptz not null,expires_at timestamptz not null,
 status text not null default 'pending' check(status in ('pending','sending','accepted','delivered','bounced','complained','cancelled','expired','unknown')),
 claim_token uuid,claimed_at timestamptz,provider_id text unique,created_at timestamptz not null default now(),
 unique(event_id,kind,audience),check(expires_at>due_at)
);
create index booking_email_due on public.booking_email_jobs(workspace_id,status,due_at);
alter table public.booking_email_settings enable row level security;
alter table public.booking_email_jobs enable row level security;
revoke all on public.booking_email_settings,public.booking_email_jobs from public,anon,authenticated;
grant select,insert,update on public.booking_email_settings to service_role;
grant select on public.booking_email_jobs to service_role;

-- Suppressed contacts, known bad destinations and test/live separation still apply.
-- The ordinary email_opt_out flag is deliberately not used: a booking is not marketing consent.
create function public.booking_email_eligible(j public.booking_email_jobs)
returns boolean language sql stable security definer set search_path=public,pg_temp as $$
 select exists(
  select 1 from public.bookings b join public.contacts c on c.id=b.contact_id and c.workspace_id=b.workspace_id
  join public.booking_email_settings s on s.workspace_id=b.workspace_id
  join public.workspaces w on w.id=b.workspace_id
  where b.id=j.booking_id and b.contact_id=j.contact_id and b.workspace_id=j.workspace_id
   and s.mode=j.mode and public.marketing_contact_policy(c,j.mode='test')
   and b.start_time=j.start_time and ((j.kind='cancellation' and b.status='cancelled') or (j.kind<>'cancellation' and b.status='booked' and b.start_time>now()))
   and ((j.audience='attendee' and lower(btrim(c.email))=j.destination) or (j.audience='owner' and lower(btrim(w.notify_email))=j.destination))
   and not exists(select 1 from public.booking_email_jobs prev where prev.workspace_id=j.workspace_id and prev.destination=j.destination and prev.status in ('bounced','complained'))
   and (j.audience='owner' or not exists(select 1 from public.message_events e where e.workspace_id=j.workspace_id and e.contact_id=j.contact_id and e.type in ('bounced','complained')))
 );
$$;

-- A signed, deduplicated event transaction creates the fixed appointment messages.
-- Old pending jobs are invalidated before replacements are inserted.
create function public.queue_booking_email_event() returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
declare b public.bookings%rowtype;c public.contacts%rowtype;current_mode text;owner_email text;now_at timestamptz:=clock_timestamp();k text;aud text;dest text;due timestamptz;until_at timestamptz;
begin
 update public.booking_email_jobs j set status='cancelled' where j.workspace_id=new.workspace_id and j.contact_id=new.contact_id and j.status='pending'
 and (j.booking_id=new.booking_id or exists(select 1 from public.bookings prior_booking where prior_booking.id=j.booking_id and prior_booking.workspace_id=j.workspace_id and prior_booking.status='cancelled'));
 select * into b from public.bookings where id=new.booking_id and workspace_id=new.workspace_id and contact_id=new.contact_id;
 select * into c from public.contacts where id=new.contact_id and workspace_id=new.workspace_id;
 select mode into current_mode from public.booking_email_settings where workspace_id=new.workspace_id for share;
 if current_mode is null or current_mode='off' or not public.marketing_contact_policy(c,current_mode='test') then return new;end if;
 select lower(btrim(notify_email)) into owner_email from public.workspaces where id=new.workspace_id;
 foreach k in array case new.event_kind when 'BOOKING_CANCELLED' then array['cancellation'] when 'BOOKING_RESCHEDULED' then array['reschedule','reminder_24h','reminder_1h'] else array['confirmation','reminder_24h','reminder_1h'] end loop
  foreach aud in array case when k in ('reminder_24h','reminder_1h') then array['attendee','owner'] else array['attendee'] end loop
   dest:=case when aud='owner' then owner_email else lower(btrim(c.email)) end;
   if dest is null or dest !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' then continue;end if;
   due:=case k when 'reminder_24h' then b.start_time-interval '24 hours' when 'reminder_1h' then b.start_time-interval '1 hour' else now_at end;
   until_at:=case k when 'reminder_24h' then due+interval '2 hours' when 'reminder_1h' then due+interval '30 minutes' when 'cancellation' then now_at+interval '24 hours' else least(b.start_time,now_at+interval '24 hours') end;
   if until_at<=now_at or due>=until_at or (k like 'reminder_%' and due<now_at) then continue;end if;
   insert into public.booking_email_jobs(workspace_id,booking_id,contact_id,event_id,mode,kind,audience,destination,start_time,title,due_at,expires_at)
    values(new.workspace_id,b.id,c.id,new.id,current_mode,k,aud,dest,b.start_time,b.title,due,until_at) on conflict(event_id,kind,audience) do nothing;
  end loop;
 end loop;
 return new;
end $$;
create trigger queue_booking_email_after_receipt after insert on public.calcom_booking_events for each row execute function public.queue_booking_email_event();

-- Claim one due job with a fence; unknown provider outcomes are never automatically resent.
create function public.claim_booking_email(p_workspace uuid,p_mode text)
returns setof public.booking_email_jobs language plpgsql security definer set search_path=public,pg_temp as $$
declare j public.booking_email_jobs%rowtype;
begin
 if p_mode not in ('test','live') then return;end if;
 update public.booking_email_jobs set status='unknown',claim_token=null where workspace_id=p_workspace and status='sending' and claimed_at<clock_timestamp()-interval '10 minutes';
 update public.booking_email_jobs set status='expired' where workspace_id=p_workspace and status='pending' and expires_at<=clock_timestamp();
 for j in select * from public.booking_email_jobs where workspace_id=p_workspace and mode=p_mode and status='pending' and due_at<=clock_timestamp() and expires_at>clock_timestamp() order by due_at,id limit 20 for update skip locked loop
  if not public.booking_email_eligible(j) then update public.booking_email_jobs set status='cancelled' where id=j.id;continue;end if;
  return query update public.booking_email_jobs set status='sending',claim_token=gen_random_uuid(),claimed_at=clock_timestamp() where id=j.id returning *;
  return;
 end loop;
end $$;
create function public.preflight_booking_email(p_workspace uuid,p_id uuid,p_token uuid)
returns boolean language sql stable security definer set search_path=public,pg_temp as $$
 select coalesce((select j.expires_at>now() and public.booking_email_eligible(j) from public.booking_email_jobs j where j.id=p_id and j.workspace_id=p_workspace and j.claim_token=p_token and j.status='sending'),false);
$$;
create function public.finish_booking_email(p_workspace uuid,p_id uuid,p_token uuid,p_status text,p_provider text)
returns boolean language plpgsql security definer set search_path=public,pg_temp as $$
begin
 if p_status is null or p_status not in ('accepted','unknown','cancelled') or (p_status='accepted' and nullif(p_provider,'') is null) or (p_status<>'accepted' and p_provider is not null) then return false;end if;
 update public.booking_email_jobs set status=p_status,provider_id=p_provider,claim_token=null where workspace_id=p_workspace and id=p_id and claim_token=p_token and status='sending';
 return found;
end $$;
create function public.record_booking_email_status(p_provider text,p_status text)
returns boolean language plpgsql security definer set search_path=public,pg_temp as $$
declare j public.booking_email_jobs%rowtype;
begin
 if p_status is null or p_status not in ('delivered','bounced','complained') or nullif(p_provider,'') is null then return false;end if;
 update public.booking_email_jobs set status=p_status where provider_id=p_provider and (status='accepted' or (status='delivered' and p_status in ('bounced','complained')) or (status='bounced' and p_status='complained')) returning * into j;
 if not found then return false;end if;
 if j.audience='attendee' and p_status in ('bounced','complained') then
  update public.contacts set email_opt_out=true,marketing_suppressed=marketing_suppressed or p_status='complained'
   where id=j.contact_id and workspace_id=j.workspace_id and lower(btrim(email))=j.destination;
 end if;
 return true;
end $$;
revoke all on function public.booking_email_eligible(public.booking_email_jobs),public.queue_booking_email_event(),public.claim_booking_email(uuid,text),public.preflight_booking_email(uuid,uuid,uuid),public.finish_booking_email(uuid,uuid,uuid,text,text),public.record_booking_email_status(text,text) from public,anon,authenticated;
grant execute on function public.claim_booking_email(uuid,text),public.preflight_booking_email(uuid,uuid,uuid),public.finish_booking_email(uuid,uuid,uuid,text,text),public.record_booking_email_status(text,text) to service_role;

create function public.set_booking_email_mode(p_workspace uuid,p_mode text,p_actor uuid)
returns boolean language plpgsql security definer set search_path=public,pg_temp as $$
declare previous text;
begin
 if p_actor is null or p_mode is null or p_mode not in ('off','test','live') then return false;end if;
 select mode into previous from public.booking_email_settings where workspace_id=p_workspace for update;
 insert into public.booking_email_settings(workspace_id,mode,updated_by) values(p_workspace,p_mode,p_actor)
 on conflict(workspace_id) do update set mode=excluded.mode,updated_by=excluded.updated_by,updated_at=now();
 if previous is distinct from p_mode then update public.booking_email_jobs set status='cancelled' where workspace_id=p_workspace and status='pending';end if;
 return true;
end $$;
revoke all on function public.set_booking_email_mode(uuid,text,uuid) from public,anon,authenticated;
grant execute on function public.set_booking_email_mode(uuid,text,uuid) to service_role;
