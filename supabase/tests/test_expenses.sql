-- Phase 3: expenses
\o /dev/null
begin;
create function pg_temp.eq(actual anyelement, expected anyelement, label text) returns void
language plpgsql as $$ begin if actual is distinct from expected then raise exception 'FAIL %: expected %, got %', label, expected, actual; end if; end $$;
grant execute on function pg_temp.eq(anyelement, anyelement, text) to authenticated;

insert into auth.users (id, phone) values ('a1000000-0000-0000-0000-00000000000a', '26771000021'), ('a1000000-0000-0000-0000-00000000000b', '26771000022');
insert into businesses (id, name) values ('11000000-0000-0000-0000-000000000001', 'Shop');
insert into business_users (id, business_id, auth_user_id, name, phone, role) values
  ('21000000-0000-0000-0000-000000000001', '11000000-0000-0000-0000-000000000001', 'a1000000-0000-0000-0000-00000000000a', 'Neo', '+26771000021', 'owner'),
  ('21000000-0000-0000-0000-000000000002', '11000000-0000-0000-0000-000000000001', 'a1000000-0000-0000-0000-00000000000b', 'Kago', '+26771000022', 'staff');
insert into products (id, business_id, name, unit, sell_price, cost_price) values ('31000000-0000-0000-0000-000000000001', '11000000-0000-0000-0000-000000000001', 'Cement', 'bag', 9500, 7800);
select stock_in('11000000-0000-0000-0000-000000000001', '21000000-0000-0000-0000-000000000001', '31000000-0000-0000-0000-000000000001', 10);

do $$
declare e expenses; r receipts; t record; d date := (now() at time zone 'Africa/Gaborone')::date;
begin
  perform create_sale('11000000-0000-0000-0000-000000000001', '21000000-0000-0000-0000-000000000002', null, 'cash',
                      '[{"product_id":"31000000-0000-0000-0000-000000000001","qty":10}]');
  insert into receipts (business_id, uploaded_by, mime_type, data)
  values ('11000000-0000-0000-0000-000000000001', '21000000-0000-0000-0000-000000000002', 'image/jpeg', '\xffd8ff') returning * into r;

  e := record_expense('11000000-0000-0000-0000-000000000001', '21000000-0000-0000-0000-000000000002', d, 'fuel', 'Diesel', ' ', 35000, 4298, 'cash', r.id);
  perform pg_temp.eq(e.expense_no, 'EXP-00001', 'number');
  perform pg_temp.eq(e.payee, null::text, 'blank payee stored as null');
  perform record_expense('11000000-0000-0000-0000-000000000001', '21000000-0000-0000-0000-000000000001', d, 'rent', 'Rent', 'Mr Dintwe', 450000, 0, 'eft');

  select * into t from expected_takings('11000000-0000-0000-0000-000000000001', d);
  perform pg_temp.eq(t.cash, 95000::bigint - 35000, 'cash expense comes out of the till');
  perform pg_temp.eq(t.card, -450000::bigint, 'eft expense counted against card/EFT');

  update expenses set voided_at = now() where id = e.id;
  select * into t from expected_takings('11000000-0000-0000-0000-000000000001', d);
  perform pg_temp.eq(t.cash, 95000::bigint, 'voided expense ignored');

  begin
    perform record_expense('11000000-0000-0000-0000-000000000001', '21000000-0000-0000-0000-000000000001', d, 'fuel', 'x', null, 100, 0, 'credit');
    raise exception 'FAIL: credit expense';
  exception when raise_exception then if sqlerrm like 'FAIL%' then raise; end if; end;
  begin
    perform record_expense('11000000-0000-0000-0000-000000000001', '21000000-0000-0000-0000-000000000001', d, 'snacks', 'x', null, 100, 0, 'cash');
    raise exception 'FAIL: unknown category';
  exception when check_violation then null; end;
  begin
    perform record_expense('11000000-0000-0000-0000-000000000001', '21000000-0000-0000-0000-000000000001', d, 'fuel', 'x', null, 100, 200, 'cash');
    raise exception 'FAIL: VAT above amount';
  exception when raise_exception then if sqlerrm like 'FAIL%' then raise; end if; end;
end $$;

-- Staff see only their own expenses and receipts; the owner sees everything
set local role authenticated;
set local request.uid = 'a1000000-0000-0000-0000-00000000000b';
select pg_temp.eq((select count(*) from expenses), 1::bigint, 'staff see own expense only');
select pg_temp.eq((select count(*) from receipts), 1::bigint, 'staff see own receipt');
set local request.uid = 'a1000000-0000-0000-0000-00000000000a';
select pg_temp.eq((select count(*) from expenses), 2::bigint, 'owner sees all');
reset role;
rollback;
\o
\echo '  expenses: all assertions passed'
