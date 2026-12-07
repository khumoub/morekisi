-- SaaS: trials, plans, limits, usage, and isolation between tenants
\o /dev/null
begin;
create function pg_temp.eq(actual anyelement, expected anyelement, label text) returns void
language plpgsql as $$ begin if actual is distinct from expected then raise exception 'FAIL %: expected %, got %', label, expected, actual; end if; end $$;
create function pg_temp.fails(sql text, expect_like text, label text) returns void
language plpgsql as $$
begin
  begin
    execute sql;
  exception when others then
    if sqlerrm not like expect_like then raise exception 'FAIL %: wrong error: %', label, sqlerrm; end if;
    return;
  end;
  raise exception 'FAIL %: expected an error', label;
end $$;

-- Two separate shops, each with its own owner login
insert into auth.users (id, phone) values
  ('a0000000-0000-0000-0000-00000000000a', '26771000091'),
  ('b0000000-0000-0000-0000-00000000000b', '26771000092');
insert into businesses (id, name) values
  ('16000000-0000-0000-0000-00000000000a', 'Shop A'),
  ('16000000-0000-0000-0000-00000000000b', 'Shop B');
insert into business_users (id, business_id, auth_user_id, name, phone, role) values
  ('26000000-0000-0000-0000-00000000000a', '16000000-0000-0000-0000-00000000000a', 'a0000000-0000-0000-0000-00000000000a', 'Amo', '+26771000091', 'owner'),
  ('26000000-0000-0000-0000-00000000000b', '16000000-0000-0000-0000-00000000000b', 'b0000000-0000-0000-0000-00000000000b', 'Bontle', '+26771000092', 'owner');
insert into products (business_id, name, unit, sell_price) values
  ('16000000-0000-0000-0000-00000000000a', 'A cement', 'bag', 9500),
  ('16000000-0000-0000-0000-00000000000b', 'B bread', 'loaf', 1200);
insert into customers (business_id, name, phone) values
  ('16000000-0000-0000-0000-00000000000b', 'B customer', '+26772000001');

do $$
declare a uuid := '16000000-0000-0000-0000-00000000000a'; b businesses; n integer;
begin
  select * into b from businesses where id = a;
  perform pg_temp.eq(b.plan, 'trial', 'new shops start on the trial');
  perform pg_temp.eq(b.status, 'trial', 'trial status');
  perform pg_temp.eq(b.trial_ends_at > now() + interval '13 days', true, '14-day trial');

  -- Limits: Starter allows 2 people and 1 branch
  b := set_plan(a, 'starter', 'owner Amo');
  perform pg_temp.eq(b.plan, 'starter', 'plan chosen');
  insert into business_users (business_id, name, phone, role) values (a, 'Kago', '+26771000093', 'staff');
  perform pg_temp.fails(format($q$insert into business_users (business_id, name, phone, role) values (%L, 'Third', '+26771000094', 'staff')$q$, a),
                        'Your Starter plan allows 2 people%', 'staff limit');
  perform pg_temp.fails(format($q$insert into branches (business_id, name) values (%L, 'Second')$q$, a),
                        'Your Starter plan allows 1 branch.%', 'branch limit');
  -- deactivating frees a seat; re-activating someone counts again
  update business_users set active = false where business_id = a and name = 'Kago';
  insert into business_users (business_id, name, phone, role) values (a, 'Third', '+26771000094', 'staff');
  perform pg_temp.fails(format($q$update business_users set active = true where business_id = %L and name = 'Kago'$q$, a),
                        'Your Starter plan%', 'reactivating counts');

  -- Downgrade refused when over the target plan's limits
  b := set_plan(a, 'growth', 'owner Amo');
  insert into branches (business_id, name) values (a, 'Second');
  perform pg_temp.fails(format($q$select set_plan(%L, 'starter', 'owner')$q$, a), 'The Starter plan allows 1 branches but you have 2%', 'downgrade check');
  perform pg_temp.fails(format($q$select set_plan(%L, 'trial', 'owner')$q$, a), '%back to the free trial%', 'no second trial');
  perform pg_temp.eq((select count(*)::int from billing_events where business_id = a and kind = 'plan_changed'), 2, 'plan changes logged');

  -- Payments extend from today, then from the paid-until date
  b := record_subscription_payment(a, 44900, 1, 'OM 12345', 'admin');
  perform pg_temp.eq(b.status, 'active', 'payment activates');
  perform pg_temp.eq(b.paid_until::date, (now() + interval '1 month')::date, 'paid one month');
  b := record_subscription_payment(a, 89800, 2, null, 'admin');
  perform pg_temp.eq(b.paid_until::date, (now() + interval '3 months')::date, 'adds on to the end');

  -- Suspend / reactivate
  perform pg_temp.fails(format($q$select set_business_status(%L, 'suspend', '', 'admin')$q$, a), '%reason%', 'reason needed');
  b := set_business_status(a, 'suspend', 'chargeback', 'admin');
  perform pg_temp.eq(b.status, 'suspended', 'suspended');
  b := set_business_status(a, 'reactivate', null, 'admin');
  perform pg_temp.eq(b.status, 'active', 'paid shop goes back to active');
  perform pg_temp.fails(format($q$select extend_trial(%L, 7, 'admin')$q$, a), '%free trial%', 'no trial extension when paid');
  b := extend_trial('16000000-0000-0000-0000-00000000000b', 7, 'admin');
  perform pg_temp.eq(b.trial_ends_at > now() + interval '20 days', true, 'trial extended');

  -- Usage: every WhatsApp message in/out is counted for its shop
  insert into wa_messages (business_id, direction, phone, body) values (a, 'in', '+26772000009', 'hi'), (a, 'out', '+26772000009', 'hello'), (a, 'out', '+26772000009', 'x');
  perform bump_usage(a, 'ai_calls', 3);
  select messages_in + messages_out * 10 + ai_calls * 100 into n from usage_monthly where business_id = a and month = usage_month();
  perform pg_temp.eq(n, 1 + 20 + 300, 'usage counted');
