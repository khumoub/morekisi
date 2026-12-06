-- Phase 3: stock counts
\o /dev/null
begin;
create function pg_temp.eq(actual anyelement, expected anyelement, label text) returns void
language plpgsql as $$ begin if actual is distinct from expected then raise exception 'FAIL %: expected %, got %', label, expected, actual; end if; end $$;

insert into businesses (id, name) values ('12000000-0000-0000-0000-000000000001', 'Shop');
insert into business_users (id, business_id, name, phone, role) values ('22000000-0000-0000-0000-000000000001', '12000000-0000-0000-0000-000000000001', 'Neo', '+26771000031', 'owner');
insert into products (id, business_id, name, unit, sell_price, cost_price, track_stock) values
  ('32000000-0000-0000-0000-000000000001', '12000000-0000-0000-0000-000000000001', 'Cement', 'bag', 9500, 7800, true),
  ('32000000-0000-0000-0000-000000000002', '12000000-0000-0000-0000-000000000001', 'Rebar', 'each', 12000, 9000, true),
  ('32000000-0000-0000-0000-000000000003', '12000000-0000-0000-0000-000000000001', 'Delivery', 'trip', 0, 0, false);
select stock_in('12000000-0000-0000-0000-000000000001', '22000000-0000-0000-0000-000000000001', '32000000-0000-0000-0000-000000000001', 50);
select stock_in('12000000-0000-0000-0000-000000000001', '22000000-0000-0000-0000-000000000001', '32000000-0000-0000-0000-000000000002', 20);

do $$
declare c stock_counts;
begin
  c := apply_stock_count('12000000-0000-0000-0000-000000000001', '22000000-0000-0000-0000-000000000001',
        '[{"product_id":"32000000-0000-0000-0000-000000000001","counted":47},{"product_id":"32000000-0000-0000-0000-000000000002","counted":20}]');
  perform pg_temp.eq(c.count_no, 'SC-00001', 'number');
  perform pg_temp.eq(c.lines, 2, 'lines');
  perform pg_temp.eq(c.lines_changed, 1, 'lines changed');
  perform pg_temp.eq(c.variance_value, -23400::bigint, 'value of 3 missing bags at cost');
  perform pg_temp.eq((select on_hand from product_stock where product_id = '32000000-0000-0000-0000-000000000001'), 47::numeric, 'stock set to count');
  perform pg_temp.eq((select count(*) from stock_movements where reason = 'stock count SC-00001'), 1::bigint, 'one adjustment');
  perform pg_temp.eq((select system_qty from stock_count_items where count_id = c.id and variance = -3), 50::numeric, 'system qty kept');

  begin
    perform apply_stock_count('12000000-0000-0000-0000-000000000001', '22000000-0000-0000-0000-000000000001', '[{"product_id":"32000000-0000-0000-0000-000000000003","counted":1}]');
    raise exception 'FAIL: counted a service';
  exception when raise_exception then if sqlerrm like 'FAIL%' then raise; end if; end;
  begin
    perform apply_stock_count('12000000-0000-0000-0000-000000000001', '22000000-0000-0000-0000-000000000001',
      '[{"product_id":"32000000-0000-0000-0000-000000000001","counted":1},{"product_id":"32000000-0000-0000-0000-000000000001","counted":2}]');
    raise exception 'FAIL: counted twice';
  exception when raise_exception then if sqlerrm like 'FAIL%' then raise; end if; end;
  begin
    perform apply_stock_count('12000000-0000-0000-0000-000000000001', '22000000-0000-0000-0000-000000000001', '[{"product_id":"32000000-0000-0000-0000-000000000001","counted":-1}]');
    raise exception 'FAIL: negative';
  exception when raise_exception then if sqlerrm like 'FAIL%' then raise; end if; end;
  perform pg_temp.eq((select count(*) from stock_counts), 1::bigint, 'failed counts left nothing behind');
end $$;
rollback;
\o
\echo '  stock counts: all assertions passed'
