-- Weeks 5–8: cart helper, delivery fee from area, approvals table.
\o /dev/null
begin;

create function pg_temp.eq(actual anyelement, expected anyelement, label text) returns void
language plpgsql as $$
begin
  if actual is distinct from expected then
    raise exception 'FAIL %: expected %, got %', label, expected, actual;
  end if;
end $$;

insert into businesses (id, name) values ('10000000-0000-0000-0000-000000000001', 'Shop');
insert into products (id, business_id, name, unit, sell_price) values
  ('30000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001', 'Cement', 'bag', 9500),
  ('30000000-0000-0000-0000-000000000002', '10000000-0000-0000-0000-000000000001', 'Sand', 'cube', 45000);
insert into customers (id, business_id, name) values ('40000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001', 'Tumelo');

do $$
declare o orders; c uuid;
begin
  c := cart_set_item('10000000-0000-0000-0000-000000000001', '40000000-0000-0000-0000-000000000001', '30000000-0000-0000-0000-000000000001', 10);
  perform cart_set_item('10000000-0000-0000-0000-000000000001', '40000000-0000-0000-0000-000000000001', '30000000-0000-0000-0000-000000000002', 1);
  perform cart_set_item('10000000-0000-0000-0000-000000000001', '40000000-0000-0000-0000-000000000001', '30000000-0000-0000-0000-000000000001', 30);
  perform pg_temp.eq((select qty from cart_items where cart_id = c and product_id = '30000000-0000-0000-0000-000000000001'), 30::numeric, 'qty replaced');
  perform cart_set_item('10000000-0000-0000-0000-000000000001', '40000000-0000-0000-0000-000000000001', '30000000-0000-0000-0000-000000000002', 0);
  perform pg_temp.eq((select count(*) from cart_items where cart_id = c), 1::bigint, 'qty 0 removes the line');

  o := place_order('10000000-0000-0000-0000-000000000001', '40000000-0000-0000-0000-000000000001', 'delivery',
                   p_delivery_area => 'Tlokweng', p_delivery_fee => 15000, p_address => 'Plot 5');
  perform pg_temp.eq(o.items_total, 285000::bigint, 'items');
  perform pg_temp.eq(o.delivery_fee, 15000::bigint, 'fee from area');
  perform pg_temp.eq(o.total, 300000::bigint, 'total incl. delivery');
  perform pg_temp.eq(o.delivery_area, 'Tlokweng', 'area saved');

  perform cart_set_item('10000000-0000-0000-0000-000000000001', '40000000-0000-0000-0000-000000000001', '30000000-0000-0000-0000-000000000002', 1);
  o := place_order('10000000-0000-0000-0000-000000000001', '40000000-0000-0000-0000-000000000001', 'collection', p_delivery_fee => 15000);
  perform pg_temp.eq(o.delivery_fee, 0::bigint, 'no delivery fee for collection');
end $$;

rollback;
\o
\echo '  orders: all assertions passed'
