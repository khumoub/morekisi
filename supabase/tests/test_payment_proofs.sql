-- Proof of payment: what a customer could be paying for, confirming onto the right thing, rejecting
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

insert into auth.users (id, phone) values ('af000000-0000-0000-0000-000000000001', '26771000301'), ('af000000-0000-0000-0000-000000000002', '26771000302');
insert into businesses (id, name, plan, status, business_type) values ('1f000000-0000-0000-0000-000000000001', 'Shop', 'starter', 'active', 'both'),
  ('1f000000-0000-0000-0000-000000000002', 'Other shop', 'starter', 'active', 'retail');
insert into business_users (id, business_id, auth_user_id, name, phone, role) values
  ('2f000000-0000-0000-0000-000000000001', '1f000000-0000-0000-0000-000000000001', 'af000000-0000-0000-0000-000000000001', 'Neo', '+26771000301', 'owner'),
  ('2f000000-0000-0000-0000-000000000002', '1f000000-0000-0000-0000-000000000001', 'af000000-0000-0000-0000-000000000002', 'Kago', '+26771000302', 'staff');
insert into customers (id, business_id, name) values ('3f000000-0000-0000-0000-000000000001', '1f000000-0000-0000-0000-000000000001', 'Lesego'),
  ('3f000000-0000-0000-0000-000000000002', '1f000000-0000-0000-0000-000000000001', 'Someone else');
insert into orders (id, business_id, order_no, customer_id, status, fulfilment, items_total, total) values
  ('5f000000-0000-0000-0000-000000000001', '1f000000-0000-0000-0000-000000000001', 'ORD-00001', '3f000000-0000-0000-0000-000000000001', 'confirmed', 'collection', 35000, 35000),
  ('5f000000-0000-0000-0000-000000000002', '1f000000-0000-0000-0000-000000000001', 'ORD-00002', '3f000000-0000-0000-0000-000000000002', 'confirmed', 'collection', 9000, 9000);
create temp table t (k text primary key, id uuid);
grant select, insert on t to authenticated;
insert into t select 'job', (create_job_card('1f000000-0000-0000-0000-000000000001', null, '3f000000-0000-0000-0000-000000000001', 'Fridge', null, 'Not cold')).id;
insert into job_card_lines (job_id, kind, description, qty, unit_price) values ((select id from t where k = 'job'), 'labour', 'Regas', 1, 60000);
select set_job_status((select id from t where k = 'job'), 'ready');

select pg_temp.eq((select string_agg(kind || ' ' || label || ' ' || due, ', ' order by kind) from payment_targets('3f000000-0000-0000-0000-000000000001')),
  'job JC-00001 Fridge 60000, order ORD-00001 35000', 'what Lesego could be paying for');

insert into receipts (id, business_id, mime_type, data) values ('6f000000-0000-0000-0000-000000000001', '1f000000-0000-0000-0000-000000000001', 'image/png', '\x00');
insert into payment_proofs (id, business_id, customer_id, receipt_id, image_sha256, amount, method, reference, kind, target_id, target_label) values
  ('7f000000-0000-0000-0000-000000000001', '1f000000-0000-0000-0000-000000000001', '3f000000-0000-0000-0000-000000000001', '6f000000-0000-0000-0000-000000000001', 'a', 35000, 'orange_money', 'PP123', 'order', '5f000000-0000-0000-0000-000000000001', 'ORD-00001'),
  ('7f000000-0000-0000-0000-000000000002', '1f000000-0000-0000-0000-000000000001', '3f000000-0000-0000-0000-000000000001', '6f000000-0000-0000-0000-000000000001', 'b', 60000, 'eft', null, 'job', (select id from t where k = 'job'), 'JC-00001'),
  ('7f000000-0000-0000-0000-000000000003', '1f000000-0000-0000-0000-000000000001', '3f000000-0000-0000-0000-000000000001', '6f000000-0000-0000-0000-000000000001', 'c', 1000, null, null, null, null, null);

-- someone else's order can't be paid with Lesego's proof
select pg_temp.fails($$select confirm_payment_proof('7f000000-0000-0000-0000-000000000001', '2f000000-0000-0000-0000-000000000001', 9000, 'orange_money', 'order', '5f000000-0000-0000-0000-000000000002')$$, 'not open for this customer', 'only their own order');
select pg_temp.fails($$select confirm_payment_proof('7f000000-0000-0000-0000-000000000001', '2f000000-0000-0000-0000-000000000001', 35000, 'credit', 'order', '5f000000-0000-0000-0000-000000000001')$$, 'how the money was paid', 'a real payment method');

select confirm_payment_proof('7f000000-0000-0000-0000-000000000001', '2f000000-0000-0000-0000-000000000001', 35000, 'orange_money', 'order', '5f000000-0000-0000-0000-000000000001');
select pg_temp.eq((select paid_online from orders where id = '5f000000-0000-0000-0000-000000000001'), true, 'order marked paid');
select pg_temp.eq((select status::text || ' ' || (payment_ref like 'POP-%')::text from payment_proofs where id = '7f000000-0000-0000-0000-000000000001'), 'confirmed true', 'proof confirmed with its payment');
select pg_temp.eq((select provider || ' ' || provider_ref || ' ' || status from payment_requests where ref = (select payment_ref from payment_proofs where id = '7f000000-0000-0000-0000-000000000001')), 'proof PP123 paid', 'recorded like an online payment');
select pg_temp.eq((select balance from customer_balances where customer_id = '3f000000-0000-0000-0000-000000000001'), -35000::bigint, 'money on the account until the order is completed');
select pg_temp.fails($$select confirm_payment_proof('7f000000-0000-0000-0000-000000000001', null, 35000, 'orange_money', 'order', '5f000000-0000-0000-0000-000000000001')$$, 'already been confirmed', 'confirm once');

select confirm_payment_proof('7f000000-0000-0000-0000-000000000002', '2f000000-0000-0000-0000-000000000001', 60000, 'eft', 'job', (select id from t where k = 'job'));
select pg_temp.eq((select paid from job_cards where id = (select id from t where k = 'job')), 60000::bigint, 'job paid');
select pg_temp.eq((select count(*) from payment_targets('3f000000-0000-0000-0000-000000000001')), 0::bigint, 'nothing left to pay (credit on account)');

select reject_payment_proof('7f000000-0000-0000-0000-000000000003', '2f000000-0000-0000-0000-000000000001', 'not in our account');
select pg_temp.eq((select status::text || ' ' || reject_reason from payment_proofs where id = '7f000000-0000-0000-0000-000000000003'), 'rejected not in our account', 'rejected');
select pg_temp.fails($$select reject_payment_proof('7f000000-0000-0000-0000-000000000003', null, 'x')$$, 'already been checked', 'reject once');

-- Browser API: staff read, nobody writes; RPCs are server-only
set local role authenticated;
set local request.uid = 'af000000-0000-0000-0000-000000000002';
select pg_temp.eq((select count(*) from payment_proofs), 3::bigint, 'staff see proofs');
select pg_temp.fails($$update payment_proofs set status = 'confirmed'$$, 'permission denied', 'no direct writes');
select pg_temp.fails($$select payment_targets('3f000000-0000-0000-0000-000000000001')$$, 'permission denied', 'RPCs are server-only');
reset role;
rollback;
\o
\echo '  payment proofs: all assertions passed'
