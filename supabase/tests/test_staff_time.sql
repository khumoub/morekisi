-- Phase 3: clock in/out
\o /dev/null
begin;
create function pg_temp.eq(actual anyelement, expected anyelement, label text) returns void
language plpgsql as $$ begin if actual is distinct from expected then raise exception 'FAIL %: expected %, got %', label, expected, actual; end if; end $$;
insert into businesses (id, name) values ('13000000-0000-0000-0000-000000000001', 'Shop');
insert into business_users (id, business_id, name, phone, role, commission_bp) values
  ('23000000-0000-0000-0000-000000000001', '13000000-0000-0000-0000-000000000001', 'Neo', '+26771000041', 'owner', 0),
  ('23000000-0000-0000-0000-000000000002', '13000000-0000-0000-0000-000000000001', 'Kago', '+26771000042', 'staff', 250);

do $$
declare a record; b record; o record;
begin
  select * into a from clock_in('13000000-0000-0000-0000-000000000001', '23000000-0000-0000-0000-000000000002');
  perform pg_temp.eq(a.started, true, 'started');
  select * into b from clock_in('13000000-0000-0000-0000-000000000001', '23000000-0000-0000-0000-000000000002');
  perform pg_temp.eq(b.started, false, 'second clock-in returns the open shift');
  perform pg_temp.eq(b.shift_id, a.shift_id, 'same shift');
  select * into o from clock_out('23000000-0000-0000-0000-000000000002', '23000000-0000-0000-0000-000000000001');
  perform pg_temp.eq(o.shift_id, a.shift_id, 'closed');
  perform pg_temp.eq((select closed_by from shifts where id = a.shift_id), '23000000-0000-0000-0000-000000000001'::uuid, 'closed by manager recorded');
  perform pg_temp.eq((select count(*) from clock_out('23000000-0000-0000-0000-000000000002')), 0::bigint, 'nothing to close');
  begin
    update business_users set commission_bp = 9000 where id = '23000000-0000-0000-0000-000000000002';
    raise exception 'FAIL: commission above 50%%';
  exception when check_violation then null; end;
end $$;
rollback;
\o
\echo '  staff time: all assertions passed'
