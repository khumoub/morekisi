-- Country packs: a new business gets its country's time zone and VAT rate; the country can only
-- change before money is recorded (and only through set_business_country); mobile money from other
-- countries counts as mobile money in the cash-up and as traceable in lender reports; documents
-- carry the country for the currency.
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

-- Sign-up in Kenya
insert into auth.users (id, phone) values ('ac000000-0000-0000-0000-000000000001', '254712000001');
set local role authenticated;
set local request.uid = 'ac000000-0000-0000-0000-000000000001';
set local request.jwt.claims = '{"sub":"ac000000-0000-0000-0000-000000000001","phone":"254712000001"}';
insert into t select 'ke', create_business('Mama Mboga Stores', 'Wanjiru', 'retail', 'KE');
select pg_temp.fails($$select create_business('Nowhere', 'X', 'retail', 'XX')$$, 'choose your country', 'unknown country');
-- owners can't change the country (and so the currency) by editing the row
select pg_temp.fails($$update businesses set country = 'ZA' where id = (select id from t where k = 'ke')$$, 'change the country in Settings', 'no direct country change');
select pg_temp.fails($$select set_business_country((select id from t where k = 'ke'), 'ZA')$$, 'permission denied', 'server-only');
reset role;

select pg_temp.eq((select country || ' ' || timezone || ' ' || vat_rate_bp from businesses where id = (select id from t where k = 'ke')), 'KE Africa/Nairobi 1600', 'Kenya defaults');
-- the old three-argument sign-up still means Botswana
select pg_temp.eq((select column_default from information_schema.columns where table_name = 'businesses' and column_name = 'country'), '''BW''::text', 'Botswana by default');

-- Changing country before trading: time zone and VAT follow
select set_business_country((select id from t where k = 'ke'), 'ZA');
select pg_temp.eq((select country || ' ' || timezone || ' ' || vat_rate_bp from businesses where id = (select id from t where k = 'ke')), 'ZA Africa/Johannesburg 1500', 'moved to South Africa');
select set_business_country((select id from t where k = 'ke'), 'KE');

-- Once money is recorded, the country is fixed
insert into t select 'owner', id from business_users where business_id = (select id from t where k = 'ke');
insert into customers (id, business_id, name, wa_id) values ('3c000000-0000-0000-0000-000000000001', (select id from t where k = 'ke'), 'Otieno', '254712000011');
select record_payment((select id from t where k = 'ke'), (select id from t where k = 'owner'), '3c000000-0000-0000-0000-000000000001', 150000, 'mpesa', 'SLK4H7Q2XB');
select record_expense((select id from t where k = 'ke'), (select id from t where k = 'owner'), (now() at time zone 'Africa/Nairobi')::date, 'transport', 'Boda boda', null, 20000, 0, 'airtel_money');
select pg_temp.fails($$select set_business_country((select id from t where k = 'ke'), 'ZA')$$, 'can''t be changed once', 'fixed after money');

-- M-Pesa in, Airtel Money out: both are mobile money in the cash-up
select pg_temp.eq((select mobile from expected_takings((select id from t where k = 'ke'), (now() at time zone 'Africa/Nairobi')::date)), 130000::bigint, 'mobile money in the cash-up');

-- A proof of payment can be M-Pesa, and be confirmed as EcoCash
insert into receipts (id, business_id, uploaded_by, mime_type, data)
values ('5c000000-0000-0000-0000-000000000001', (select id from t where k = 'ke'), (select id from t where k = 'owner'), 'image/png', '\x00');
insert into payment_proofs (business_id, customer_id, receipt_id, image_sha256, method)
values ((select id from t where k = 'ke'), '3c000000-0000-0000-0000-000000000001', '5c000000-0000-0000-0000-000000000001', repeat('a', 64), 'mpesa');
select pg_temp.fails($$insert into payment_proofs (business_id, customer_id, receipt_id, image_sha256, method)
  values ((select id from t where k = 'ke'), '3c000000-0000-0000-0000-000000000001', '5c000000-0000-0000-0000-000000000001', repeat('b', 64), 'credit')$$, 'check', 'credit is not a proof method');
select pg_temp.eq((select (confirm_payment_proof(id, (select id from t where k = 'owner'), 50000, 'ecocash', 'balance', null)).status::text from payment_proofs where image_sha256 = repeat('a', 64)), 'confirmed', 'confirm with EcoCash');

-- An M-Pesa sale is traceable for a lender, and its invoice carries the country
insert into products (id, business_id, name, unit, sell_price) values ('4c000000-0000-0000-0000-000000000001', (select id from t where k = 'ke'), 'Sukuma wiki', 'bunch', 5000);
insert into t select 'sale', (create_sale((select id from t where k = 'ke'), (select id from t where k = 'owner'), null, 'mpesa',
  '[{"product_id":"4c000000-0000-0000-0000-000000000001","qty":3}]'::jsonb)).id;
select pg_temp.eq(invoice_data((select id from t where k = 'sale')) -> 'business' ->> 'country', 'KE', 'invoice knows the country');
select pg_temp.eq((select sum(traceable_sales) from lender_monthly((select id from t where k = 'ke'), date_trunc('month', (now() at time zone 'Africa/Nairobi')::date)::date, ((now() at time zone 'Africa/Nairobi')::date + 1))), 15000::numeric, 'M-Pesa is traceable');
rollback;
\o
\echo '  countries: all assertions passed'
