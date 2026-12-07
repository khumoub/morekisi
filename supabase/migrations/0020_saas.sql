-- SaaS: plans, free trials, subscriptions, plan limits and usage metering
--
-- Every business is already its own tenant (business_id + RLS). This adds what turns that into
-- a paid service: each business is on a plan, starts with a free trial, and is paused when the
-- trial or subscription runs out (data is kept). Billing columns can only be changed by the
-- server (platform admin, or the owner choosing a plan through set_plan), never by a browser.

create table plans (
  code          text primary key,
  name          text not null,
  price_thebe   bigint not null default 0 check (price_thebe >= 0),  -- per month
  max_staff     integer,             -- null = unlimited (people who can log in, including the owner)
  max_branches  integer,
  max_products  integer,
  ai_calls      integer,             -- AI requests per month; over it the bot falls back to simple commands
  public        boolean not null default true,   -- offered on the pricing page
  sort          integer not null default 0
);
insert into plans (code, name, price_thebe, max_staff, max_branches, max_products, ai_calls, public, sort) values
  ('trial',   'Free trial', 0,     5,    2,    1000, 500,   false, 0),
  ('starter', 'Starter',    19900, 2,    1,    300,  300,   true,  1),
  ('growth',  'Growth',     44900, 8,    3,    3000, 2000,  true,  2),
  ('pro',     'Pro',        89900, null, null, null, 10000, true,  3);

alter table businesses
  add column plan             text not null default 'trial' references plans(code),
  add column status           text not null default 'trial' check (status in ('trial', 'active', 'suspended', 'cancelled')),
  add column trial_ends_at    timestamptz not null default now() + interval '14 days',
  add column paid_until       timestamptz,          -- null while active = no end (complimentary)
  add column suspended_reason text;

create table billing_events (
  id          bigint generated always as identity primary key,
  business_id uuid not null references businesses(id) on delete cascade,
  kind        text not null check (kind in ('plan_changed', 'trial_extended', 'payment', 'payment_claimed',
                                            'suspended', 'reactivated', 'cancelled')),
  amount      bigint,                -- thebe, for payments
  months      integer,
  detail      text,
  by_label    text,                  -- who did it: 'owner Neo', 'admin +267…'
  created_at  timestamptz not null default now()
);
create index billing_events_business on billing_events (business_id, created_at desc);

-- ───────────────────────── Usage ─────────────────────────
create table usage_monthly (
  business_id  uuid not null references businesses(id) on delete cascade,
  month        date not null,
  messages_in  integer not null default 0,
  messages_out integer not null default 0,
  ai_calls     integer not null default 0,
  primary key (business_id, month)
);

create function usage_month(p_at timestamptz default now()) returns date
language sql stable as $$ select date_trunc('month', p_at at time zone 'Africa/Gaborone')::date $$;

create function bump_usage(p_business uuid, p_kind text, p_n integer default 1) returns void
language plpgsql security definer set search_path = public as $$
begin
  if p_kind not in ('messages_in', 'messages_out', 'ai_calls') then raise exception 'unknown usage kind %', p_kind; end if;
  insert into usage_monthly (business_id, month, messages_in, messages_out, ai_calls)
  values (p_business, usage_month(),
          case when p_kind = 'messages_in' then p_n else 0 end,
          case when p_kind = 'messages_out' then p_n else 0 end,
          case when p_kind = 'ai_calls' then p_n else 0 end)
  on conflict (business_id, month) do update set
    messages_in  = usage_monthly.messages_in  + excluded.messages_in,
    messages_out = usage_monthly.messages_out + excluded.messages_out,
    ai_calls     = usage_monthly.ai_calls     + excluded.ai_calls;
end $$;

create function count_message_usage() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.business_id is not null then
    perform bump_usage(new.business_id, case when new.direction = 'in' then 'messages_in' else 'messages_out' end);
  end if;
  return null;
end $$;
create trigger wa_messages_usage after insert on wa_messages for each row execute function count_message_usage();

