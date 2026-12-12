-- Job cards: intake, quote, approval, parts out of stock on collection, paying online first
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

insert into auth.users (id, phone) values ('ae000000-0000-0000-0000-000000000001', '26771000201'), ('ae000000-0000-0000-0000-000000000002', '26771000202');
insert into businesses (id, name, plan, status, business_type) values ('1e000000-0000-0000-0000-000000000001', 'Garage', 'starter', 'active', 'both');
insert into business_users (id, business_id, auth_user_id, name, phone, role) values
  ('2e000000-0000-0000-0000-000000000001', '1e000000-0000-0000-0000-000000000001', 'ae000000-0000-0000-0000-000000000001', 'Neo', '+26771000201', 'owner'),
  ('2e000000-0000-0000-0000-000000000002', '1e000000-0000-0000-0000-000000000001', 'ae000000-0000-0000-0000-000000000002', 'Kago', '+26771000202', 'staff');
insert into customers (id, business_id, name) values ('3e000000-0000-0000-0000-000000000001', '1e000000-0000-0000-0000-000000000001', 'Lesego');
insert into products (id, business_id, name, sell_price, track_stock) values ('4e000000-0000-0000-0000-000000000001', '1e000000-0000-0000-0000-000000000001', 'Brake pads', 45000, true);
insert into stock_movements (business_id, product_id, qty, type, unit_cost) values ('1e000000-0000-0000-0000-000000000001', '4e000000-0000-0000-0000-000000000001', 5, 'opening', 30000);

create temp table t (k text primary key, id uuid);
grant select, insert on t to authenticated;
insert into t select 'job', (create_job_card('1e000000-0000-0000-0000-000000000001', '2e000000-0000-0000-0000-000000000001', '3e000000-0000-0000-0000-000000000001',
  'Toyota Corolla 2012', 'B 123 ABC', 'Squeaks when braking', current_date + 2, '2e000000-0000-0000-0000-000000000002')).id;
select pg_temp.eq((select job_no || ' ' || status from job_cards where id = (select id from t where k = 'job')), 'JC-00001 received', 'job card numbered');
select pg_temp.fails($$select create_job_card('1e000000-0000-0000-0000-000000000001', null, '3e000000-0000-0000-0000-000000000001', ' ', null, null)$$, 'what the item is', 'item needed');
select pg_temp.fails($$select set_job_status((select id from t where k = 'job'), 'quoted')$$, 'add parts or labour', 'no empty quote');

insert into job_card_lines (job_id, kind, product_id, description, qty, unit_price) values
  ((select id from t where k = 'job'), 'part', '4e000000-0000-0000-0000-000000000001', 'Brake pads', 2, 45000),
  ((select id from t where k = 'job'), 'labour', null, 'Fit front pads', 1, 30000);
select pg_temp.eq(job_total((select id from t where k = 'job')), 120000::bigint, 'total');
select set_job_status((select id from t where k = 'job'), 'quoted');
select pg_temp.fails($$select set_job_status((select id from t where k = 'job'), 'ready')$$, 'can''t be marked', 'not ready before approval');
select respond_job_quote((select id from t where k = 'job'), true);
select pg_temp.fails($$select respond_job_quote((select id from t where k = 'job'), false)$$, 'already been answered', 'answer once');
select pg_temp.eq((select status::text from job_cards where id = (select id from t where k = 'job')), 'approved', 'approved');
select set_job_status((select id from t where k = 'job'), 'in_progress');
select set_job_status((select id from t where k = 'job'), 'ready');

-- Part paid online before collection
insert into payment_requests (business_id, ref, kind, target_id, customer_id, amount, description, provider)
values ('1e000000-0000-0000-0000-000000000001', 'PAY-JC1', 'job', (select id from t where k = 'job'), '3e000000-0000-0000-0000-000000000001', 50000, 'job', 'test');
select apply_online_payment('PAY-JC1', 'orange_money', 'tx1');
select pg_temp.eq((select paid from job_cards where id = (select id from t where k = 'job')), 50000::bigint, 'paid online');

select collect_job((select id from t where k = 'job'), '2e000000-0000-0000-0000-000000000001', 'cash');
select pg_temp.eq((select status::text from job_cards where id = (select id from t where k = 'job')), 'collected', 'collected');
select pg_temp.eq((select total || ' ' || payment_method from sales where id = (select sale_id from job_cards where id = (select id from t where k = 'job'))), '120000 credit', 'one invoice for parts and labour');
select pg_temp.eq((select string_agg(coalesce(description, ''), ',' order by line_total) from sale_items where sale_id = (select sale_id from job_cards where id = (select id from t where k = 'job'))), 'Fit front pads,Brake pads', 'line descriptions kept');
select pg_temp.eq((select on_hand from product_stock where product_id = '4e000000-0000-0000-0000-000000000001'), 3::numeric, 'parts came out of stock');
select pg_temp.eq((select balance from customer_balances where customer_id = '3e000000-0000-0000-0000-000000000001'), 0::bigint, 'online + cash settle it');
select pg_temp.fails($$select collect_job((select id from t where k = 'job'), null, 'cash')$$, 'already collected', 'collect once');

-- Declined and cancelled jobs
insert into t select 'no', (create_job_card('1e000000-0000-0000-0000-000000000001', null, '3e000000-0000-0000-0000-000000000001', 'Samsung A14', null, 'Cracked screen')).id;
insert into job_card_lines (job_id, kind, description, qty, unit_price) values ((select id from t where k = 'no'), 'labour', 'Screen', 1, 90000);
select set_job_status((select id from t where k = 'no'), 'quoted');
select respond_job_quote((select id from t where k = 'no'), false);
select pg_temp.eq((select status::text from job_cards where id = (select id from t where k = 'no')), 'declined', 'declined');
select pg_temp.fails($$select collect_job((select id from t where k = 'no'), null, 'cash')$$, 'already declined', 'no invoice for a declined job');
select set_job_status((select id from t where k = 'no'), 'cancelled');

-- Browser API: staff read, nobody writes; RPCs are server-only
set local role authenticated;
set local request.uid = 'ae000000-0000-0000-0000-000000000002';
select pg_temp.eq((select count(*) from job_cards), 2::bigint, 'staff see jobs');
select pg_temp.eq((select count(*) from job_card_lines), 3::bigint, 'and their lines');
select pg_temp.fails($$update job_cards set paid = 0$$, 'permission denied', 'no direct writes');
select pg_temp.fails($$select set_job_status((select id from t where k = 'no'), 'ready')$$, 'permission denied', 'RPCs are server-only');
reset role;
rollback;
\o
\echo '  job cards: all assertions passed'
