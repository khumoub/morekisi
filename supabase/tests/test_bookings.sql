-- Services and bookings: overlaps, deposits, completing, releasing unpaid holds, sign-up type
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

insert into auth.users (id, phone) values ('ad000000-0000-0000-0000-000000000001', '26771000101'), ('ad000000-0000-0000-0000-000000000002', '26771000102');
insert into businesses (id, name, plan, status, business_type) values ('1d000000-0000-0000-0000-000000000001', 'Salon', 'starter', 'active', 'services');
insert into business_users (id, business_id, auth_user_id, name, phone, role, bookable) values
  ('2d000000-0000-0000-0000-000000000001', '1d000000-0000-0000-0000-000000000001', 'ad000000-0000-0000-0000-000000000001', 'Neo', '+26771000101', 'owner', true),
  ('2d000000-0000-0000-0000-000000000002', '1d000000-0000-0000-0000-000000000001', 'ad000000-0000-0000-0000-000000000002', 'Kago', '+26771000102', 'staff', false);
insert into customers (id, business_id, name) values ('3d000000-0000-0000-0000-000000000001', '1d000000-0000-0000-0000-000000000001', 'Lesego');
insert into products (id, business_id, name, sell_price, kind, track_stock, duration_minutes, deposit) values
  ('4d000000-0000-0000-0000-000000000001', '1d000000-0000-0000-0000-000000000001', 'Haircut', 8000, 'service', false, 45, 0),
  ('4d000000-0000-0000-0000-000000000002', '1d000000-0000-0000-0000-000000000001', 'Braids', 35000, 'service', false, 180, 10000);
insert into products (id, business_id, name, sell_price, track_stock) values ('4d000000-0000-0000-0000-000000000003', '1d000000-0000-0000-0000-000000000001', 'Shampoo', 9000, false);

select pg_temp.fails($$insert into products (business_id, name, sell_price, kind) values ('1d000000-0000-0000-0000-000000000001', 'x', 1, 'service')$$, 'products_service_fields', 'services need a duration and no stock');
select pg_temp.eq((select count(*) from shop_products('1d000000-0000-0000-0000-000000000001')), 1::bigint, 'services are not in the shop catalogue');

-- Overlaps
create temp table t (k text primary key, id uuid);
grant select, insert on t to authenticated;
insert into t select 'cut', (create_booking('1d000000-0000-0000-0000-000000000001', '3d000000-0000-0000-0000-000000000001', '4d000000-0000-0000-0000-000000000001',
  '2d000000-0000-0000-0000-000000000001', date_trunc('day', now()) + interval '2 days 8 hours')).id;
select pg_temp.eq((select status::text || ' ' || booking_no || ' ' || (ends_at - starts_at)::text from bookings where id = (select id from t where k = 'cut')), 'confirmed BK-00001 00:45:00', 'booked for the service length');
select pg_temp.fails($$select create_booking('1d000000-0000-0000-0000-000000000001', '3d000000-0000-0000-0000-000000000001', '4d000000-0000-0000-0000-000000000001',
  '2d000000-0000-0000-0000-000000000001', date_trunc('day', now()) + interval '2 days 8 hours 30 minutes')$$, 'slot_taken', 'no overlap');
select pg_temp.fails($$insert into bookings (business_id, booking_no, customer_id, service_id, staff_id, starts_at, ends_at, price)
  values ('1d000000-0000-0000-0000-000000000001', 'X', '3d000000-0000-0000-0000-000000000001', '4d000000-0000-0000-0000-000000000001', '2d000000-0000-0000-0000-000000000001',
  date_trunc('day', now()) + interval '2 days 8 hours 10 minutes', date_trunc('day', now()) + interval '2 days 9 hours', 8000)$$, 'bookings_no_overlap', 'the constraint backs it up');
