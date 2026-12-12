-- Savings groups and burial societies: dues from the join date, arrears, cover, loans, claims,
-- share-out, paying by link / proof, and that a group's money never lands on a customer account.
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

insert into auth.users (id, phone) values ('a9000000-0000-0000-0000-000000000001', '26771000401'), ('a9000000-0000-0000-0000-000000000002', '26771000402');
insert into businesses (id, name, plan, status, business_type) values ('19000000-0000-0000-0000-000000000001', 'Kopano Burial Society', 'starter', 'active', 'group'),
  ('19000000-0000-0000-0000-000000000002', 'A shop', 'starter', 'active', 'retail');
insert into business_users (id, business_id, auth_user_id, name, phone, role) values
  ('29000000-0000-0000-0000-000000000001', '19000000-0000-0000-0000-000000000001', 'a9000000-0000-0000-0000-000000000001', 'Mma Tau', '+26771000401', 'owner'),
  ('29000000-0000-0000-0000-000000000002', '19000000-0000-0000-0000-000000000001', 'a9000000-0000-0000-0000-000000000002', 'Kago', '+26771000402', 'staff');
insert into customers (id, business_id, name, wa_id) values
  ('39000000-0000-0000-0000-000000000001', '19000000-0000-0000-0000-000000000001', 'Lesego', '26771000411'),
  ('39000000-0000-0000-0000-000000000002', '19000000-0000-0000-0000-000000000001', 'Boitumelo', '26771000412'),
  ('39000000-0000-0000-0000-000000000003', '19000000-0000-0000-0000-000000000002', 'Shop customer', null);

select pg_temp.fails($$select set_group_settings('19000000-0000-0000-0000-000000000002', 'savings', 10000, 1, 0, 'accumulating', 2000, 0, 0, 3, 2)$$, 'not a group', 'only groups have group settings');
-- P100 a month on the 1st, P50 to join, 20% a month on loans, P5,000 / P3,000 cover after 3 months, at most 2 months behind
select set_group_settings('19000000-0000-0000-0000-000000000001', 'both', 1000, 1, 5000, 'accumulating', 2000, 500000, 300000, 3, 2);
-- a typo fixed before anyone has paid applies from the start
select set_group_settings('19000000-0000-0000-0000-000000000001', 'both', 10000, 1, 5000, 'accumulating', 2000, 500000, 300000, 3, 2);
select pg_temp.eq((select string_agg(from_month || '=' || amount, ',') from group_rates where business_id = '19000000-0000-0000-0000-000000000001'), '1900-01-01=10000', 'fixed from the start');

create temp table t (k text primary key, id uuid);
grant select, insert on t to authenticated;
insert into t select 'lesego', (add_group_member('19000000-0000-0000-0000-000000000001', '39000000-0000-0000-0000-000000000001',
  (date_trunc('month', group_today('19000000-0000-0000-0000-000000000001')) - interval '5 months')::date, null)).id;
insert into t select 'boitumelo', (add_group_member('19000000-0000-0000-0000-000000000001', '39000000-0000-0000-0000-000000000002', group_today('19000000-0000-0000-0000-000000000001'), null)).id;
select pg_temp.fails($$select add_group_member('19000000-0000-0000-0000-000000000001', '39000000-0000-0000-0000-000000000001', null, null)$$, 'already a member', 'one membership each');
select pg_temp.fails($$select add_group_member('19000000-0000-0000-0000-000000000001', '39000000-0000-0000-0000-000000000003', null, null)$$, 'customer not found', 'members of this group only');
select pg_temp.eq((select string_agg(member_no, ',' order by member_no) from group_members where business_id = '19000000-0000-0000-0000-000000000001'), 'MB-00001,MB-00002', 'member numbers');

