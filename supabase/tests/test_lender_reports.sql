-- Lender reports: monthly figures in the business's time zone, customers, stock value, owners-only reports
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

insert into auth.users (id, phone) values ('a1000000-0000-0000-0000-000000000001', '26771000401'), ('a1000000-0000-0000-0000-000000000002', '26771000402');
insert into businesses (id, name, plan, status) values ('11000000-0000-0000-0000-00000000000a', 'Lender Shop', 'starter', 'active');
insert into business_users (id, business_id, auth_user_id, name, phone, role) values
  ('21000000-0000-0000-0000-000000000001', '11000000-0000-0000-0000-00000000000a', 'a1000000-0000-0000-0000-000000000001', 'Neo', '+26771000401', 'owner'),
  ('21000000-0000-0000-0000-000000000002', '11000000-0000-0000-0000-00000000000a', 'a1000000-0000-0000-0000-000000000002', 'Kago', '+26771000402', 'manager');
insert into customers (id, business_id, name) values ('31000000-0000-0000-0000-000000000001', '11000000-0000-0000-0000-00000000000a', 'Big Buyer'),
  ('31000000-0000-0000-0000-000000000002', '11000000-0000-0000-0000-00000000000a', 'Small Buyer');
insert into products (id, business_id, name, sell_price, cost_price, track_stock) values ('41000000-0000-0000-0000-000000000001', '11000000-0000-0000-0000-00000000000a', 'Cement', 10000, 7000, true);

-- Sales: 31 Oct 23:30 in Gaborone (UTC+2) is 21:30 UTC → October; 1 Nov 00:30 local is 31 Oct 22:30 UTC → November
insert into sales (business_id, invoice_no, customer_id, payment_method, status, subtotal_excl, vat_amount, total, cost_total, created_at, channel) values
  ('11000000-0000-0000-0000-00000000000a', 'INV-1', '31000000-0000-0000-0000-000000000001', 'cash', 'completed', 10000, 0, 10000, 7000, '2026-10-31T21:30:00Z', 'whatsapp'),
  ('11000000-0000-0000-0000-00000000000a', 'INV-2', '31000000-0000-0000-0000-000000000001', 'orange_money', 'completed', 30000, 0, 30000, 21000, '2026-10-31T22:30:00Z', 'whatsapp'),
  ('11000000-0000-0000-0000-00000000000a', 'INV-3', '31000000-0000-0000-0000-000000000002', 'credit', 'completed', 20000, 0, 20000, 14000, '2026-11-10T10:00:00Z', 'whatsapp'),
  ('11000000-0000-0000-0000-00000000000a', 'INV-4', null, 'card', 'completed', 5000, 0, 5000, 3500, '2026-11-10T11:00:00Z', 'whatsapp'),
  ('11000000-0000-0000-0000-00000000000a', 'INV-5', null, 'cash', 'void', 99900, 0, 99900, 0, '2026-11-11T10:00:00Z', 'whatsapp');
insert into payments (business_id, customer_id, amount, method, receipt_no, created_at) values ('11000000-0000-0000-0000-00000000000a', '31000000-0000-0000-0000-000000000002', 8000, 'cash', 'RCT-1', '2026-11-20T10:00:00Z');
insert into expenses (business_id, expense_no, spent_on, category, description, amount, vat, method) values
  ('11000000-0000-0000-0000-00000000000a', 'EXP-1', '2026-11-01', 'rent', 'Rent', 6000, 0, 'eft'),
  ('11000000-0000-0000-0000-00000000000a', 'EXP-2', '2026-11-02', 'fuel', 'Fuel', 1000, 0, 'cash');
update expenses set voided_at = now() where expense_no = 'EXP-2' and business_id = '11000000-0000-0000-0000-00000000000a';
insert into stock_movements (business_id, product_id, qty, type, unit_cost, created_at) values
  ('11000000-0000-0000-0000-00000000000a', '41000000-0000-0000-0000-000000000001', 10, 'purchase', 7000, '2026-11-05T10:00:00Z'),
  ('11000000-0000-0000-0000-00000000000a', '41000000-0000-0000-0000-000000000001', -3, 'sale', null, '2026-11-06T10:00:00Z');

select pg_temp.eq((select string_agg(to_char(month, 'YYYY-MM') || ':' || invoices || '/' || revenue || '/' || cost || '/' || credit_sales || '/' || traceable_sales || '/' || cash_sales || '/' || payments_received || '/' || expenses || '/' || stock_bought || '/' || trading_days || '/' || customers, ' ' order by month)
  from lender_monthly('11000000-0000-0000-0000-00000000000a', '2026-09-01', '2026-12-01')),
  '2026-09:0/0/0/0/0/0/0/0/0/0/0 2026-10:1/10000/7000/0/0/10000/0/0/0/1/1 2026-11:3/55000/38500/20000/35000/0/8000/6000/70000/2/2',
  'months in local time; void sales and voided expenses left out; empty months included');

select pg_temp.eq((select active || ' ' || repeat || ' ' || walk_in_revenue || ' ' || top1_revenue || ' ' || top5_revenue || ' ' || total_revenue from lender_customers('11000000-0000-0000-0000-00000000000a', '2026-09-01', '2026-12-01')),
  '2 1 5000 40000 60000 65000', 'customers: repeat buyers, walk-ins, the biggest customer');
select pg_temp.eq(stock_value('11000000-0000-0000-0000-00000000000a'), 49000::bigint, 'stock on hand at cost (7 x P70)');

insert into business_reports (business_id, code, period_from, period_to, figures, created_by) values
  ('11000000-0000-0000-0000-00000000000a', 'MK-TEST234567', '2025-12-01', '2026-12-13', '{"revenue": 1}', '21000000-0000-0000-0000-000000000001');

set local role authenticated;
set local request.uid = 'a1000000-0000-0000-0000-000000000002';
select pg_temp.eq((select count(*) from business_reports), 0::bigint, 'managers do not see lender reports');
select pg_temp.fails($$select lender_monthly('11000000-0000-0000-0000-00000000000a', '2026-09-01', '2026-12-01')$$, 'permission denied', 'figures are server-only');
reset role;
set local role authenticated;
set local request.uid = 'a1000000-0000-0000-0000-000000000001';
select pg_temp.eq((select count(*) from business_reports), 1::bigint, 'owners see their reports');
select pg_temp.fails($$update business_reports set revoked_at = now()$$, 'permission denied', 'no direct writes');
reset role;
rollback;
\o
\echo '  lender reports: all assertions passed'
