-- Accounting: billing settings, products, line items, payments ledger and recurring invoices.
-- Additive only: existing invoices keep working and the previous app version runs unchanged against it.

create table public.billing_settings (
  workspace_id uuid primary key references public.workspaces(id) on delete cascade,
  vat_registered boolean not null default false,
  vat_number text,
  default_vat_rate numeric(5,2) not null default 20 check (default_vat_rate between 0 and 100),
  invoice_prefix text not null default 'INV-',
  estimate_prefix text not null default 'EST-',
  due_days integer not null default 14 check (due_days between 0 and 365),
  terms text,
  payment_instructions text,
  reminders_enabled boolean not null default false,
  reminder_offsets integer[] not null default '{-3,0,7,14}',
  late_fee_enabled boolean not null default false,
  late_fee_type text not null default 'flat' check (late_fee_type in ('flat','percent')),
  late_fee_value numeric(12,2) not null default 0 check (late_fee_value >= 0),
  late_fee_grace_days integer not null default 7 check (late_fee_grace_days between 0 and 365),
  late_fee_since date,
  updated_at timestamptz not null default now()
);

create table public.products (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  name text not null,
  description text,
  unit_price numeric(12,2) not null default 0 check (unit_price >= 0),
  vat_rate numeric(5,2) not null default 20 check (vat_rate between 0 and 100),
  active boolean not null default true,
  created_at timestamptz not null default now()
);
create index products_workspace_idx on public.products(workspace_id);

create table public.recurring_invoices (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  contact_id uuid not null references public.contacts(id) on delete cascade,
  title text not null,
  items jsonb not null default '[]',
  discount_type text not null default 'none' check (discount_type in ('none','flat','percent')),
  discount_value numeric(12,2) not null default 0,
  prices_include_vat boolean not null default false,
  notes text,
  interval_unit text not null check (interval_unit in ('day','week','month','year')),
  interval_count integer not null default 1 check (interval_count between 1 and 52),
  start_date date not null,
  next_date date not null,
  end_date date,
  max_count integer check (max_count > 0),
  generated_count integer not null default 0,
  send_automatically boolean not null default true,
  due_days integer not null default 14 check (due_days between 0 and 365),
  auto_charge boolean not null default false,
  stripe_customer_id text,
  stripe_payment_method_id text,
  status text not null default 'active' check (status in ('active','paused','completed','cancelled')),
  created_at timestamptz not null default now()
);
create index recurring_invoices_due_idx on public.recurring_invoices(next_date) where status = 'active';
create index recurring_invoices_workspace_idx on public.recurring_invoices(workspace_id);

alter table public.invoices
  add column items jsonb not null default '[]',
  add column issue_date date not null default ((now() at time zone 'Europe/London')::date),
  add column discount_type text not null default 'none' check (discount_type in ('none','flat','percent')),
  add column discount_value numeric(12,2) not null default 0,
  add column prices_include_vat boolean not null default false,
  add column subtotal numeric(12,2),
  add column discount_amount numeric(12,2) not null default 0,
  add column vat_amount numeric(12,2) not null default 0,
  add column late_fee numeric(12,2) not null default 0,
  add column amount_paid numeric(12,2) not null default 0,
  add column amount_refunded numeric(12,2) not null default 0,
  add column notes text,
  add column terms text,
  add column schedule jsonb not null default '[]',
  add column reminders_sent jsonb not null default '[]',
  add column sent_at timestamptz,
  add column viewed_at timestamptz,
  add column responded_at timestamptz,
  add column response text check (response in ('accepted','declined')),
  add column response_name text,
  add column converted_from uuid references public.invoices(id) on delete set null,
  add column recurring_id uuid references public.recurring_invoices(id) on delete set null,
  add column stripe_session_amount integer;

update public.invoices set issue_date = (created_at at time zone 'Europe/London')::date;
update public.invoices set amount_paid = amount_gbp where status = 'paid';

alter table public.invoices add constraint invoices_id_workspace_key unique (id, workspace_id);
-- One invoice per series per date, so a repeated scheduler run cannot bill twice.
create unique index invoices_recurring_once on public.invoices(recurring_id, issue_date) where recurring_id is not null;
-- An estimate converts to one invoice only.
create unique index invoices_converted_once on public.invoices(converted_from) where converted_from is not null;