-- Lesego joined 5 months ago on the 1st: 6 months due. Pays 4 of them and the joining fee.
select record_group_entry('19000000-0000-0000-0000-000000000001', (select id from t where k = 'lesego'), 'contribution', 10000, 'cash', null, null, '29000000-0000-0000-0000-000000000001')
from generate_series(1, 4);
select record_group_entry('19000000-0000-0000-0000-000000000001', (select id from t where k = 'lesego'), 'joining_fee', 5000, 'cash', null, null, null);
select pg_temp.eq((select months_due || ' ' || dues || ' ' || contributed || ' ' || arrears || ' ' || months_behind || ' ' || covered
                   from group_positions('19000000-0000-0000-0000-000000000001') where member_id = (select id from t where k = 'lesego')),
  '6 60000 40000 20000 2 true', 'Lesego: 2 months behind, still covered');
-- Boitumelo joins today, after this month's due day (the 1st): her first month is next month, and she's waiting for cover
select pg_temp.eq((select months_due || ' ' || arrears || ' ' || covered from group_positions('19000000-0000-0000-0000-000000000001') where member_id = (select id from t where k = 'boitumelo')),
  case when extract(day from group_today('19000000-0000-0000-0000-000000000001')) = 1 then '1 10000 false' else '0 0 false' end, 'Boitumelo: nothing due yet, not covered yet');
select pg_temp.eq((select string_agg(kind || ' ' || label || ' ' || due, ', ') from payment_targets('39000000-0000-0000-0000-000000000002')),
  case when extract(day from group_today('19000000-0000-0000-0000-000000000001')) = 1 then 'contribution contributions owed 10000' else 'contribution next contribution 10000' end, 'Boitumelo can pay ahead');

-- A raise applies from next month: what's already owed doesn't change
select set_group_settings('19000000-0000-0000-0000-000000000001', 'both', 15000, 1, 5000, 'accumulating', 2000, 500000, 300000, 3, 2);
select pg_temp.eq((select dues from group_positions('19000000-0000-0000-0000-000000000001') where member_id = (select id from t where k = 'lesego')), 60000::bigint, 'raise is not backdated');
select pg_temp.eq((select count(*) from group_rates where business_id = '19000000-0000-0000-0000-000000000001'), 2::bigint, 'rate history kept');
select set_group_settings('19000000-0000-0000-0000-000000000001', 'both', 15000, 1, 5000, 'accumulating', 2000, 500000, 300000, 3, 2);
select pg_temp.eq((select count(*) from group_rates where business_id = '19000000-0000-0000-0000-000000000001'), 2::bigint, 'saving again changes nothing');
select set_group_settings('19000000-0000-0000-0000-000000000001', 'both', 10000, 1, 5000, 'accumulating', 2000, 500000, 300000, 3, 2);
select pg_temp.eq((select string_agg(amount::text, ',' order by from_month) from group_rates where business_id = '19000000-0000-0000-0000-000000000001'), '10000,10000', 'planned raise taken back');
select set_group_settings('19000000-0000-0000-0000-000000000001', 'both', 15000, 1, 5000, 'accumulating', 2000, 500000, 300000, 3, 2);

-- What Lesego can pay for: her arrears
select pg_temp.eq((select string_agg(kind || ' ' || label || ' ' || due, ', ') from payment_targets('39000000-0000-0000-0000-000000000001')),
  'contribution contributions owed 20000', 'Lesego can pay her arrears');

-- A screenshot, confirmed by the treasurer, lands in the group book (not on a customer account)
insert into receipts (id, business_id, mime_type, data) values ('69000000-0000-0000-0000-000000000001', '19000000-0000-0000-0000-000000000001', 'image/png', '\x00');
insert into payment_proofs (id, business_id, customer_id, receipt_id, image_sha256, amount, method, reference, kind, target_id, target_label) values
  ('79000000-0000-0000-0000-000000000001', '19000000-0000-0000-0000-000000000001', '39000000-0000-0000-0000-000000000001', '69000000-0000-0000-0000-000000000001', 'a', 10000, 'orange_money', 'PP900', 'contribution', (select id from t where k = 'lesego'), 'contributions owed');
