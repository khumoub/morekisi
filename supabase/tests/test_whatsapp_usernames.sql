-- WhatsApp usernames: user-id changes, staff link codes, and keeping codes secret
\o /dev/null
begin;
create function pg_temp.eq(actual anyelement, expected anyelement, label text) returns void
language plpgsql as $$ begin if actual is distinct from expected then raise exception 'FAIL %: expected %, got %', label, expected, actual; end if; end $$;

insert into auth.users (id, phone) values ('a1000000-0000-0000-0000-000000000001', '26771000081');
insert into businesses (id, name) values ('17000000-0000-0000-0000-000000000001', 'Shop');
insert into business_users (id, business_id, auth_user_id, name, phone, role, wa_user_id) values
  ('27000000-0000-0000-0000-000000000001', '17000000-0000-0000-0000-000000000001', 'a1000000-0000-0000-0000-000000000001', 'Kago', '+26771000081', 'staff', 'BW.kago'),
  ('27000000-0000-0000-0000-000000000002', '17000000-0000-0000-0000-000000000001', null, 'Neo', '+26771000082', 'owner', null);
insert into customers (id, business_id, name, phone, wa_id, wa_user_id) values
  ('37000000-0000-0000-0000-000000000001', '17000000-0000-0000-0000-000000000001', 'Tumelo', '+26772000001', '26772000001', 'BW.tumelo'),
  ('37000000-0000-0000-0000-000000000002', '17000000-0000-0000-0000-000000000001', 'Hidden', null, 'BW.hidden', 'BW.hidden');
insert into conversations (business_id, wa_id, wa_user_id, customer_id) values
  ('17000000-0000-0000-0000-000000000001', 'BW.hidden', 'BW.hidden', '37000000-0000-0000-0000-000000000002');

do $$
declare biz uuid := '17000000-0000-0000-0000-000000000001'; n integer;
begin
  -- re-issued id, no phone: everything follows the id; the address follows when it was the id
  n := change_wa_user_id(biz, 'BW.hidden', 'BW.hidden2');
  perform pg_temp.eq(n, 2, 'customer + conversation moved');
  perform pg_temp.eq((select wa_id from customers where name = 'Hidden'), 'BW.hidden2', 'address follows the id');
  perform pg_temp.eq((select wa_id from conversations where customer_id = '37000000-0000-0000-0000-000000000002'), 'BW.hidden2', 'conversation address');

  -- changed number: the customer's phone and address move to the new number
  perform change_wa_user_id(biz, 'BW.tumelo', 'BW.tumelo2', '26772000099');
  perform pg_temp.eq((select wa_id || ' ' || phone || ' ' || wa_user_id from customers where name = 'Tumelo'), '26772000099 +26772000099 BW.tumelo2', 'new number');
  -- ...unless another customer already has that number
  perform change_wa_user_id(biz, 'BW.tumelo2', 'BW.tumelo3', '26772000099');
  perform change_wa_user_id(biz, 'BW.hidden2', 'BW.hidden3', '26772000099');
  perform pg_temp.eq((select wa_id from customers where name = 'Hidden'), 'BW.hidden3', 'no clash with another customer');

  -- staff keep their registered phone; only the id follows
  perform change_wa_user_id(biz, 'BW.kago', 'BW.kago2', '26771999999');
  perform pg_temp.eq((select phone || ' ' || wa_user_id from business_users where name = 'Kago'), '+26771000081 BW.kago2', 'staff phone unchanged');

  -- link codes: single use, expire, never steal another person's id
  update business_users set link_code = '482913', link_code_expires_at = now() + interval '1 day' where name = 'Neo';
  perform pg_temp.eq(link_staff_by_code(biz, '111111', 'BW.neo'), null::uuid, 'wrong code');
  perform pg_temp.eq(link_staff_by_code(biz, '482913', 'BW.kago2'), null::uuid, 'id already belongs to Kago');
  perform pg_temp.eq(link_staff_by_code(biz, '482913', 'BW.neo'), '27000000-0000-0000-0000-000000000002'::uuid, 'linked');
  perform pg_temp.eq(link_staff_by_code(biz, '482913', 'BW.neo'), null::uuid, 'single use');
  update business_users set link_code = '777777', link_code_expires_at = now() - interval '1 minute' where name = 'Kago';
  perform pg_temp.eq(link_staff_by_code(biz, '777777', 'BW.x'), null::uuid, 'expired');
end $$;

-- A signed-in staff member can't read link codes or user ids through the API
set local request.uid = 'a1000000-0000-0000-0000-000000000001';
set local role authenticated;
select pg_temp.eq((select count(*)::int from business_users), 2, 'still sees colleagues');
do $$ begin
  perform link_code from business_users;
  raise exception 'FAIL: link codes readable';
exception when insufficient_privilege then null; end $$;
do $$ begin
  perform wa_user_id from business_users;
  raise exception 'FAIL: user ids readable';
exception when insufficient_privilege then null; end $$;
reset role;
rollback;
\o
\echo '  whatsapp usernames: all assertions passed'