-- ───────────────────────── Plan limits ─────────────────────────
/** How much of each limited thing a business uses right now. */
create function plan_usage(p_business uuid)
returns table (staff integer, branches integer, products integer)
language sql stable security definer set search_path = public as $$
  select (select count(*)::int from business_users where business_id = p_business and active),
         (select count(*)::int from branches where business_id = p_business and active),
         (select count(*)::int from products where business_id = p_business and active);
$$;

create function enforce_plan_limit() returns trigger
language plpgsql security definer set search_path = public as $$
declare p plans; u record; v_limit integer; v_count integer; v_what text;
begin
  -- only adding (or re-activating) counts
  if not new.active then return new; end if;
  if tg_op = 'UPDATE' and old.active then return new; end if;
  select pl.* into p from businesses b join plans pl on pl.code = b.plan where b.id = new.business_id;
  if not found then return new; end if;
  select * into u from plan_usage(new.business_id);
  case tg_table_name
    when 'business_users' then v_limit := p.max_staff;    v_count := u.staff;    v_what := 'people (including the owner)';
    when 'branches'       then v_limit := p.max_branches; v_count := u.branches; v_what := 'branches';
    else                       v_limit := p.max_products; v_count := u.products; v_what := 'products';
  end case;
  if v_limit is not null and v_count >= v_limit then
    raise exception 'Your % plan allows % %. Upgrade your plan to add more.', p.name, v_limit,
      case when v_limit <> 1 then v_what when tg_table_name = 'business_users' then 'person' when tg_table_name = 'branches' then 'branch' else 'product' end;
  end if;
  return new;
end $$;
create trigger business_users_plan_limit before insert or update of active on business_users
  for each row execute function enforce_plan_limit();
create trigger branches_plan_limit before insert or update of active on branches
  for each row execute function enforce_plan_limit();
create trigger products_plan_limit before insert or update of active on products
  for each row execute function enforce_plan_limit();

-- ───────────────────────── Billing columns are server-only ─────────────────────────
create function protect_billing_columns() returns trigger
language plpgsql as $$
begin
  if current_user in ('anon', 'authenticated') and (
       new.plan is distinct from old.plan or new.status is distinct from old.status
    or new.trial_ends_at is distinct from old.trial_ends_at or new.paid_until is distinct from old.paid_until
    or new.suspended_reason is distinct from old.suspended_reason) then
    raise exception 'plan and subscription can only be changed on the billing page';
  end if;
  return new;
end $$;
create trigger businesses_protect_billing before update on businesses for each row execute function protect_billing_columns();

-- ───────────────────────── Subscription changes (called by the server) ─────────────────────────
/** Moves a business to another plan, refusing when it already uses more than the plan allows. */
create function set_plan(p_business uuid, p_plan text, p_by text) returns businesses
language plpgsql as $$
declare b businesses; p plans; u record; v_old text;
begin
  select * into p from plans where code = p_plan;
  if not found then raise exception 'unknown plan %', p_plan; end if;
  select * into b from businesses where id = p_business for update;
  if not found then raise exception 'business not found'; end if;
  if b.plan = p_plan then return b; end if;
  if p_plan = 'trial' then raise exception 'a business can''t go back to the free trial'; end if;
  select * into u from plan_usage(p_business);
  if p.max_staff is not null and u.staff > p.max_staff then
    raise exception 'The % plan allows % people but you have %. Deactivate some staff first.', p.name, p.max_staff, u.staff;
  end if;
  if p.max_branches is not null and u.branches > p.max_branches then
    raise exception 'The % plan allows % branches but you have %. Close some branches first.', p.name, p.max_branches, u.branches;
  end if;
  if p.max_products is not null and u.products > p.max_products then
    raise exception 'The % plan allows % products but you have %. Hide some products first.', p.name, p.max_products, u.products;
  end if;
  v_old := b.plan;
  update businesses set plan = p_plan where id = p_business returning * into b;
  insert into billing_events (business_id, kind, detail, by_label)
  values (p_business, 'plan_changed', (select name from plans where code = v_old) || ' → ' || p.name, p_by);
  return b;
