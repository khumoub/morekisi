-- Phase 3: loyalty points
\o /dev/null
begin;
create function pg_temp.eq(actual anyelement, expected anyelement, label text) returns void
language plpgsql as $$ begin if actual is distinct from expected then raise exception 'FAIL %: expected %, got %', label, expected, actual; end if; end $$;
insert into businesses (id, name, loyalty_enabled, loyalty_points_per_10, loyalty_point_value, loyalty_min_redeem)
values ('14000000-0000-0000-0000-000000000001', 'Shop', true, 1, 10, 50);
insert into business_users (id, business_id, name, phone, role) values ('24000000-0000-0000-0000-000000000001', '14000000-0000-0000-0000-000000000001', 'Neo', '+26771000051', 'owner');
insert into products (id, business_id, name, unit, sell_price, cost_price) values ('34000000-0000-0000-0000-000000000001', '14000000-0000-0000-0000-000000000001', 'Cement', 'bag', 9500, 7800);
insert into customers (id, business_id, name) values ('44000000-0000-0000-0000-000000000001', '14000000-0000-0000-0000-000000000001', 'Kabelo');
select stock_in('14000000-0000-0000-0000-000000000001', '24000000-0000-0000-0000-000000000001', '34000000-0000-0000-0000-000000000001', 100);

do $$
declare s sales; c sales; p payments; pts integer;
  biz uuid := '14000000-0000-0000-0000-000000000001'; u uuid := '24000000-0000-0000-0000-000000000001';
  cust uuid := '44000000-0000-0000-0000-000000000001'; prod text := '34000000-0000-0000-0000-000000000001';
begin
  s := create_sale(biz, u, cust, 'cash', format('[{"product_id":"%s","qty":10}]', prod)::jsonb);   -- P950 → 95 points
  perform pg_temp.eq((select points from customer_points where customer_id = cust), 95, 'earned on a cash sale');
  c := create_sale(biz, u, cust, 'credit', format('[{"product_id":"%s","qty":10}]', prod)::jsonb); -- nothing until paid
  perform pg_temp.eq((select points from customer_points where customer_id = cust), 95, 'no points on credit');
  perform record_payment(biz, u, cust, 50000, 'orange_money');                                    -- P500 paid → 50
  perform pg_temp.eq((select points from customer_points where customer_id = cust), 145, 'earned on payment');
  perform void_sale(s.id, u, 'wrong customer');
  perform pg_temp.eq((select points from customer_points where customer_id = cust), 50, 'void takes the points back');

  begin
    perform redeem_points(biz, cust, 20, u);
    raise exception 'FAIL: below minimum';
  exception when raise_exception then if sqlerrm like 'FAIL%' then raise; end if; end;
  begin
    perform redeem_points(biz, cust, 60, u);
    raise exception 'FAIL: more than balance';
  exception when raise_exception then if sqlerrm like 'FAIL%' then raise; end if; end;

  p := redeem_points(biz, cust, 50, u);
  perform pg_temp.eq(p.amount, 500::bigint, '50 points = P5 credit');
  perform pg_temp.eq(p.method::text, 'loyalty', 'method');
  perform pg_temp.eq((select points from customer_points where customer_id = cust), 0, 'spent');
  perform pg_temp.eq((select balance from customer_balances where customer_id = cust), 95000::bigint - 50000 - 500, 'credit reduces what they owe');
  perform pg_temp.eq((select cash from expected_takings(biz, (now() at time zone 'Africa/Gaborone')::date)), 0::bigint, 'redemption is not cash (sale voided)');

  update businesses set loyalty_enabled = false where id = biz;
  perform create_sale(biz, u, cust, 'cash', format('[{"product_id":"%s","qty":1}]', prod)::jsonb);
  perform pg_temp.eq((select points from customer_points where customer_id = cust), 0, 'switched off: no points');
end $$;
rollback;
\o
\echo '  loyalty: all assertions passed'
