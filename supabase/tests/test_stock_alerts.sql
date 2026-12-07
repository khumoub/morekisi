-- Back-in-stock alerts and barcodes
\o /dev/null
begin;
create function pg_temp.eq(actual anyelement, expected anyelement, label text) returns void
language plpgsql as $$ begin if actual is distinct from expected then raise exception 'FAIL %: expected %, got %', label, expected, actual; end if; end $$;
insert into businesses (id, name) values ('18000000-0000-0000-0000-000000000001', 'Shop'), ('18000000-0000-0000-0000-000000000002', 'Other');
insert into business_users (id, business_id, name, phone, role) values ('28000000-0000-0000-0000-000000000001', '18000000-0000-0000-0000-000000000001', 'Neo', '+26771000071', 'owner');
insert into products (id, business_id, name, unit, sell_price, barcode) values
  ('38000000-0000-0000-0000-000000000001', '18000000-0000-0000-0000-000000000001', 'Cement', 'bag', 9500, '6001234567890'),
  ('38000000-0000-0000-0000-000000000002', '18000000-0000-0000-0000-000000000001', 'Hidden', 'bag', 100, null);
update products set show_in_shop = false where id = '38000000-0000-0000-0000-000000000002';
insert into customers (id, business_id, name, phone, wa_id) values
  ('48000000-0000-0000-0000-000000000001', '18000000-0000-0000-0000-000000000001', 'Tumelo', '+26772000001', '26772000001');
insert into conversations (business_id, wa_id, customer_id, last_inbound_at) values
  ('18000000-0000-0000-0000-000000000001', '26772000001', '48000000-0000-0000-0000-000000000001', now() - interval '2 hours');

do $$
declare biz uuid := '18000000-0000-0000-0000-000000000001'; cust uuid := '48000000-0000-0000-0000-000000000001';
  cement uuid := '38000000-0000-0000-0000-000000000001'; n int; r record;
begin
  insert into stock_alerts (business_id, customer_id, product_id) values (biz, cust, cement), (biz, cust, '38000000-0000-0000-0000-000000000002');
  begin
    insert into stock_alerts (business_id, customer_id, product_id) values (biz, cust, cement);
    raise exception 'FAIL: duplicate open request';
  exception when unique_violation then null; end;

  perform pg_temp.eq((select count(*)::int from due_stock_alerts(biz)), 0, 'nothing due while out of stock');
  perform stock_in(biz, '28000000-0000-0000-0000-000000000001', cement, 10);
  perform stock_in(biz, '28000000-0000-0000-0000-000000000001', '38000000-0000-0000-0000-000000000002', 10);
  select * into r from due_stock_alerts(biz);
  perform pg_temp.eq((select count(*)::int from due_stock_alerts(biz)), 1, 'only shop products are due');
  perform pg_temp.eq(r.product_name || ' ' || r.wa_id || ' ' || r.price, 'Cement 26772000001 9500', 'due row');
  perform pg_temp.eq(r.last_inbound_at > now() - interval '3 hours', true, 'last message time for the 24h window');
  update stock_alerts set notified_at = now() where id = r.alert_id;
  perform pg_temp.eq((select count(*)::int from due_stock_alerts(biz)), 0, 'notified once');
  -- after being told, they can ask again next time
  insert into stock_alerts (business_id, customer_id, product_id) values (biz, cust, cement);

  update stock_alerts set created_at = now() - interval '31 days' where notified_at is null;
  n := expire_stock_alerts(biz);
  perform pg_temp.eq(n, 2, 'old requests lapse');

  -- barcodes: unique per shop, any shop may reuse
  begin
    insert into products (business_id, name, unit, sell_price, barcode) values (biz, 'Dup', 'x', 1, '6001234567890');
    raise exception 'FAIL: duplicate barcode';
  exception when unique_violation then null; end;
  insert into products (business_id, name, unit, sell_price, barcode) values ('18000000-0000-0000-0000-000000000002', 'Same code elsewhere', 'x', 1, '6001234567890');
  begin
    insert into products (business_id, name, unit, sell_price, barcode) values (biz, 'Bad', 'x', 1, 'has spaces!');
    raise exception 'FAIL: bad barcode accepted';
  exception when check_violation then null; end;
end $$;
rollback;
\o
\echo '  back-in-stock alerts & barcodes: all assertions passed'
