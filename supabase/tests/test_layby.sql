-- Phase 2: lay-bye
\o /dev/null
begin;
create function pg_temp.eq(actual anyelement, expected anyelement, label text) returns void
language plpgsql as $$ begin if actual is distinct from expected then raise exception 'FAIL %: expected %, got %', label, expected, actual; end if; end $$;

insert into businesses (id, name, vat_registered) values ('10000000-0000-0000-0000-000000000001', 'Shop', true);
insert into business_users (id, business_id, name, phone, role) values ('20000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001', 'Neo', '+26771000001', 'owner');
insert into products (id, business_id, name, unit, sell_price, cost_price) values ('30000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001', 'Paint 20L', 'tin', 89000, 70000);
insert into customers (id, business_id, name) values ('40000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001', 'Kabelo');
select stock_in('10000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000001', '30000000-0000-0000-0000-000000000001', 5);

do $$
declare l laybys; s sales; d date := (now() at time zone 'Africa/Gaborone')::date; e record;
begin
  l := create_layby('10000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000001', '40000000-0000-0000-0000-000000000001',
                    '[{"product_id":"30000000-0000-0000-0000-000000000001","qty":2}]', 50000, 'cash');
  perform pg_temp.eq(l.layby_no, 'LB-00001', 'number');
  perform pg_temp.eq(l.total, 178000::bigint, 'total');
  perform pg_temp.eq(l.paid, 50000::bigint, 'deposit');
  perform pg_temp.eq((select reserved from product_stock where product_id = '30000000-0000-0000-0000-000000000001'), 2::numeric, 'stock set aside');
  perform pg_temp.eq((select available from product_stock where product_id = '30000000-0000-0000-0000-000000000001'), 3::numeric, 'available drops');

  select * into e from expected_takings('10000000-0000-0000-0000-000000000001', d);
  perform pg_temp.eq(e.cash, 50000::bigint, 'deposit counts in cash-up');

  begin
    perform collect_layby(l.id, '20000000-0000-0000-0000-000000000001');
    raise exception 'FAIL: collected before paid';
  exception when raise_exception then if sqlerrm like 'FAIL%' then raise; end if; end;
  begin
    perform layby_pay(l.id, '20000000-0000-0000-0000-000000000001', 200000, 'cash');
    raise exception 'FAIL: overpaid';
  exception when raise_exception then if sqlerrm like 'FAIL%' then raise; end if; end;

  perform layby_pay(l.id, '20000000-0000-0000-0000-000000000001', 128000, 'orange_money');
  perform pg_temp.eq((select status from laybys where id = l.id), 'paid'::layby_status, 'fully paid');
  s := collect_layby(l.id, '20000000-0000-0000-0000-000000000001');
  perform pg_temp.eq(s.total, 178000::bigint, 'sale total');
  perform pg_temp.eq(s.payment_method::text, 'layby', 'sale method');
  perform pg_temp.eq((select on_hand from product_stock where product_id = '30000000-0000-0000-0000-000000000001'), 3::numeric, 'stock out at collection');
  perform pg_temp.eq((select reserved from product_stock where product_id = '30000000-0000-0000-0000-000000000001'), 0::numeric, 'reservation released');
  select * into e from expected_takings('10000000-0000-0000-0000-000000000001', d);
  perform pg_temp.eq(e.cash + e.mobile, 178000::bigint, 'instalments counted once, collection sale not again');
  perform pg_temp.eq((select balance from customer_balances where customer_id = '40000000-0000-0000-0000-000000000001'), 0::bigint, 'no debt');
end $$;
rollback;
\o
\echo '  lay-bye: all assertions passed'
