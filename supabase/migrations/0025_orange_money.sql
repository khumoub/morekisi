-- Orange Money payments
--
-- Each shop can connect its own Orange Money merchant account, so customers' "Pay now" links pay
-- the shop directly. Morekisi's own merchant account (server settings) collects subscriptions.
-- A payment only counts once Orange's transaction-status check says SUCCESS; the notification
-- alone is never trusted (it is matched by the notif_token Orange gave us when the payment started).

create table payment_accounts (
  business_id uuid not null references businesses(id) on delete cascade,
  provider    text not null check (provider in ('orange_money')),
  label       text,                    -- e.g. the merchant number, shown to the owner
  secret_id   uuid not null,           -- Vault: {"client_id","client_secret","merchant_key"}
  active      boolean not null default true,
  created_at  timestamptz not null default now(),
  primary key (business_id, provider)
);
alter table payment_accounts enable row level security;
create policy tenant_isolation on payment_accounts using (business_id in (select my_business_ids()));
revoke insert, update, delete on payment_accounts from anon, authenticated;
revoke select on payment_accounts from anon, authenticated;
grant select (business_id, provider, label, active, created_at) on payment_accounts to authenticated;

create function connect_payment_account(p_business uuid, p_provider text, p_label text, p_secret text default null) returns void
language plpgsql security definer set search_path = public as $$
declare a payment_accounts; v_secret uuid;
begin
  if not is_owner(p_business) then raise exception 'only the owner can connect a payment account'; end if;
  select * into a from payment_accounts where business_id = p_business and provider = p_provider;
  if p_secret is not null and p_secret <> '' then
    if a.secret_id is not null then
      perform vault.update_secret(a.secret_id, p_secret);
      v_secret := a.secret_id;
    else
      v_secret := vault.create_secret(p_secret, 'pay_' || p_provider || '_' || p_business, 'Payment account credentials');
    end if;
  else
    v_secret := a.secret_id;
  end if;
  if v_secret is null then raise exception 'the account details are needed'; end if;
  insert into payment_accounts (business_id, provider, label, secret_id, active)
  values (p_business, p_provider, nullif(trim(p_label), ''), v_secret, true)
  on conflict (business_id, provider) do update set label = excluded.label, secret_id = excluded.secret_id, active = true;
end $$;

create function disconnect_payment_account(p_business uuid, p_provider text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not is_owner(p_business) then raise exception 'only the owner can disconnect a payment account'; end if;
  update payment_accounts set active = false where business_id = p_business and provider = p_provider;
end $$;

/** Server only: a shop's decrypted payment credentials (null when not connected). */
create function payment_account_secret(p_business uuid, p_provider text) returns text
language sql stable security definer set search_path = public as $$
  select ds.decrypted_secret from payment_accounts a join vault.decrypted_secrets ds on ds.id = a.secret_id
  where a.business_id = p_business and a.provider = p_provider and a.active;
$$;

revoke execute on function connect_payment_account, disconnect_payment_account from public, anon;
grant execute on function connect_payment_account, disconnect_payment_account to authenticated;
revoke execute on function payment_account_secret from public, anon, authenticated;
grant execute on function payment_account_secret to service_role;

-- ───────────────────────── Payment requests: Orange Money tokens and subscriptions ─────────────────────────
alter table payment_requests
  add column pay_token   text,
  add column notif_token text,
  add column months      integer check (months is null or months between 1 and 24),
  alter column customer_id drop not null;
create unique index payment_requests_notif_token on payment_requests (notif_token) where notif_token is not null;
alter table payment_requests drop constraint payment_requests_kind_check;
alter table payment_requests add constraint payment_requests_kind_check check (kind in ('balance', 'order', 'layby', 'subscription'));
alter table payment_requests add constraint payment_requests_customer check ((kind = 'subscription') = (customer_id is null));

create or replace function apply_online_payment(p_ref text, p_method payment_method, p_provider_ref text default null) returns payment_requests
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
  if r.kind = 'subscription' then
    perform record_subscription_payment(r.business_id, r.amount, coalesce(r.months, 1), r.ref || coalesce(' / ' || p_provider_ref, ''), 'Orange Money (online)');
  elsif r.kind = 'layby' then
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
revoke execute on function apply_online_payment from public, anon, authenticated;