select pg_temp.fails($$select create_booking('1d000000-0000-0000-0000-000000000001', '3d000000-0000-0000-0000-000000000001', '4d000000-0000-0000-0000-000000000001',
  '2d000000-0000-0000-0000-000000000002', date_trunc('day', now()) + interval '3 days')$$, 'does not take bookings', 'only bookable staff');
select pg_temp.fails($$select create_booking('1d000000-0000-0000-0000-000000000001', '3d000000-0000-0000-0000-000000000001', '4d000000-0000-0000-0000-000000000001',
  null, date_trunc('day', now()) + interval '3 days')$$, 'choose who', 'a person is needed when people take bookings');
select pg_temp.fails($$select create_booking('1d000000-0000-0000-0000-000000000001', '3d000000-0000-0000-0000-000000000001', '4d000000-0000-0000-0000-000000000003',
  '2d000000-0000-0000-0000-000000000001', date_trunc('day', now()) + interval '3 days')$$, 'service not found', 'products are not booked');
select pg_temp.fails($$select create_booking('1d000000-0000-0000-0000-000000000001', '3d000000-0000-0000-0000-000000000001', '4d000000-0000-0000-0000-000000000001',
  '2d000000-0000-0000-0000-000000000001', now() - interval '1 hour')$$, 'passed', 'not in the past');

-- Reschedule, cancel frees the slot
select reschedule_booking((select id from t where k = 'cut'), date_trunc('day', now()) + interval '2 days 10 hours');
select pg_temp.eq((select ends_at from bookings where id = (select id from t where k = 'cut')), date_trunc('day', now()) + interval '2 days 10 hours 45 minutes', 'moved, same length');
select create_booking('1d000000-0000-0000-0000-000000000001', '3d000000-0000-0000-0000-000000000001', '4d000000-0000-0000-0000-000000000001',
  '2d000000-0000-0000-0000-000000000001', date_trunc('day', now()) + interval '2 days 8 hours');   -- the old time is free again
select cancel_booking((select id from t where k = 'cut'), 'changed my mind');
select pg_temp.fails($$select cancel_booking((select id from t where k = 'cut'))$$, 'can no longer be changed', 'cancel once');

-- Deposit: pending, paid online → confirmed, completed → sale on account + the rest received
insert into t select 'braids', (create_booking('1d000000-0000-0000-0000-000000000001', '3d000000-0000-0000-0000-000000000001', '4d000000-0000-0000-0000-000000000002',
  '2d000000-0000-0000-0000-000000000001', date_trunc('day', now()) + interval '4 days 8 hours')).id;
select pg_temp.eq((select status::text || ' ' || deposit from bookings where id = (select id from t where k = 'braids')), 'pending 10000', 'held for the deposit');
insert into payment_requests (business_id, ref, kind, target_id, customer_id, amount, description, provider)
values ('1d000000-0000-0000-0000-000000000001', 'PAY-BK1', 'booking', (select id from t where k = 'braids'), '3d000000-0000-0000-0000-000000000001', 10000, 'deposit', 'test');
select apply_online_payment('PAY-BK1', 'orange_money', 'tx1');
select pg_temp.eq((select status::text || ' ' || deposit_paid from bookings where id = (select id from t where k = 'braids')), 'confirmed 10000', 'deposit paid → confirmed');
select pg_temp.eq((select balance from customer_balances where customer_id = '3d000000-0000-0000-0000-000000000001'), -10000::bigint, 'deposit is account credit');
select complete_booking((select id from t where k = 'braids'), '2d000000-0000-0000-0000-000000000001', 'cash');
select pg_temp.eq((select status::text from bookings where id = (select id from t where k = 'braids')), 'completed', 'completed');
select pg_temp.eq((select total || ' ' || payment_method from sales where id = (select sale_id from bookings where id = (select id from t where k = 'braids'))), '35000 credit', 'sale for the full price');
select pg_temp.eq((select balance from customer_balances where customer_id = '3d000000-0000-0000-0000-000000000001'), 0::bigint, 'deposit + cash settle it');
select pg_temp.eq((select sum(amount) from payments where customer_id = '3d000000-0000-0000-0000-000000000001' and method = 'cash'), 25000::numeric, 'the rest in cash');