end $$;

-- ───────────── As the owner of Shop A, through RLS ─────────────
set local request.uid = 'a0000000-0000-0000-0000-00000000000a';
set local role authenticated;
select pg_temp.eq((select count(*)::int from businesses), 1, 'sees only own business');
select pg_temp.eq((select string_agg(name, ',') from products), 'A cement', 'sees only own products');
select pg_temp.eq((select count(*)::int from customers), 0, 'cannot see the other shop''s customers');
select pg_temp.eq((select count(*)::int from billing_events where business_id = '16000000-0000-0000-0000-00000000000b'), 0, 'cannot see other billing');
select pg_temp.eq((select count(*)::int from usage_monthly), 1, 'own usage only');
select pg_temp.eq((select count(*)::int from plans where public), 3, 'plans are readable');
-- can't write into another tenant, or change its own subscription
select pg_temp.fails($q$insert into products (business_id, name, unit, sell_price) values ('16000000-0000-0000-0000-00000000000b', 'sneaky', 'x', 1)$q$,
                     '%row-level security%', 'insert into other tenant');
update businesses set name = 'Hacked' where id = '16000000-0000-0000-0000-00000000000b';
select pg_temp.fails($q$update businesses set status = 'active', paid_until = now() + interval '10 years' where id = '16000000-0000-0000-0000-00000000000a'$q$,
                     '%billing page%', 'billing columns protected');
select pg_temp.fails($q$select set_plan('16000000-0000-0000-0000-00000000000a', 'pro', 'me')$q$, '%permission denied%', 'set_plan is server-only');
update businesses set name = 'Shop A Ltd' where id = '16000000-0000-0000-0000-00000000000a';
reset role;
select pg_temp.eq((select name from businesses where id = '16000000-0000-0000-0000-00000000000b'), 'Shop B', 'other tenant untouched');
select pg_temp.eq((select name from businesses where id = '16000000-0000-0000-0000-00000000000a'), 'Shop A Ltd', 'owner can still edit shop details');
rollback;
\o
\echo '  saas & tenant isolation: all assertions passed'
