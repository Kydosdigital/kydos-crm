-- A tracked click is not consent. Only a deliberate confirmation can apply an action.
create table public.marketing_action_links(
 id uuid primary key default gen_random_uuid(),workspace_id uuid not null references public.workspaces(id) on delete cascade,
 slug text not null check(slug~'^[a-z0-9_][a-z0-9_-]{0,63}$'),label text not null check(length(btrim(label)) between 1 and 100),
 tag text not null check(length(btrim(tag)) between 1 and 100 and tag=btrim(tag)),
 stop_marketing boolean not null default false,required_tag text,active boolean not null default true,expires_at timestamptz,
 created_at timestamptz not null default now(),unique(workspace_id,slug)
);
create table public.marketing_action_redemptions(
 link_id uuid not null references public.marketing_action_links(id) on delete cascade,message_id uuid not null references public.messages(id) on delete cascade,
 workspace_id uuid not null references public.workspaces(id) on delete cascade,contact_id uuid not null references public.contacts(id) on delete cascade,
 confirmed_at timestamptz not null default now(),primary key(link_id,contact_id)
);
alter table public.marketing_action_links enable row level security;
alter table public.marketing_action_redemptions enable row level security;
revoke all on public.marketing_action_links,public.marketing_action_redemptions from public,anon,authenticated;
grant select,insert,update on public.marketing_action_links to service_role;
grant select,insert on public.marketing_action_redemptions to service_role;
create function public.confirm_marketing_action(p_message uuid,p_link uuid)
returns text language plpgsql security definer set search_path=public,pg_temp as $$
declare m public.messages%rowtype;l public.marketing_action_links%rowtype;c public.contacts%rowtype;
begin
 select * into m from public.messages where id=p_message and channel='email' and direction='out' and status in ('sent','delivered');
 if not found then return 'unavailable';end if;
 select * into l from public.marketing_action_links where id=p_link and workspace_id=m.workspace_id for update;
 if not found or not l.active or (l.expires_at is not null and l.expires_at<=now()) then return 'unavailable';end if;
 select * into c from public.contacts where id=m.contact_id and workspace_id=m.workspace_id for update;
 if not found then return 'unavailable';end if;
 if exists(select 1 from public.marketing_action_redemptions where link_id=l.id and contact_id=c.id) then return 'confirmed';end if;
 if not l.stop_marketing and (c.email_opt_out or (l.required_tag is not null and not(l.required_tag=any(coalesce(c.tags,'{}'))))) then return 'unavailable';end if;
 insert into public.marketing_action_redemptions(link_id,message_id,workspace_id,contact_id) values(l.id,m.id,m.workspace_id,c.id);
 if l.stop_marketing then update public.contacts set email_opt_out=true,sms_opt_out=true,whatsapp_opt_out=true where id=c.id and workspace_id=m.workspace_id;end if;
 perform public.mutate_workflow_tags(m.workspace_id,c.id,array[l.tag],array[]::text[]);
 return 'confirmed';
end $$;
revoke all on function public.confirm_marketing_action(uuid,uuid) from public,anon,authenticated;
grant execute on function public.confirm_marketing_action(uuid,uuid) to service_role;
