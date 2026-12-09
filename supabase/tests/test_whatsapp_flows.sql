-- WhatsApp Flows: the shop's checkout form id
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

insert into auth.users (id, phone) values ('ac000000-0000-0000-0000-000000000001', '26771000091'), ('ac000000-0000-0000-0000-000000000002', '26771000092');
insert into businesses (id, name, plan, status) values
  ('1c000000-0000-0000-0000-000000000001', 'Shop', 'starter', 'active'),
  ('1c000000-0000-0000-0000-000000000002', 'No number', 'starter', 'active');
insert into business_users (business_id, auth_user_id, name, phone, role) values
  ('1c000000-0000-0000-0000-000000000001', 'ac000000-0000-0000-0000-000000000001', 'Neo', '+26771000091', 'owner'),
  ('1c000000-0000-0000-0000-000000000002', 'ac000000-0000-0000-0000-000000000001', 'Neo', '+26771000091', 'owner'),
  ('1c000000-0000-0000-0000-000000000001', 'ac000000-0000-0000-0000-000000000002', 'Kago', '+26771000092', 'staff');
insert into wa_accounts (business_id, phone_number_id, waba_id, display_phone) values ('1c000000-0000-0000-0000-000000000001', '9100000001', '9200000001', '+26771000091');

set local role authenticated;
set local request.uid = 'ac000000-0000-0000-0000-000000000002';
select pg_temp.fails($$select set_checkout_flow('1c000000-0000-0000-0000-000000000001', '123')$$, 'only the owner', 'staff cannot set the form');
set local request.uid = 'ac000000-0000-0000-0000-000000000001';
select pg_temp.fails($$select set_checkout_flow('1c000000-0000-0000-0000-000000000002', '123')$$, 'connect a WhatsApp number', 'needs a number');
select pg_temp.fails($$select set_checkout_flow('1c000000-0000-0000-0000-000000000001', 'bad id!')$$, 'check', 'ids are checked');
select set_checkout_flow('1c000000-0000-0000-0000-000000000001', ' 1234567890 ');
select pg_temp.eq((select checkout_flow_id from wa_accounts where phone_number_id = '9100000001'), '1234567890', 'saved, trimmed');
select pg_temp.fails($$update wa_accounts set checkout_flow_id = '1'$$, 'permission denied', 'no direct updates');
select set_checkout_flow('1c000000-0000-0000-0000-000000000001', '');
select pg_temp.eq((select checkout_flow_id from wa_accounts where phone_number_id = '9100000001'), null::text, 'empty turns it off');
rollback;
\o
\echo '  whatsapp flows: all assertions passed'