select confirm_payment_proof('79000000-0000-0000-0000-000000000001', '29000000-0000-0000-0000-000000000001', 10000, 'orange_money', 'contribution', (select id from t where k = 'lesego'));
select pg_temp.eq((select arrears from group_positions('19000000-0000-0000-0000-000000000001') where member_id = (select id from t where k = 'lesego')), 10000::bigint, 'proof paid a month');
select pg_temp.eq((select reference || ' ' || method || ' ' || (payment_ref like 'POP-%')::text from group_entries where member_id = (select id from t where k = 'lesego') and reference is not null), 'PP900 orange_money true', 'entry carries the reference');
select pg_temp.eq((select count(*) from payments where customer_id = '39000000-0000-0000-0000-000000000001'), 0::bigint, 'no customer-account payment');

-- Loans: from the cash in hand only (40,000 + 5,000 + 10,000 = 55,000)
select pg_temp.fails($$select issue_group_loan('19000000-0000-0000-0000-000000000001', (select id from t where k = 'lesego'), 60000, 2, 'cash', null)$$, 'only has P550.00', 'cannot lend more than the group has');
insert into t select 'loan', (issue_group_loan('19000000-0000-0000-0000-000000000001', (select id from t where k = 'lesego'), 30000, 2, 'cash', '29000000-0000-0000-0000-000000000001')).id;
select pg_temp.eq((select loan_no || ' ' || total_due from group_loans where id = (select id from t where k = 'loan')), 'LN-00001 42000', '20% a month for 2 months, flat');
select pg_temp.eq((select loan_owed from group_positions('19000000-0000-0000-0000-000000000001') where member_id = (select id from t where k = 'lesego')), 42000::bigint, 'loan owed');
select pg_temp.fails($$select record_group_entry('19000000-0000-0000-0000-000000000001', (select id from t where k = 'lesego'), 'loan_repayment', 50000, 'cash', null, null, null, null, (select id from t where k = 'loan'))$$, 'more than the P420.00', 'no overpaying a loan by hand');
select pg_temp.fails($$select record_group_entry('19000000-0000-0000-0000-000000000001', (select id from t where k = 'lesego'), 'loan_out', 100, 'cash', null, null, null)$$, 'recorded elsewhere', 'loans go through issue_group_loan');

-- Paying the loan online with a bit extra: the rest becomes a contribution
insert into payment_requests (business_id, ref, kind, target_id, customer_id, amount, description, provider)
values ('19000000-0000-0000-0000-000000000001', 'PAY-GRP1', 'group_loan', (select id from t where k = 'loan'), '39000000-0000-0000-0000-000000000001', 45000, 'loan', 'orange_money');
select apply_online_payment('PAY-GRP1', 'orange_money', 'OM-77');
select pg_temp.eq((select status::text from group_loans where id = (select id from t where k = 'loan')), 'repaid', 'loan repaid');
select pg_temp.eq((select arrears from group_positions('19000000-0000-0000-0000-000000000001') where member_id = (select id from t where k = 'lesego')), 7000::bigint, 'extra counted as contribution');
select apply_online_payment('PAY-GRP1', 'orange_money', 'OM-77');
select pg_temp.eq((select count(*) from group_entries where payment_ref = 'PAY-GRP1'), 2::bigint, 'applied once');

-- Burial claim for a dependant: decided, then paid from the cash in hand
insert into group_dependents (id, business_id, member_id, name, relationship, added_on) values
  ('89000000-0000-0000-0000-000000000001', '19000000-0000-0000-0000-000000000001', (select id from t where k = 'lesego'), 'Mma Lesego', 'mother', '2020-01-01');
insert into t select 'claim', (create_group_claim('19000000-0000-0000-0000-000000000001', (select id from t where k = 'lesego'), '89000000-0000-0000-0000-000000000001',
  group_today('19000000-0000-0000-0000-000000000001'), 30000, '{}', '29000000-0000-0000-0000-000000000001')).id;
