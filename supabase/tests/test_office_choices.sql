-- The Morekisi office number remembers which business a person is working in. Only the server
-- reads and writes the choice; it goes away with the business.
\o /dev/null
begin;
create function pg_temp.eq(actual anyelement, expected anyelement, label text) returns void
language plpgsql as $$ begin if actual is distinct from expected then raise exception 'FAIL %: expected %, got %', label, expected, actual; end if; end $$;

insert into businesses (id, name) values ('0e000000-0000-0000-0000-000000000001', 'Office Test Shop');
insert into office_choices (wa_id, business_id) values ('26771000801', '0e000000-0000-0000-0000-000000000001');
insert into office_choices (wa_id, business_id) values ('26771000801', '0e000000-0000-0000-0000-000000000001')
  on conflict (wa_id) do update set business_id = excluded.business_id, updated_at = now();
select pg_temp.eq((select count(*) from office_choices where wa_id = '26771000801'), 1::bigint, 'one choice per number');

select pg_temp.eq(has_table_privilege('authenticated', 'office_choices', 'select'), false, 'signed-in users cannot read choices');
select pg_temp.eq(has_table_privilege('anon', 'office_choices', 'insert'), false, 'anonymous users cannot write choices');

delete from businesses where id = '0e000000-0000-0000-0000-000000000001';
select pg_temp.eq((select count(*) from office_choices where wa_id = '26771000801'), 0::bigint, 'choice removed with the business');
rollback;
\o
\echo ok office choices
