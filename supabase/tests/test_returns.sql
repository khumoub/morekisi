-- Returns: partial and full credit notes at the sale's own prices; no more than was sold; stock
-- back unless damaged; VAT in proportion and exact once all is back; refunds by cash reduce the
-- cash-up; refunds to account reduce the balance; counts skip credit notes; voiding rules; loyalty.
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
create temp table t (k text primary key, id uuid);
grant select, insert on t to authenticated;

insert into auth.users (id, phone) values ('0d000000-0000-0000-0000-000000000001', '26771000701');
set local role authenticated;
set local request.uid = '0d000000-0000-0000-0000-000000000001';
set local request.jwt.claims = '{"sub":"0d000000-0000-0000-0000-000000000001","phone":"26771000701"}';
insert into t select 'biz', create_business('Returns Hardware', 'Kitso', 'retail');
reset role;
update businesses set vat_registered = true, vat_rate_bp = 1400, loyalty_enabled = true, loyalty_points_per_10 = 1 where id = (select id from t where k = 'biz');
insert into t select 'owner', id from business_users where business_id = (select id from t where k = 'biz');
insert into products (id, business_id, name, unit, sell_price, cost_price) values
  ('0d100000-0000-0000-0000-000000000001', (select id from t where k = 'biz'), 'Cement', 'bag', 11400, 7000),
  ('0d100000-0000-0000-0000-000000000002', (select id from t where k = 'biz'), 'Paint', 'tin', 22800, 15000);
insert into customers (id, business_id, name) values ('0d200000-0000-0000-0000-000000000001', (select id from t where k = 'biz'), 'Thabo');
select stock_in((select id from t where k = 'biz'), (select id from t where k = 'owner'), '0d100000-0000-0000-0000-000000000001', 20, 7000);
select stock_in((select id from t where k = 'biz'), (select id from t where k = 'owner'), '0d100000-0000-0000-0000-000000000002', 5, 15000);

-- 10 cement + 2 paint, cash, to Thabo: 1140 + 456 = 1596
insert into t select 'sale', (create_sale((select id from t where k = 'biz'), (select id from t where k = 'owner'), '0d200000-0000-0000-0000-000000000001', 'cash',
  '[{"product_id":"0d100000-0000-0000-0000-000000000001","qty":10},{"product_id":"0d100000-0000-0000-0000-000000000002","qty":2}]')).id;
select pg_temp.eq((select total || '/' || vat_amount from sales where id = (select id from t where k = 'sale')), '159600/19600', 'sale');
select pg_temp.eq((select sum(points) from loyalty_ledger where customer_id = '0d200000-0000-0000-0000-000000000001'), 159::bigint, 'points earned');
-- the price goes up after the sale: the return still uses the sale's price
update products set sell_price = 20000 where id = '0d100000-0000-0000-0000-000000000001';

create temp table li as select id, product_id from sale_items where sale_id = (select id from t where k = 'sale');
grant select on li to authenticated;

-- Return 3 cement (restock) and 1 damaged paint, cash back
insert into t select 'cn1', (create_credit_note((select id from t where k = 'sale'), (select id from t where k = 'owner'),
  jsonb_build_array(
    jsonb_build_object('item_id', (select id from li where product_id = '0d100000-0000-0000-0000-000000000001'), 'qty', 3, 'restock', true),
    jsonb_build_object('item_id', (select id from li where product_id = '0d100000-0000-0000-0000-000000000002'), 'qty', 1, 'restock', false)),
  'cash', 'wrong colour, bags not needed')).id;
select pg_temp.eq((select invoice_no || ' ' || kind || ' ' || total || ' ' || vat_amount || ' ' || subtotal_excl || ' ' || cost_total from sales where id = (select id from t where k = 'cn1')),
  'CN-00001 credit_note -57000 -7000 -50000 -36000', 'credit note amounts');
select pg_temp.eq((select string_agg(qty::text, ',' order by id) from sale_items where sale_id = (select id from t where k = 'cn1')), '-3,-1', 'negative quantities');
-- stock: cement back, damaged paint not
select pg_temp.eq((select on_hand from product_stock where product_id = '0d100000-0000-0000-0000-000000000001'), 13::numeric, 'cement restocked');
select pg_temp.eq((select on_hand from product_stock where product_id = '0d100000-0000-0000-0000-000000000002'), 3::numeric, 'damaged paint not restocked');
-- net figures and counts
select pg_temp.eq((select sales_count || ' ' || revenue || ' ' || vat from sales_summary((select id from t where k = 'biz'), now() - interval '1 day', now() + interval '1 day')), '1 102600 12600', 'summary net, one invoice');
select pg_temp.eq((select cash from expected_takings((select id from t where k = 'biz'), (now() at time zone 'Africa/Gaborone')::date)), 102600::bigint, 'cash-up net of refund');
select pg_temp.eq((select invoices || ' ' || revenue || ' ' || trading_days from lender_monthly((select id from t where k = 'biz'), date_trunc('month', (now() at time zone 'Africa/Gaborone')::date)::date, (now() at time zone 'Africa/Gaborone')::date + 1)), '1 102600 1', 'lender net');
select pg_temp.eq((select active || ' ' || repeat from lender_customers((select id from t where k = 'biz'), date_trunc('month', (now() at time zone 'Africa/Gaborone')::date)::date, (now() at time zone 'Africa/Gaborone')::date + 1)), '1 0', 'a return is not a repeat visit');
select pg_temp.eq((select sum(points) from loyalty_ledger where customer_id = '0d200000-0000-0000-0000-000000000001'), 102::bigint, 'points taken back');
select pg_temp.eq(invoice_data((select id from t where k = 'cn1')) ->> 'credit_for', 'INV-00001', 'PDF knows the invoice');
select pg_temp.eq(invoice_data((select id from t where k = 'cn1')) ->> 'kind', 'credit_note', 'PDF is a credit note');
select pg_temp.eq((select (created_by = (select created_by from sales where id = (select id from t where k = 'sale')))::text || ' ' || (issued_by = (select id from t where k = 'owner'))::text
  from sales where id = (select id from t where k = 'cn1')), 'true true', 'seller kept, issuer recorded');

