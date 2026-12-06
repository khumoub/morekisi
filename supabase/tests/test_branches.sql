-- Phase 3: branches and transfers
\o /dev/null
begin;
create function pg_temp.eq(actual anyelement, expected anyelement, label text) returns void
language plpgsql as $$ begin if actual is distinct from expected then raise exception 'FAIL %: expected %, got %', label, expected, actual; end if; end $$;
insert into businesses (id, name) values ('15000000-0000-0000-0000-000000000001', 'Shop');
insert into branches (id, business_id, name) values ('55000000-0000-0000-0000-000000000002', '15000000-0000-0000-0000-000000000001', 'Tlokweng');
insert into business_users (id, business_id, name, phone, role, branch_id) values
  ('25000000-0000-0000-0000-000000000001', '15000000-0000-0000-0000-000000000001', 'Neo', '+26771000061', 'owner', null),
  ('25000000-0000-0000-0000-000000000002', '15000000-0000-0000-0000-000000000001', 'Kago', '+26771000062', 'staff', '55000000-0000-0000-0000-000000000002');
insert into products (id, business_id, name, unit, sell_price, cost_price) values ('35000000-0000-0000-0000-000000000001', '15000000-0000-0000-0000-000000000001', 'Cement', 'bag', 9500, 7800);

do $$
declare main uuid; tlok uuid := '55000000-0000-0000-0000-000000000002'; t stock_transfers; s sales; c stock_counts;
  biz uuid := '15000000-0000-0000-0000-000000000001'; owner uuid := '25000000-0000-0000-0000-000000000001'; kago uuid := '25000000-0000-0000-0000-000000000002';
  prod uuid := '35000000-0000-0000-0000-000000000001';
  at_branch_sql text := 'select coalesce(sum(on_hand), 0) from branch_stock where product_id = $1 and branch_id = $2';
  n numeric;
begin
  select id into main from branches where business_id = biz and is_main;
  perform pg_temp.eq(main is not null, true, 'new shop gets a main branch');

  perform stock_in(biz, owner, prod, 50);
  execute at_branch_sql into n using prod, main; perform pg_temp.eq(n, 50::numeric, 'owner (no branch) → main');

  t := transfer_stock(biz, owner, main, tlok, format('[{"product_id":"%s","qty":20}]', prod)::jsonb);
  perform pg_temp.eq(t.transfer_no, 'TR-00001', 'number');
  execute at_branch_sql into n using prod, main; perform pg_temp.eq(n, 30::numeric, 'main after transfer');
  execute at_branch_sql into n using prod, tlok; perform pg_temp.eq(n, 20::numeric, 'branch after transfer');
  perform pg_temp.eq((select on_hand from product_stock where product_id = prod), 50::numeric, 'shop total unchanged');

  s := create_sale(biz, kago, null, 'cash', format('[{"product_id":"%s","qty":5}]', prod)::jsonb);
  perform pg_temp.eq(s.branch_id, tlok, 'sale tagged with the seller''s branch');
  execute at_branch_sql into n using prod, tlok; perform pg_temp.eq(n, 15::numeric, 'stock left the seller''s branch');

  c := apply_stock_count(biz, kago, format('[{"product_id":"%s","counted":14}]', prod)::jsonb);
  perform pg_temp.eq(c.branch_id, tlok, 'count at the counter''s branch');
  perform pg_temp.eq((select system_qty from stock_count_items where count_id = c.id), 15::numeric, 'compared with branch stock');
  execute at_branch_sql into n using prod, main; perform pg_temp.eq(n, 30::numeric, 'other branch untouched by the count');

  begin
    perform transfer_stock(biz, owner, tlok, main, format('[{"product_id":"%s","qty":99}]', prod)::jsonb);
    raise exception 'FAIL: transferred more than the branch has';
  exception when raise_exception then if sqlerrm like 'FAIL%' then raise; end if; end;
  begin
    perform transfer_stock(biz, owner, main, main, format('[{"product_id":"%s","qty":1}]', prod)::jsonb);
    raise exception 'FAIL: same branch';
  exception when raise_exception then if sqlerrm like 'FAIL%' then raise; end if; end;
end $$;
rollback;
\o
\echo '  branches: all assertions passed'