-- Unpaid holds are released; a late payment re-confirms only if the slot is still free
insert into t select 'late', (create_booking('1d000000-0000-0000-0000-000000000001', '3d000000-0000-0000-0000-000000000001', '4d000000-0000-0000-0000-000000000002',
  '2d000000-0000-0000-0000-000000000001', date_trunc('day', now()) + interval '5 days 8 hours')).id;
update bookings set hold_until = now() - interval '1 minute' where id = (select id from t where k = 'late');
select pg_temp.eq((select count(*) from release_unpaid_bookings()), 1::bigint, 'released');
insert into payment_requests (business_id, ref, kind, target_id, customer_id, amount, description, provider)
values ('1d000000-0000-0000-0000-000000000001', 'PAY-BK2', 'booking', (select id from t where k = 'late'), '3d000000-0000-0000-0000-000000000001', 10000, 'deposit', 'test');
select apply_online_payment('PAY-BK2', 'orange_money', 'tx2');
select pg_temp.eq((select status::text from bookings where id = (select id from t where k = 'late')), 'confirmed', 'late payment, slot still free → back on');

-- An expired hold frees the slot for the next customer straight away
insert into t select 'hold', (create_booking('1d000000-0000-0000-0000-000000000001', '3d000000-0000-0000-0000-000000000001', '4d000000-0000-0000-0000-000000000002',
  '2d000000-0000-0000-0000-000000000001', date_trunc('day', now()) + interval '7 days 8 hours')).id;
update bookings set hold_until = now() - interval '1 minute' where id = (select id from t where k = 'hold');
select create_booking('1d000000-0000-0000-0000-000000000001', '3d000000-0000-0000-0000-000000000001', '4d000000-0000-0000-0000-000000000001',
  '2d000000-0000-0000-0000-000000000001', date_trunc('day', now()) + interval '7 days 9 hours');
select pg_temp.eq((select cancel_reason from bookings where id = (select id from t where k = 'hold')), 'deposit not paid in time', 'released on the next booking');

-- Dashboard bookings skip the deposit
select pg_temp.eq((create_booking('1d000000-0000-0000-0000-000000000001', '3d000000-0000-0000-0000-000000000001', '4d000000-0000-0000-0000-000000000002',
  '2d000000-0000-0000-0000-000000000001', date_trunc('day', now()) + interval '6 days 8 hours', 'dashboard')).status::text, 'confirmed', 'dashboard: confirmed straight away');

-- Browser API: staff read, nobody writes; RPCs are server-only
set local role authenticated;
set local request.uid = 'ad000000-0000-0000-0000-000000000002';
select pg_temp.eq((select count(*) from bookings) > 0, true, 'staff see bookings');
select pg_temp.fails($$update bookings set price = 0$$, 'permission denied', 'no direct writes');
select pg_temp.fails($$select cancel_booking((select id from t where k = 'late'))$$, 'permission denied', 'RPCs are server-only');
reset role;

-- Sign-up with a business type: the owner takes bookings in a services business
insert into auth.users (id, phone) values ('ad000000-0000-0000-0000-000000000009', '26771000109');
set local role authenticated;
set local request.uid = 'ad000000-0000-0000-0000-000000000009';
set local request.jwt.claims = '{"sub":"ad000000-0000-0000-0000-000000000009","phone":"26771000109"}';
insert into t select 'new', create_business('Barber One', 'Thato', 'services');
reset role;
select pg_temp.eq((select business_type from businesses where id = (select id from t where k = 'new')), 'services', 'type saved');
select pg_temp.eq((select bookable from business_users where business_id = (select id from t where k = 'new')), true, 'owner takes bookings');
rollback;
\o
\echo '  services & bookings: all assertions passed'
