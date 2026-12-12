-- Trade prices and discounts: trade customers get the trade price (sales and quotes); every line
-- records its normal price; discounts given are reported net of returns; credit notes follow the
-- price charged, and include VAT for shops whose prices exclude VAT.
\o /dev/null
begin;
create function pg_temp.eq(actual anyelement, expected anyelement, label text) returns void
language plpgsql as $$ begin if actual is distinct from expected then raise exception 'FAIL %: expected %, got %', label, expected, actual; end if; end $$;
create temp table t (k text primary key, id uuid);
grant select, insert on t to authenticated;

insert into auth.users (id, phone) values ('0c000000-0000-0000-0000-000000000001', '26771000601');
set local role authenticated;
set local request.uid = '0c000000-0000-0000-0000-000000000001';
set local request.jwt.claims = '{"sub":"0c000000-0000-0000-0000-000000000001","phone":"26771000601"}';
insert into t select 'biz', create_business('Trade Depot', 'Masego', 'retail');
reset role;
insert into t select 'owner', id from business_users where business_id = (select id from t where k = 'biz');
insert into products (id, business_id, name, unit, sell_price, trade_price, cost_price, track_stock) values
  ('0c100000-0000-0000-0000-000000000001', (select id from t where k = 'biz'), 'Cement', 'bag', 10000, 8500, 7000, false),
  ('0c100000-0000-0000-0000-000000000002', (select id from t where k = 'biz'), 'Nails', 'kg', 3000, null, 1500, false);
insert into customers (id, business_id, name, trade) values
  ('0c200000-0000-0000-0000-000000000001', (select id from t where k = 'biz'), 'Builder Bros', true),
  ('0c200000-0000-0000-0000-000000000002', (select id from t where k = 'biz'), 'Mrs Retail', false);

-- trade customer: trade price where there is one, normal price otherwise
insert into t select 'trade', (create_sale((select id from t where k = 'biz'), (select id from t where k = 'owner'), '0c200000-0000-0000-0000-000000000001', 'cash',
  '[{"product_id":"0c100000-0000-0000-0000-000000000001","qty":10},{"product_id":"0c100000-0000-0000-0000-000000000002","qty":1}]')).id;
select pg_temp.eq((select total from sales where id = (select id from t where k = 'trade')), 88000::bigint, 'trade sale');
select pg_temp.eq((select string_agg(unit_price || '/' || list_price, ',' order by id) from sale_items where sale_id = (select id from t where k = 'trade')), '8500/8500,3000/3000', 'trade is the normal price for them');
-- everyone else pays the shelf price; a walk-in too
select pg_temp.eq((select total from create_sale((select id from t where k = 'biz'), (select id from t where k = 'owner'), '0c200000-0000-0000-0000-000000000002', 'cash',
  '[{"product_id":"0c100000-0000-0000-0000-000000000001","qty":1}]')), 10000::bigint, 'retail customer');
select pg_temp.eq((select total from create_sale((select id from t where k = 'biz'), (select id from t where k = 'owner'), null, 'cash',
  '[{"product_id":"0c100000-0000-0000-0000-000000000001","qty":1}]')), 10000::bigint, 'walk-in');
-- quotes too
select pg_temp.eq((select total from create_quote((select id from t where k = 'biz'), (select id from t where k = 'owner'), '0c200000-0000-0000-0000-000000000001', null,
  '[{"product_id":"0c100000-0000-0000-0000-000000000001","qty":2}]')), 17000::bigint, 'trade quote');

-- a discount: 4 bags at 90.00 instead of 100.00 → 40.00 given
insert into t select 'disc', (create_sale((select id from t where k = 'biz'), (select id from t where k = 'owner'), null, 'cash',
  '[{"product_id":"0c100000-0000-0000-0000-000000000001","qty":4,"unit_price":9000}]')).id;
select pg_temp.eq((select lines || '/' || amount from discounts_given((select id from t where k = 'biz'), now() - interval '1 day', now() + interval '1 day')), '1/4000', 'discount reported');
-- one bag back: refunded at the discounted price, and the discount report goes down
select create_credit_note((select id from t where k = 'disc'), (select id from t where k = 'owner'),
  (select jsonb_agg(jsonb_build_object('item_id', id, 'qty', 1)) from sale_items where sale_id = (select id from t where k = 'disc')), 'cash', 'not needed');
select pg_temp.eq((select total from sales where credit_for = (select id from t where k = 'disc')), -9000::bigint, 'refund at the price paid');
select pg_temp.eq((select amount from discounts_given((select id from t where k = 'biz'), now() - interval '1 day', now() + interval '1 day')), 3000::bigint, 'discount net of return');

-- prices excluding VAT: the refund includes the VAT
update businesses set vat_registered = true, vat_rate_bp = 1400, prices_include_vat = false where id = (select id from t where k = 'biz');
insert into t select 'excl', (create_sale((select id from t where k = 'biz'), (select id from t where k = 'owner'), null, 'cash',
  '[{"product_id":"0c100000-0000-0000-0000-000000000001","qty":3}]')).id;
select pg_temp.eq((select total || '/' || vat_amount from sales where id = (select id from t where k = 'excl')), '34200/4200', 'VAT added on top');
select create_credit_note((select id from t where k = 'excl'), (select id from t where k = 'owner'),
  (select jsonb_agg(jsonb_build_object('item_id', id, 'qty', 1)) from sale_items where sale_id = (select id from t where k = 'excl')), 'cash', 'one bag back');
select pg_temp.eq((select total || '/' || vat_amount from sales where credit_for = (select id from t where k = 'excl')), '-11400/-1400', 'refund includes VAT');
select create_credit_note((select id from t where k = 'excl'), (select id from t where k = 'owner'),
  (select jsonb_agg(jsonb_build_object('item_id', id, 'qty', 2)) from sale_items where sale_id = (select id from t where k = 'excl')), 'cash', 'rest back');
select pg_temp.eq((select sum(total) || '/' || sum(vat_amount) from sales where id = (select id from t where k = 'excl') or credit_for = (select id from t where k = 'excl')), '0/0', 'all back: zero');

-- signed-in staff can read trade prices (not cost)
set local role authenticated;
set local request.uid = '0c000000-0000-0000-0000-000000000001';
select pg_temp.eq((select trade_price from products where id = '0c100000-0000-0000-0000-000000000001'), 8500::bigint, 'trade price readable');
reset role;
rollback;
\o
\echo '  trade prices and discounts: all assertions passed'