-- Not more than is left; not the same line twice; reason needed; no refund to account without a customer
select pg_temp.fails($$select create_credit_note((select id from t where k = 'sale'), (select id from t where k = 'owner'),
  jsonb_build_array(jsonb_build_object('item_id', (select id from li where product_id = '0d100000-0000-0000-0000-000000000001'), 'qty', 8)), 'cash', 'x')$$, 'only 7 of Cement', 'over-return');
select pg_temp.fails($$select create_credit_note((select id from t where k = 'sale'), (select id from t where k = 'owner'),
  jsonb_build_array(jsonb_build_object('item_id', (select id from li where product_id = '0d100000-0000-0000-0000-000000000001'), 'qty', 1),
                    jsonb_build_object('item_id', (select id from li where product_id = '0d100000-0000-0000-0000-000000000001'), 'qty', 1)), 'cash', 'x')$$, 'listed twice', 'line twice');
select pg_temp.fails($$select create_credit_note((select id from t where k = 'sale'), (select id from t where k = 'owner'),
  jsonb_build_array(jsonb_build_object('item_id', (select id from li limit 1), 'qty', 1)), 'cash', ' ')$$, 'reason', 'reason needed');
select pg_temp.fails($$select create_credit_note((select id from t where k = 'cn1'), (select id from t where k = 'owner'),
  jsonb_build_array(jsonb_build_object('item_id', (select id from li limit 1), 'qty', 1)), 'cash', 'x')$$, 'sale not found', 'credit note of a credit note');
-- voiding
select pg_temp.fails($$select void_sale((select id from t where k = 'sale'), (select id from t where k = 'owner'), 'oops')$$, 'has returns', 'no void after a return');
select pg_temp.fails($$select void_sale((select id from t where k = 'cn1'), (select id from t where k = 'owner'), 'oops')$$, 'can''t be voided', 'no void of a credit note');

-- The rest back, to the account: VAT ends exactly at zero
insert into t select 'cn2', (create_credit_note((select id from t where k = 'sale'), (select id from t where k = 'owner'),
  (select jsonb_agg(jsonb_build_object('item_id', id, 'qty', returnable_qty)) from sale_item_returnable where sale_id = (select id from t where k = 'sale')),
  'credit', 'customer brought everything back')).id;
select pg_temp.eq((select sum(total) || '/' || sum(vat_amount) || '/' || sum(cost_total) from sales where id = (select id from t where k = 'sale') or credit_for = (select id from t where k = 'sale')), '0/0/0', 'all back: nothing left');
select pg_temp.eq((select sum(returnable_qty) from sale_item_returnable where sale_id = (select id from t where k = 'sale')), 0::numeric, 'nothing returnable');
select pg_temp.eq((select balance from customer_balances where customer_id = '0d200000-0000-0000-0000-000000000001'), -102600::bigint, 'credit on the account');
select pg_temp.eq((select count(*) from customer_statement('0d200000-0000-0000-0000-000000000001') where kind = 'credit_note' and credit = 102600), 1::bigint, 'on the statement');
select pg_temp.eq((select sum(points) from loyalty_ledger where customer_id = '0d200000-0000-0000-0000-000000000001'), 0::bigint, 'all points back');

-- A credit sale: refund to the account reduces what is owed; oldest unpaid stays the sale's
insert into t select 'credit', (create_sale((select id from t where k = 'biz'), (select id from t where k = 'owner'), '0d200000-0000-0000-0000-000000000001', 'credit',
  '[{"product_id":"0d100000-0000-0000-0000-000000000002","qty":1}]')).id;
select create_credit_note((select id from t where k = 'credit'), (select id from t where k = 'owner'),
  (select jsonb_agg(jsonb_build_object('item_id', id, 'qty', 1)) from sale_items where sale_id = (select id from t where k = 'credit')), 'credit', 'faulty');
select pg_temp.eq((select balance from customer_balances where customer_id = '0d200000-0000-0000-0000-000000000001'), -102600::bigint, 'credit sale cancelled out');

-- Walk-in sale: no refund to account
insert into t select 'walkin', (create_sale((select id from t where k = 'biz'), (select id from t where k = 'owner'), null, 'cash',
  '[{"product_id":"0d100000-0000-0000-0000-000000000001","qty":1}]')).id;
select pg_temp.fails($$select create_credit_note((select id from t where k = 'walkin'), (select id from t where k = 'owner'),
  (select jsonb_agg(jsonb_build_object('item_id', id, 'qty', 1)) from sale_items where sale_id = (select id from t where k = 'walkin')), 'credit', 'x')$$, 'needs a customer', 'walk-in to account');
-- clients can't issue credit notes or read cost
set local role authenticated;
set local request.uid = '0d000000-0000-0000-0000-000000000001';
select pg_temp.fails($$select create_credit_note((select id from t where k = 'walkin'), null, '[]', 'cash', 'x')$$, 'permission denied', 'server-only');
select pg_temp.eq((select kind::text from sales where id = (select id from t where k = 'cn1')), 'credit_note', 'kind readable');
reset role;
rollback;
\o
\echo '  returns: all assertions passed'