create table public.payments (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  contact_id uuid references public.contacts(id) on delete set null,
  invoice_id uuid,
  retainer_id uuid references public.retainers(id) on delete set null,
  amount numeric(12,2) not null check (amount <> 0),
  method text not null check (method in ('card','bank','cash','cheque','other')),
  reference text,
  stripe_key text unique,
  stripe_payment_intent text,
  paid_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  foreign key (invoice_id, workspace_id) references public.invoices(id, workspace_id) on delete cascade
);
create index payments_workspace_idx on public.payments(workspace_id, paid_at desc);
create index payments_invoice_idx on public.payments(invoice_id);
create index payments_intent_idx on public.payments(stripe_payment_intent) where stripe_payment_intent is not null;

insert into public.payments (workspace_id, contact_id, invoice_id, amount, method, reference, paid_at)
select workspace_id, contact_id, id, amount_gbp, 'other', 'Marked paid before the payments ledger', coalesce(paid_at, created_at)
from public.invoices where status = 'paid' and amount_gbp > 0;

alter table public.billing_settings enable row level security;
alter table public.products enable row level security;
alter table public.recurring_invoices enable row level security;
alter table public.payments enable row level security;

create policy "billing_settings member read" on public.billing_settings for select using (public.is_member(workspace_id));
create policy "billing_settings admin write" on public.billing_settings for all using (public.is_admin(workspace_id)) with check (public.is_admin(workspace_id));
create policy "products member read" on public.products for select using (public.is_member(workspace_id));
create policy "products staff write" on public.products for all using (public.is_staff(workspace_id)) with check (public.is_staff(workspace_id));
create policy "recurring_invoices member read" on public.recurring_invoices for select using (public.is_member(workspace_id));
create policy "recurring_invoices staff write" on public.recurring_invoices for all using (public.is_staff(workspace_id)) with check (public.is_staff(workspace_id));
-- The ledger is append only for signed-in users: no update or delete policy.
create policy "payments member read" on public.payments for select using (public.is_member(workspace_id));
create policy "payments staff insert" on public.payments for insert with check (public.is_staff(workspace_id));

revoke all on public.billing_settings, public.products, public.recurring_invoices, public.payments from anon;

-- Adds one payment and recalculates the invoice in a single locked step.
-- A repeated Stripe key is ignored, so redelivered webhooks cannot count twice.
create function public.record_payment(
  p_invoice uuid, p_amount numeric, p_method text, p_reference text default null,
  p_stripe_key text default null, p_payment_intent text default null, p_paid_at timestamptz default now()
) returns table (applied boolean, newly_paid boolean, balance numeric, prior_status text)
language plpgsql security invoker set search_path = ''
as $$
declare
  inv public.invoices%rowtype;
  total_paid numeric;
  total_refunded numeric;
  new_status text;
  added integer;
begin
  select * into inv from public.invoices where id = p_invoice for update;
  if not found then raise exception 'Invoice not found'; end if;

  -- Money typed in by hand is checked. Money Stripe has already taken is always recorded.
  if p_stripe_key is null then
    if inv.kind <> 'invoice' or inv.status = 'void' then raise exception 'This document cannot take payments'; end if;
    if p_amount > inv.amount_gbp - inv.amount_paid then raise exception 'Amount is more than the balance due'; end if;
    if p_amount < 0 and -p_amount > inv.amount_paid then raise exception 'Refund is more than has been paid'; end if;
  end if;

  insert into public.payments (workspace_id, contact_id, invoice_id, amount, method, reference, stripe_key, stripe_payment_intent, paid_at)
  values (inv.workspace_id, inv.contact_id, inv.id, p_amount, p_method, p_reference, p_stripe_key, p_payment_intent, p_paid_at)
  on conflict (stripe_key) do nothing;
  get diagnostics added = row_count;
  if added = 0 then
    return query select false, false, inv.amount_gbp - inv.amount_paid, inv.status;
    return;
  end if;

  select coalesce(sum(p.amount), 0), coalesce(-sum(p.amount) filter (where p.amount < 0), 0)
    into total_paid, total_refunded from public.payments p where p.invoice_id = inv.id;

  new_status := case
    when inv.status = 'void' then 'void'
    when total_paid >= inv.amount_gbp and inv.amount_gbp > 0 then 'paid'
    when inv.status = 'paid' or (inv.status = 'draft' and total_paid > 0) then 'sent'
    else inv.status
  end;

  update public.invoices set
    amount_paid = total_paid,
    amount_refunded = total_refunded,
    status = new_status,
    paid_at = case when new_status = 'paid' then coalesce(inv.paid_at, p_paid_at) else null end
  where id = inv.id;

  return query select true, new_status = 'paid' and inv.status <> 'paid', inv.amount_gbp - total_paid, inv.status;
end;
$$;
revoke all on function public.record_payment(uuid, numeric, text, text, text, text, timestamptz) from public, anon;
grant execute on function public.record_payment(uuid, numeric, text, text, text, text, timestamptz) to authenticated, service_role;
