-- Offline till: a sale sent twice is recorded once; a sale made offline keeps the time it was made
-- (sale and stock movement), so it lands on the right day's cash-up; a clock running ahead counts
-- as now; very old sales are refused; only the server can call it.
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

insert into auth.users (id, phone) values ('0f000000-0000-0000-0000-000000000001', '26771000901');
set local role authenticated;
set local request.uid = '0f000000-0000-0000-0000-000000000001';
set local request.jwt.claims = '{"sub":"0f000000-0000-0000-0000-000000000001","phone":"26771000901"}';
insert into t select 'biz', create_business('Power Cut Spaza', 'Kago', 'retail');
-- clients can't call it: only the server action, after checking the user
select pg_temp.fails($$select * from create_sale_once((select id from t where k = 'biz'), (select id from t where k = 'owner'), null, 'cash',
  '[]'::jsonb, gen_random_uuid())$$, 'permission denied', 'server-only');
reset role;

insert into t select 'owner', id from business_users where business_id = (select id from t where k = 'biz');
insert into products (id, business_id, name, unit, sell_price) values ('0f100000-0000-0000-0000-000000000001', (select id from t where k = 'biz'), 'Bread', 'loaf', 1200);

-- Sent twice: one sale, one stock movement
insert into t select 'first', (s).id from create_sale_once((select id from t where k = 'biz'), (select id from t where k = 'owner'), null, 'cash',
  '[{"product_id":"0f100000-0000-0000-0000-000000000001","qty":2}]', '0f200000-0000-4000-8000-000000000001') as r(s, already);
select pg_temp.eq((select already from create_sale_once((select id from t where k = 'biz'), (select id from t where k = 'owner'), null, 'cash',
  '[{"product_id":"0f100000-0000-0000-0000-000000000001","qty":2}]', '0f200000-0000-4000-8000-000000000001')), true, 'second send is recognised');
select pg_temp.eq((select (sale).id from create_sale_once((select id from t where k = 'biz'), (select id from t where k = 'owner'), null, 'cash',
  '[{"product_id":"0f100000-0000-0000-0000-000000000001","qty":2}]', '0f200000-0000-4000-8000-000000000001')), (select id from t where k = 'first'), 'same sale returned');
select pg_temp.eq((select count(*) from sales where business_id = (select id from t where k = 'biz')), 1::bigint, 'recorded once');
select pg_temp.eq((select sum(qty) from stock_movements where product_id = '0f100000-0000-0000-0000-000000000001'), -2::numeric, 'stock taken once');
select pg_temp.eq((select created_at from sales where id = (select id from t where k = 'first')), now(), 'a sale sent straight away is timed now');

-- Made offline yesterday evening, sent this morning: yesterday's cash-up
insert into t select 'late', (s).id from create_sale_once((select id from t where k = 'biz'), (select id from t where k = 'owner'), null, 'cash',
  '[{"product_id":"0f100000-0000-0000-0000-000000000001","qty":1}]', '0f200000-0000-4000-8000-000000000002', now() - interval '1 day') as r(s, already);
select pg_temp.eq((select created_at from sales where id = (select id from t where k = 'late')), now() - interval '1 day', 'sale keeps its time');
select pg_temp.eq((select created_at from stock_movements where sale_id = (select id from t where k = 'late')), now() - interval '1 day', 'stock movement keeps its time');
select pg_temp.eq((select cash from expected_takings((select id from t where k = 'biz'), ((now() - interval '1 day') at time zone 'Africa/Gaborone')::date)), 1200::bigint, 'on yesterday''s cash-up');
select pg_temp.eq((select cash from expected_takings((select id from t where k = 'biz'), (now() at time zone 'Africa/Gaborone')::date)), 2400::bigint, 'not on today''s');

-- A phone clock running ahead: now
insert into t select 'ahead', (s).id from create_sale_once((select id from t where k = 'biz'), (select id from t where k = 'owner'), null, 'cash',
  '[{"product_id":"0f100000-0000-0000-0000-000000000001","qty":1}]', '0f200000-0000-4000-8000-000000000003', now() + interval '3 hours') as r(s, already);
select pg_temp.eq((select created_at from sales where id = (select id from t where k = 'ahead')), now(), 'future time becomes now');

-- Too old to backdate quietly
select pg_temp.fails($$select * from create_sale_once((select id from t where k = 'biz'), (select id from t where k = 'owner'), null, 'cash',
  '[{"product_id":"0f100000-0000-0000-0000-000000000001","qty":1}]', '0f200000-0000-4000-8000-000000000004', now() - interval '31 days')$$, 'more than 30 days old', 'old sale refused');
select pg_temp.fails($$select * from create_sale_once((select id from t where k = 'biz'), (select id from t where k = 'owner'), null, 'cash',
  '[{"product_id":"0f100000-0000-0000-0000-000000000001","qty":1}]', null)$$, 'missing sale reference', 'reference needed');

-- The same reference in another business is a different sale
insert into auth.users (id, phone) values ('0f000000-0000-0000-0000-000000000002', '26771000902');
set local role authenticated;
set local request.uid = '0f000000-0000-0000-0000-000000000002';
set local request.jwt.claims = '{"sub":"0f000000-0000-0000-0000-000000000002","phone":"26771000902"}';
insert into t select 'biz2', create_business('Other Shop', 'Mpho', 'retail');
reset role;
insert into t select 'owner2', id from business_users where business_id = (select id from t where k = 'biz2');
insert into products (id, business_id, name, unit, sell_price) values ('0f100000-0000-0000-0000-000000000002', (select id from t where k = 'biz2'), 'Milk', 'each', 900);
select pg_temp.eq((select already from create_sale_once((select id from t where k = 'biz2'), (select id from t where k = 'owner2'), null, 'cash',
  '[{"product_id":"0f100000-0000-0000-0000-000000000002","qty":1}]', '0f200000-0000-4000-8000-000000000001')), false, 'per business');
rollback;
\o
\echo '  offline sales: all assertions passed'
