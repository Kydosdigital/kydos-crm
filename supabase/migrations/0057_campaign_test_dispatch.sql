-- A test send is a separate, single-recipient, explicitly claimed attempt. It never releases a campaign.
create table public.marketing_campaign_tests(
 id uuid primary key default gen_random_uuid(),workspace_id uuid not null references public.workspaces(id) on delete cascade,
 draft_id uuid not null references public.marketing_campaign_drafts(id),contact_id uuid not null,actor_id uuid not null,
 request_key uuid not null,channel text not null check(channel in ('email','whatsapp')),
 status text not null default 'claimed' check(status in ('claimed','accepted','not_confirmed')),
 created_at timestamptz not null default clock_timestamp(),finished_at timestamptz,
 unique(workspace_id,request_key)
);
alter table public.marketing_campaign_tests enable row level security;
revoke all on public.marketing_campaign_tests from public,anon,authenticated;
grant select on public.marketing_campaign_tests to service_role;
create function public.claim_marketing_campaign_test(p_workspace uuid,p_draft uuid,p_contact uuid,p_actor uuid,p_key uuid)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare d public.marketing_campaign_drafts%rowtype;c public.contacts%rowtype;attempt uuid;
begin
 if p_actor is null or p_key is null then return null;end if;
 select * into d from public.marketing_campaign_drafts where workspace_id=p_workspace and id=p_draft and status in ('draft','approved') and channel in ('email','whatsapp') for share;
 if not found then return null;end if;
 select * into c from public.contacts where workspace_id=p_workspace and id=p_contact;
 if not found or not public.marketing_dispatch_allowed(p_workspace,p_contact,d.channel,case d.channel when 'email' then c.email else c.phone end,true) then return null;end if;
 insert into public.marketing_campaign_tests(workspace_id,draft_id,contact_id,actor_id,request_key,channel)
 values(p_workspace,p_draft,p_contact,p_actor,p_key,d.channel) on conflict(workspace_id,request_key) do nothing returning id into attempt;
 if not found then return null;end if;
 return jsonb_build_object('id',attempt,'contact',to_jsonb(c),'draft',to_jsonb(d));
end $$;
create function public.finish_marketing_campaign_test(p_workspace uuid,p_attempt uuid,p_actor uuid,p_accepted boolean)
returns boolean language plpgsql security definer set search_path=public,pg_temp as $$
begin
 if p_accepted is null then return false;end if;
 update public.marketing_campaign_tests set status=case when p_accepted then 'accepted' else 'not_confirmed' end,finished_at=clock_timestamp()
 where workspace_id=p_workspace and id=p_attempt and actor_id=p_actor and status='claimed';
 return found;
end $$;
revoke all on function public.claim_marketing_campaign_test(uuid,uuid,uuid,uuid,uuid),public.finish_marketing_campaign_test(uuid,uuid,uuid,boolean) from public,anon,authenticated;
grant execute on function public.claim_marketing_campaign_test(uuid,uuid,uuid,uuid,uuid),public.finish_marketing_campaign_test(uuid,uuid,uuid,boolean) to service_role;
