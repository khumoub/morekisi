-- Phase 2: online payments
\o /dev/null
begin;
create function pg_temp.eq(actual anyelement, expected anyelement, label text) returns void
language plpgsql as $$ begin if actual is distinct from expected then raise exception 'FAIL %: expected %, got %', label, expected, actual; end if; end $$;

insert into businesses (id, name) values ('10000000-0000-0000-0000-000000000001', 'Shop');
insert into products (id, business_id, name, unit, sell_price) values ('30000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001', 'Paint', 'tin', 100000);
insert into customers (id, business_id, name) values ('40000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001', 'Kabelo');

do $$
declare l laybys; r payment_requests;
begin
  -- Account balance paid online → customer payment; webhook retries are harmless
  insert into payment_requests (business_id, ref, kind, customer_id, amount, description, provider)
  values ('10000000-0000-0000-0000-000000000001', 'PAY-1', 'balance', '40000000-0000-0000-0000-000000000001', 5000, 'balance', 'test');
  r := apply_online_payment('PAY-1', 'card');
  perform pg_temp.eq(r.status, 'paid'::payment_request_status, 'paid');
  perform apply_online_payment('PAY-1', 'card');
  perform pg_temp.eq((select count(*) from payments), 1::bigint, 'applied once despite retry');

  -- Lay-bye link for P1,000, but P400 was paid in cash in the meantime → P600 to lay-bye, P400 account credit
  l := create_layby('10000000-0000-0000-0000-000000000001', null, '40000000-0000-0000-0000-000000000001', '[{"product_id":"30000000-0000-0000-0000-000000000001","qty":1}]');
  insert into payment_requests (business_id, ref, kind, target_id, customer_id, amount, description, provider)
  values ('10000000-0000-0000-0000-000000000001', 'PAY-2', 'layby', l.id, '40000000-0000-0000-0000-000000000001', 100000, 'lay-bye', 'test');
  perform layby_pay(l.id, null, 40000, 'cash');
  perform apply_online_payment('PAY-2', 'orange_money');
  perform pg_temp.eq((select status from laybys where id = l.id), 'paid'::layby_status, 'lay-bye fully paid');
  perform pg_temp.eq((select paid from laybys where id = l.id), 100000::bigint, 'not over-applied');
  perform pg_temp.eq((select balance from customer_balances where customer_id = '40000000-0000-0000-0000-000000000001'), -45000::bigint, 'overpayment kept as credit (P50 + P400)');
end $$;
rollback;
\o
\echo '  payments: all assertions passed'