end $$;

/** A subscription payment received: activates the shop and extends it by whole months. */
create function record_subscription_payment(p_business uuid, p_amount bigint, p_months integer, p_reference text, p_by text)
returns businesses
language plpgsql as $$
declare b businesses;
begin
  if p_amount <= 0 then raise exception 'amount must be more than 0'; end if;
  if p_months < 1 or p_months > 24 then raise exception 'months must be between 1 and 24'; end if;
  select * into b from businesses where id = p_business for update;
  if not found then raise exception 'business not found'; end if;
  if b.plan = 'trial' then raise exception 'choose a paid plan for this shop first'; end if;
  update businesses set
    status = 'active', suspended_reason = null,
    paid_until = greatest(coalesce(paid_until, now()), now()) + make_interval(months => p_months)
  where id = p_business returning * into b;
  insert into billing_events (business_id, kind, amount, months, detail, by_label)
  values (p_business, 'payment', p_amount, p_months, nullif(trim(coalesce(p_reference, '')), ''), p_by);
  return b;
end $$;

create function extend_trial(p_business uuid, p_days integer, p_by text) returns businesses
language plpgsql as $$
declare b businesses;
begin
  if p_days < 1 or p_days > 90 then raise exception 'days must be between 1 and 90'; end if;
  update businesses set trial_ends_at = greatest(trial_ends_at, now()) + make_interval(days => p_days)
  where id = p_business and status = 'trial' returning * into b;
  if not found then raise exception 'only shops on a free trial can have it extended'; end if;
  insert into billing_events (business_id, kind, detail, by_label) values (p_business, 'trial_extended', p_days || ' days', p_by);
  return b;
end $$;

/** Platform admin: suspend, reactivate or cancel a shop. Reactivating returns it to trial or active. */
create function set_business_status(p_business uuid, p_action text, p_reason text, p_by text) returns businesses
language plpgsql as $$
declare b businesses;
begin
  select * into b from businesses where id = p_business for update;
  if not found then raise exception 'business not found'; end if;
  if p_action = 'suspend' then
    if coalesce(trim(p_reason), '') = '' then raise exception 'give a reason for suspending'; end if;
    update businesses set status = 'suspended', suspended_reason = trim(p_reason) where id = p_business returning * into b;
    insert into billing_events (business_id, kind, detail, by_label) values (p_business, 'suspended', trim(p_reason), p_by);
  elsif p_action = 'cancel' then
    update businesses set status = 'cancelled', suspended_reason = nullif(trim(coalesce(p_reason, '')), '') where id = p_business returning * into b;
    insert into billing_events (business_id, kind, detail, by_label) values (p_business, 'cancelled', p_reason, p_by);
  elsif p_action = 'reactivate' then
    update businesses set suspended_reason = null,
      status = case when plan = 'trial' then 'trial' else 'active' end
    where id = p_business returning * into b;
    insert into billing_events (business_id, kind, detail, by_label) values (p_business, 'reactivated', p_reason, p_by);
  else
    raise exception 'unknown action %', p_action;
  end if;
  return b;
end $$;

-- ───────────────────────── Access ─────────────────────────
alter table plans enable row level security;
create policy plans_readable on plans for select using (true);
alter table billing_events enable row level security;
create policy tenant_isolation on billing_events using (business_id in (select my_business_ids()));
alter table usage_monthly enable row level security;
create policy tenant_isolation on usage_monthly using (business_id in (select my_business_ids()));

revoke insert, update, delete on plans, billing_events, usage_monthly from anon, authenticated;
revoke execute on function bump_usage, plan_usage, set_plan, record_subscription_payment, extend_trial,
  set_business_status, count_message_usage, enforce_plan_limit from public, anon, authenticated;