select pg_temp.fails($$select create_group_claim('19000000-0000-0000-0000-000000000001', (select id from t where k = 'lesego'), '89000000-0000-0000-0000-000000000001', group_today('19000000-0000-0000-0000-000000000001'), 30000, '{}', null)$$, 'already a claim', 'one claim per person');
select pg_temp.fails($$select pay_group_claim((select id from t where k = 'claim'), null, 'eft', null)$$, 'only approved', 'decide before paying');
select pg_temp.fails($$select decide_group_claim((select id from t where k = 'claim'), null, false, ' ')$$, 'say why', 'declining needs a reason');
select decide_group_claim((select id from t where k = 'claim'), '29000000-0000-0000-0000-000000000001', true);
select pay_group_claim((select id from t where k = 'claim'), '29000000-0000-0000-0000-000000000001', 'eft', 'FNB 123');
select pg_temp.eq((select claim_no || ' ' || deceased || ' ' || status from group_claims where id = (select id from t where k = 'claim')), 'CL-00001 Mma Lesego paid', 'claim paid');

-- Cash: in 40,000 + 5,000 + 10,000 + 42,000 + 3,000; out 30,000 + 30,000 = 40,000
select pg_temp.eq((select sum(case when kind in ('contribution', 'joining_fee', 'fine', 'loan_repayment', 'other_in') then total else -total end) from group_cash('19000000-0000-0000-0000-000000000001')), 40000::numeric, 'cash in hand');
select pg_temp.fails($$select record_group_entry('19000000-0000-0000-0000-000000000001', null, 'other_out', 50000, 'cash', null, null, null, 'party')$$, 'only has P400.00', 'no spending money the group does not have');

-- Cancelling an entry (with a reason)
select pg_temp.fails($$select void_group_entry((select id from group_entries where kind = 'joining_fee'), null, '')$$, 'say why', 'cancelling needs a reason');
select void_group_entry((select id from group_entries where kind = 'joining_fee'), '29000000-0000-0000-0000-000000000001', 'typed twice');
select pg_temp.eq((select total from group_cash('19000000-0000-0000-0000-000000000001') where kind = 'joining_fee'), null::bigint, 'cancelled entry left out');

-- Share-out of what's left starts a new savings cycle
select pg_temp.fails($$select record_share_out('19000000-0000-0000-0000-000000000001', '[{"member": "39000000-0000-0000-0000-000000000001", "amount": 100}]', 'cash', null)$$, 'member not found', 'share-out to members only');
select record_share_out('19000000-0000-0000-0000-000000000001', jsonb_build_array(jsonb_build_object('member', (select id from t where k = 'lesego'), 'amount', 35000)), 'cash', '29000000-0000-0000-0000-000000000001');
select pg_temp.eq((select group_cycle_start from businesses where id = '19000000-0000-0000-0000-000000000001'), group_today('19000000-0000-0000-0000-000000000001') + 1, 'new cycle');
select pg_temp.eq((select cycle_saved from group_positions('19000000-0000-0000-0000-000000000001') where member_id = (select id from t where k = 'lesego')), 0::bigint, 'cycle savings start again');

select set_group_member_status((select id from t where k = 'boitumelo'), 'left');
select pg_temp.eq((select count(*) from payment_targets('39000000-0000-0000-0000-000000000002')), 0::bigint, 'members who left are not asked to pay');

-- Browser API: members of staff read, nobody writes; RPCs are server-only
set local role authenticated;
set local request.uid = 'a9000000-0000-0000-0000-000000000002';
select pg_temp.eq((select count(*) from group_members), 2::bigint, 'staff see members');
select pg_temp.fails($$insert into group_entries (business_id, member_id, kind, amount, entry_date) values ('19000000-0000-0000-0000-000000000001', (select id from t where k = 'lesego'), 'contribution', 1, now())$$, 'permission denied', 'no direct writes');
select pg_temp.fails($$select group_positions('19000000-0000-0000-0000-000000000001')$$, 'permission denied', 'RPCs are server-only');
set local request.uid = 'a9000000-0000-0000-0000-000000000001';
reset role;
rollback;
\o
\echo '  groups: all assertions passed'
