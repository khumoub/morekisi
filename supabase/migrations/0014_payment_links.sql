-- Phase 2: online payment links (gateway-agnostic)
create type payment_request_status as enum ('pending', 'paid', 'cancelled');

create table payment_requests (
  id           uuid primary key default gen_random_uuid(),
  business_id  uuid not null references businesses(id) on delete cascade,
  ref          text not null unique,               -- our reference, shown to the gateway
  kind         text not null check (kind in ('balance', 'order', 'layby')),
  target_id    uuid,                               -- order or lay-bye id (null for account balance)
  customer_id  uuid not null references customers(id),
  amount       bigint not null check (amount > 0),
  description  text not null,
  status       payment_request_status not null default 'pending',
  provider     text not null,
  provider_ref text,
  url          text,
  paid_method  payment_method,
  created_at   timestamptz not null default now(),
  paid_at      timestamptz
);
create index payment_requests_target on payment_requests (target_id) where status = 'pending';

alter table orders add column paid_online boolean not null default false;

/**
 * The gateway confirmed a payment. Idempotent (gateways retry): only the first call applies it.
 *   balance / order → a customer payment on account (an online-paid order is then completed "on account",
 *                     so the invoice and the payment cancel out)
 *   layby           → a lay-bye instalment
 */
create function apply_online_payment(p_ref text, p_method payment_method, p_provider_ref text default null) returns payment_requests
language plpgsql as $$
declare r payment_requests; l laybys; v_apply bigint;
begin
  update payment_requests set status = 'paid', paid_at = now(), paid_method = p_method, provider_ref = coalesce(p_provider_ref, provider_ref)
  where ref = p_ref and status = 'pending'
  returning * into r;
  if not found then
    select * into r from payment_requests where ref = p_ref;
    return r;   -- already applied (or unknown: null)
  end if;
  if r.kind = 'layby' then
    -- Money already taken by the gateway must never be lost: apply what's still owed on the lay-bye
    -- (it may have been part-paid in cash, collected or cancelled since), and keep any rest as
    -- credit on the customer's account.
    select * into l from laybys where id = r.target_id for update;
    v_apply := case when l.status = 'open' then least(r.amount, l.total - l.paid) else 0 end;
    if v_apply > 0 then perform layby_pay(l.id, null, v_apply, p_method); end if;
    if r.amount > v_apply then
      perform record_payment(r.business_id, null, r.customer_id, r.amount - v_apply, p_method, 'Online ' || r.ref || ' (lay-bye overpayment)');
    end if;
  else
    perform record_payment(r.business_id, null, r.customer_id, r.amount, p_method, 'Online ' || r.ref);
    if r.kind = 'order' then update orders set paid_online = true where id = r.target_id; end if;
  end if;
  return r;
end $$;

alter table payment_requests enable row level security;
create policy tenant_isolation on payment_requests using (business_id in (select my_business_ids()));
revoke insert, update, delete on payment_requests from anon, authenticated;
revoke execute on function apply_online_payment from public, anon, authenticated;
