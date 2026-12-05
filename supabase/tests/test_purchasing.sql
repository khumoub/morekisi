-- Phase 2: purchase orders
\o /dev/null
begin;
create function pg_temp.eq(actual anyelement, expected anyelement, label text) returns void
language plpgsql as $$ begin if actual is distinct from expected then raise exception 'FAIL %: expected %, got %', label, expected, actual; end if; end $$;

insert into businesses (id, name) values ('10000000-0000-0000-0000-000000000001', 'Shop');
insert into business_users (id, business_id, name, phone, role) values ('20000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001', 'Neo', '+26771000001', 'owner');
insert into products (id, business_id, name, unit, sell_price, cost_price) values
  ('30000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001', 'Cement', 'bag', 9500, 7800),
  ('30000000-0000-0000-0000-000000000002', '10000000-0000-0000-0000-000000000001', 'Sand', 'cube', 45000, 32000);
insert into suppliers (id, business_id, name, phone) values ('60000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001', 'Builders Depot', '+26739000000');

do $$
declare po purchase_orders; item_id bigint;
begin
  po := create_purchase_order('10000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000001', '60000000-0000-0000-0000-000000000001',
        '[{"product_id":"30000000-0000-0000-0000-000000000001","qty":100,"unit_cost":7600},{"product_id":"30000000-0000-0000-0000-000000000002","qty":5,"unit_cost":31000}]');
  perform pg_temp.eq(po.po_no, 'PO-00001', 'po number');
  perform pg_temp.eq(po.total, 915000::bigint, 'po total at cost');
  perform pg_temp.eq(purchase_order_data(po.id) #>> '{customer,name}', 'Builders Depot', 'pdf data supplier');

  -- short delivery: only 3 sand arrived
  select id into item_id from purchase_order_items where po_id = po.id and description = 'Sand';
  po := receive_purchase_order(po.id, '20000000-0000-0000-0000-000000000001', jsonb_build_object(item_id::text, 3));
  perform pg_temp.eq(po.status, 'received'::po_status, 'received');
  perform pg_temp.eq((select on_hand from product_stock where product_id = '30000000-0000-0000-0000-000000000001'), 100::numeric, 'cement in');
  perform pg_temp.eq((select on_hand from product_stock where product_id = '30000000-0000-0000-0000-000000000002'), 3::numeric, 'only 3 sand in');
  perform pg_temp.eq((select cost_price from products where id = '30000000-0000-0000-0000-000000000001'), 7600::bigint, 'cost updated');
  perform pg_temp.eq((select supplier from stock_movements where product_id = '30000000-0000-0000-0000-000000000001'), 'Builders Depot (PO-00001)', 'movement shows supplier and PO');
  begin
    perform receive_purchase_order(po.id, '20000000-0000-0000-0000-000000000001');
    raise exception 'FAIL: received twice';
  exception when raise_exception then if sqlerrm like 'FAIL%' then raise; end if;
  end;
end $$;
rollback;
\o
\echo '  purchasing: all assertions passed'
