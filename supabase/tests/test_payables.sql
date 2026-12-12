-- Supplier accounts: bills (typed in or from a purchase order, due by the supplier's terms),
-- payments against one bill or oldest first, credit with a supplier used on the next bill,
-- cancelling, the cash-up, and server-only access.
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

insert into auth.users (id, phone) values ('0e000000-0000-0000-0000-000000000001', '26771000801');
set local role authenticated;
set local request.uid = '0e000000-0000-0000-0000-000000000001';
set local request.jwt.claims = '{"sub":"0e000000-0000-0000-0000-000000000001","phone":"26771000801"}';
insert into t select 'biz', create_business('Builders Corner', 'Lesego', 'retail');
insert into suppliers (business_id, name) values ((select id from t where k = 'biz'), 'Cement Co');
-- bills and supplier payments carry costs: not readable or writable from the browser
select pg_temp.fails($$select * from supplier_bills$$, 'permission denied', 'bills server-only');
select pg_temp.fails($$select * from supplier_balances$$, 'permission denied', 'balances server-only');
select pg_temp.fails($$select record_supplier_bill((select id from t where k = 'biz'), null, (select id from suppliers where name = 'Cement Co'), 1000, current_date)$$, 'permission denied', 'rpc server-only');
reset role;

insert into t select 'owner', id from business_users where business_id = (select id from t where k = 'biz');
insert into t select 'sup', id from suppliers where name = 'Cement Co' and business_id = (select id from t where k = 'biz');
update suppliers set payment_terms_days = 14 where id = (select id from t where k = 'sup');

-- A typed-in bill: due by the supplier's terms
insert into t select 'b1', (record_supplier_bill((select id from t where k = 'biz'), (select id from t where k = 'owner'), (select id from t where k = 'sup'),
  500000, current_date - 20, null, 'CC-881')).id;
select pg_temp.eq((select due_date from supplier_bills where id = (select id from t where k = 'b1')), current_date - 6, '14-day terms');
select pg_temp.fails($$select record_supplier_bill((select id from t where k = 'biz'), (select id from t where k = 'owner'), (select id from t where k = 'sup'), 500000, current_date, null, 'cc-881')$$, 'supplier_bills_no', 'same invoice twice');
select pg_temp.fails($$select record_supplier_bill((select id from t where k = 'biz'), (select id from t where k = 'owner'), (select id from t where k = 'sup'), 0, current_date)$$, 'amount', 'amount needed');
select pg_temp.fails($$select record_supplier_bill((select id from t where k = 'biz'), (select id from t where k = 'owner'), (select id from t where k = 'sup'), 100, current_date, current_date - 1)$$, 'before the bill date', 'due before bill');
select pg_temp.fails($$select record_supplier_bill((select id from t where k = 'biz'), (select id from t where k = 'owner'), (select id from t where k = 'sup'), 100, current_date + 5)$$, 'future', 'future bill');

-- A bill from a received purchase order: the value received
insert into products (id, business_id, name, unit, sell_price, cost_price) values ('0e100000-0000-0000-0000-000000000001', (select id from t where k = 'biz'), 'Cement', 'bag', 9500, 7000);
insert into t select 'po', (create_purchase_order((select id from t where k = 'biz'), (select id from t where k = 'owner'), (select id from t where k = 'sup'),
  '[{"product_id":"0e100000-0000-0000-0000-000000000001","qty":10,"unit_cost":7000}]')).id;
select receive_purchase_order((select id from t where k = 'po'), (select id from t where k = 'owner'),
  jsonb_build_object((select id from purchase_order_items where po_id = (select id from t where k = 'po'))::text, 8));
insert into t select 'b2', (record_supplier_bill((select id from t where k = 'biz'), (select id from t where k = 'owner'), (select id from t where k = 'sup'),
  null, current_date, current_date + 30, null, (select id from t where k = 'po'))).id;
select pg_temp.eq((select amount from supplier_bills where id = (select id from t where k = 'b2')), 56000::bigint, 'bill for 8 bags received');
select pg_temp.fails($$select record_supplier_bill((select id from t where k = 'biz'), (select id from t where k = 'owner'), (select id from t where k = 'sup'), null, current_date, null, null, (select id from t where k = 'po'))$$, 'supplier_bills_po', 'one bill per purchase order');
select pg_temp.eq((select balance from supplier_balances where supplier_id = (select id from t where k = 'sup')), 556000::bigint, 'owed 5560');

-- Pay one bill: not more than it owes
select pg_temp.fails($$select pay_supplier((select id from t where k = 'biz'), (select id from t where k = 'owner'), (select id from t where k = 'sup'), 60000, 'cash', current_date, null, (select id from t where k = 'b2'))$$, 'more than', 'overpay one bill');
select pg_temp.fails($$select pay_supplier((select id from t where k = 'biz'), (select id from t where k = 'owner'), (select id from t where k = 'sup'), 100, 'credit', current_date)$$, 'how the supplier was paid', 'not on account');
select pay_supplier((select id from t where k = 'biz'), (select id from t where k = 'owner'), (select id from t where k = 'sup'), 20000, 'cash', current_date, 'till', (select id from t where k = 'b2'));
select pg_temp.eq((select outstanding from supplier_bill_balances where id = (select id from t where k = 'b2')), 36000::bigint, 'part paid');
-- cash paid to a supplier comes out of today's expected cash
select pg_temp.eq((select cash from expected_takings((select id from t where k = 'biz'), (now() at time zone 'Africa/Gaborone')::date)), -20000::bigint, 'cash-up expects less');

-- Pay the supplier 6000: oldest bill (CC-881, 5000) first, then 1000 on the PO bill
insert into t select 'batch', (select batch_id from pay_supplier((select id from t where k = 'biz'), (select id from t where k = 'owner'), (select id from t where k = 'sup'), 600000, 'eft', current_date, 'FNB 4411') limit 1);
select pg_temp.eq((select outstanding from supplier_bill_balances where id = (select id from t where k = 'b1')), 0::bigint, 'oldest paid off');
select pg_temp.eq((select outstanding from supplier_bill_balances where id = (select id from t where k = 'b2')), 0::bigint, 'PO bill paid off');
select pg_temp.eq((select balance from supplier_balances where supplier_id = (select id from t where k = 'sup')), -64000::bigint, '640 credit with the supplier');
select pg_temp.eq((select count(*) from supplier_payments where batch_id = (select id from t where k = 'batch')), 3::bigint, 'split over two bills plus credit');

-- The next bill uses the credit first
insert into t select 'b3', (record_supplier_bill((select id from t where k = 'biz'), (select id from t where k = 'owner'), (select id from t where k = 'sup'),
  100000, current_date, null, 'CC-990')).id;
select pg_temp.eq((select paid || '/' || outstanding from supplier_bill_balances where id = (select id from t where k = 'b3')), '64000/36000', 'credit used on the new bill');
select pg_temp.eq((select count(*) from supplier_payments where supplier_id = (select id from t where k = 'sup') and bill_id is null and voided_at is null), 0::bigint, 'no credit left');
select pg_temp.eq((select balance from supplier_balances where supplier_id = (select id from t where k = 'sup')), 36000::bigint, 'owed 360');

-- Cancelling: a bill with payments can't be cancelled; cancelling the payment (all its parts) can
select pg_temp.fails($$select void_supplier_bill((select id from t where k = 'biz'), (select id from t where k = 'owner'), (select id from t where k = 'b1'))$$, 'payments on this bill first', 'bill with payments');
select void_supplier_payment((select id from t where k = 'biz'), (select id from t where k = 'owner'), (select id from t where k = 'batch'));
select pg_temp.eq((select outstanding from supplier_bill_balances where id = (select id from t where k = 'b1')), 500000::bigint, 'bill open again');
select void_supplier_bill((select id from t where k = 'biz'), (select id from t where k = 'owner'), (select id from t where k = 'b1'));
select pg_temp.eq((select count(*) from supplier_bill_balances where id = (select id from t where k = 'b1')), 0::bigint, 'cancelled bill gone');
-- the invoice number can be used again once cancelled
select record_supplier_bill((select id from t where k = 'biz'), (select id from t where k = 'owner'), (select id from t where k = 'sup'), 500000, current_date, null, 'CC-881');

-- Another business can't use this supplier or its bills
insert into auth.users (id, phone) values ('0e000000-0000-0000-0000-000000000002', '26771000802');
set local role authenticated;
set local request.uid = '0e000000-0000-0000-0000-000000000002';
set local request.jwt.claims = '{"sub":"0e000000-0000-0000-0000-000000000002","phone":"26771000802"}';
insert into t select 'biz2', create_business('Other', 'Mpho', 'retail');
reset role;
select pg_temp.fails($$select record_supplier_bill((select id from t where k = 'biz2'), null, (select id from t where k = 'sup'), 100, current_date)$$, 'supplier not found', 'other business supplier');
select pg_temp.fails($$select pay_supplier((select id from t where k = 'biz2'), null, (select id from t where k = 'sup'), 100, 'cash', current_date)$$, 'supplier not found', 'other business pay');
select pg_temp.fails($$select void_supplier_bill((select id from t where k = 'biz2'), null, (select id from t where k = 'b3'))$$, 'bill not found', 'other business void');
rollback;
\o
\echo '  payables: all assertions passed'
