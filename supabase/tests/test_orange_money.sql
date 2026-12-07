-- Orange Money: shop payment accounts and subscription payments
\o /dev/null
begin;
create function pg_temp.eq(actual anyelement, expected anyelement, label text) returns void
language plpgsql as $$ begin if actual is distinct from expected then raise exception 'FAIL %: expected %, got %', label, expected, actual; end if; end $$;
create function pg_temp.fails(p_sql text, p_like text, label text) returns void
language plpgsql as $$
begin
  execute p_sql;
  raise exception 'FAIL %: expected an error', label;
exception when others then
  if sqlerrm like 'FAIL %' then raise; end if;
  if sqlerrm not ilike '%' || p_like || '%' then raise exception 'FAIL %: expected error like "%", got "%"', label, p_like, sqlerrm; end if;
end $$;
grant execute on function pg_temp.eq(anyelement, anyelement, text), pg_temp.fails(text, text, text) to authenticated;

insert into auth.users (id, phone) values ('ab000000-0000-0000-0000-000000000001', '26771000081'), ('ab000000-0000-0000-0000-000000000002', '26771000082');
insert into businesses (id, name, plan, status) values ('1b000000-0000-0000-0000-000000000001', 'Shop', 'starter', 'active');
insert into business_users (business_id, auth_user_id, name, phone, role) values
  ('1b000000-0000-0000-0000-000000000001', 'ab000000-0000-0000-0000-000000000001', 'Neo', '+26771000081', 'owner'),
  ('1b000000-0000-0000-0000-000000000001', 'ab000000-0000-0000-0000-000000000002', 'Kago', '+26771000082', 'staff');

set local role authenticated;
set local request.uid = 'ab000000-0000-0000-0000-000000000002';
select pg_temp.fails($$select connect_payment_account('1b000000-0000-0000-0000-000000000001', 'orange_money', 'x', '{}')$$, 'only the owner', 'staff cannot connect');
set local request.uid = 'ab000000-0000-0000-0000-000000000001';
select pg_temp.fails($$select connect_payment_account('1b000000-0000-0000-0000-000000000001', 'orange_money', 'x')$$, 'details are needed', 'first connect needs details');
select connect_payment_account('1b000000-0000-0000-0000-000000000001', 'orange_money', 'OM 71 000 081', '{"client_id":"a","client_secret":"b","merchant_key":"c"}');
select connect_payment_account('1b000000-0000-0000-0000-000000000001', 'orange_money', 'OM main');   -- relabel, keep the secret
select pg_temp.eq((select label from payment_accounts), 'OM main', 'owner sees the label');
select pg_temp.fails($$select secret_id from payment_accounts$$, 'permission denied', 'secret id hidden');
select pg_temp.fails($$select payment_account_secret('1b000000-0000-0000-0000-000000000001', 'orange_money')$$, 'permission denied', 'credentials are server-only');
reset role;

do $$
declare biz uuid := '1b000000-0000-0000-0000-000000000001'; r payment_requests; before timestamptz;
begin
  perform pg_temp.eq(payment_account_secret(biz, 'orange_money'), '{"client_id":"a","client_secret":"b","merchant_key":"c"}', 'server reads credentials');

  -- a subscription payment has no customer; paying extends the subscription once
  begin
    insert into payment_requests (business_id, ref, kind, customer_id, amount, description, provider) values (biz, 'X', 'balance', null, 100, 'x', 'orange_money');
    raise exception 'FAIL: customer payments need a customer';
  exception when check_violation then null; end;
  insert into payment_requests (business_id, ref, kind, customer_id, amount, description, months, provider, pay_token, notif_token)
  values (biz, 'SUB-1', 'subscription', null, 59700, 'Starter plan, 3 months', 3, 'orange_money', 'PT', 'NT');
  select paid_until into before from businesses where id = biz;
  r := apply_online_payment('SUB-1', 'orange_money', 'MP123');
  perform pg_temp.eq(r.status::text, 'paid', 'request paid');
  perform pg_temp.eq((select paid_until::date from businesses where id = biz), (now() + interval '3 months')::date, '3 months added');
  perform pg_temp.eq((select detail || ' ' || amount from billing_events where business_id = biz and kind = 'payment'), 'SUB-1 / MP123 59700', 'billing history');
  r := apply_online_payment('SUB-1', 'orange_money', 'MP123');
  perform pg_temp.eq((select count(*)::int from billing_events where business_id = biz and kind = 'payment'), 1, 'only once');

  -- notif tokens are unique
  begin
    insert into payment_requests (business_id, ref, kind, customer_id, amount, description, provider, notif_token) values (biz, 'SUB-2', 'subscription', null, 100, 'x', 'orange_money', 'NT');
    raise exception 'FAIL: duplicate notif token';
  exception when unique_violation then null; end;
end $$;

rollback;
\o
\echo '  orange money: all assertions passed'
