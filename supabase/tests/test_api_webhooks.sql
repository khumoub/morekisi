-- API keys and webhooks: events are recorded only for subscribed endpoints, by every path that
-- changes data (including signed-in users through RLS); retries back off and give up; keys count
-- requests and stop working when cancelled; signed-in users can't read keys or secrets.
\o /dev/null
begin;
create function pg_temp.eq(actual anyelement, expected anyelement, label text) returns void
language plpgsql as $$ begin if actual is distinct from expected then raise exception 'FAIL %: expected %, got %', label, expected, actual; end if; end $$;
create temp table t (k text primary key, id uuid);
grant select, insert on t to authenticated;

insert into auth.users (id, phone) values ('0d000000-0000-0000-0000-000000000001', '26771000701');
set local role authenticated;
set local request.uid = '0d000000-0000-0000-0000-000000000001';
set local request.jwt.claims = '{"sub":"0d000000-0000-0000-0000-000000000001","phone":"26771000701"}';
insert into t select 'biz', create_business('Hook Hardware', 'Lesego', 'retail');
reset role;
insert into t select 'owner', id from business_users where business_id = (select id from t where k = 'biz');
insert into products (id, business_id, name, unit, sell_price, cost_price, reorder_level, track_stock) values
  ('0d100000-0000-0000-0000-000000000001', (select id from t where k = 'biz'), 'Paint 5L', 'tin', 25000, 18000, 5, true);
insert into stock_movements (business_id, branch_id, product_id, qty, type)
  select (select id from t where k = 'biz'), id, '0d100000-0000-0000-0000-000000000001', 10, 'opening' from branches where business_id = (select id from t where k = 'biz');

-- nobody listening: nothing recorded
select create_sale((select id from t where k = 'biz'), (select id from t where k = 'owner'), null, 'cash', '[{"product_id":"0d100000-0000-0000-0000-000000000001","qty":1}]');
set constraints all immediate;
select pg_temp.eq((select count(*) from webhook_events where business_id = (select id from t where k = 'biz')), 0::bigint, 'no endpoints, no events');
set constraints all deferred;

insert into webhook_endpoints (id, business_id, url, events, secret) values
  ('0d300000-0000-0000-0000-000000000001', (select id from t where k = 'biz'), 'https://example.com/hook',
   array['sale.created', 'sale.voided', 'customer.created', 'stock.changed', 'stock.low', 'payment.received'], 'whsec_a'),
  ('0d300000-0000-0000-0000-000000000002', (select id from t where k = 'biz'), 'https://example.org/hook', array['customer.created'], 'whsec_b');

-- a sale: the event has the sale with its lines and totals (deferred to commit, so complete)
insert into t select 'sale', (create_sale((select id from t where k = 'biz'), (select id from t where k = 'owner'), null, 'cash', '[{"product_id":"0d100000-0000-0000-0000-000000000001","qty":4}]')).id;
set constraints all immediate;
set constraints all deferred;
select pg_temp.eq((select data->>'number' from webhook_events where business_id = (select id from t where k = 'biz') and type = 'sale.created' and data->>'id' = (select id from t where k = 'sale')::text), (select invoice_no from sales where id = (select id from t where k = 'sale')), 'sale.created number');
select pg_temp.eq((select (data->>'total')::bigint from webhook_events where business_id = (select id from t where k = 'biz') and type = 'sale.created'), 100000::bigint, 'sale.created total');
select pg_temp.eq((select jsonb_array_length(data->'items') from webhook_events where business_id = (select id from t where k = 'biz') and type = 'sale.created'), 1, 'sale.created items');
select pg_temp.eq((select count(*) from webhook_deliveries d join webhook_events e on e.id = d.event_id where e.business_id = (select id from t where k = 'biz') and e.type = 'sale.created'), 1::bigint, 'one delivery: only the endpoint that asked');
-- stock: 9 → 5 crosses the reorder level of 5
select pg_temp.eq((select (data->>'available')::numeric from webhook_events where business_id = (select id from t where k = 'biz') and type = 'stock.changed' order by created_at desc, id limit 1), 5::numeric, 'stock.changed level');
select pg_temp.eq((select count(*) from webhook_events where business_id = (select id from t where k = 'biz') and type = 'stock.low'), 1::bigint, 'stock.low when the level is reached');
select create_sale((select id from t where k = 'biz'), (select id from t where k = 'owner'), null, 'cash', '[{"product_id":"0d100000-0000-0000-0000-000000000001","qty":1}]');
set constraints all immediate;
set constraints all deferred;
select pg_temp.eq((select count(*) from webhook_events where business_id = (select id from t where k = 'biz') and type = 'stock.low'), 1::bigint, 'stock.low only once while low');

-- voiding
select void_sale((select id from t where k = 'sale'), (select id from t where k = 'owner'), 'test');
select pg_temp.eq((select count(*) from webhook_events where business_id = (select id from t where k = 'biz') and type = 'sale.voided'), 1::bigint, 'sale.voided');

-- a signed-in user (through RLS) adding a customer still records the event, for both endpoints
set local role authenticated;
insert into customers (business_id, name) values ((select id from t where k = 'biz'), 'Webhook Wendy');
reset role;
select pg_temp.eq((select count(*) from webhook_deliveries d join webhook_events e on e.id = d.event_id where e.business_id = (select id from t where k = 'biz') and e.type = 'customer.created' and e.data->>'name' = 'Webhook Wendy'), 2::bigint, 'customer.created from the dashboard');
insert into payments (business_id, customer_id, amount, method, receipt_no, created_by)
  select (select id from t where k = 'biz'), id, 5000, 'cash', 'RCPT-T1', (select id from t where k = 'owner') from customers where name = 'Webhook Wendy';
set constraints all immediate;
set constraints all deferred;
select pg_temp.eq((select data->'customer'->>'name' from webhook_events where business_id = (select id from t where k = 'biz') and type = 'payment.received'), 'Webhook Wendy', 'payment.received');
-- a switched-off endpoint gets nothing
update webhook_endpoints set active = false where id = '0d300000-0000-0000-0000-000000000002';
insert into customers (business_id, name) values ((select id from t where k = 'biz'), 'Quiet Quinn');
select pg_temp.eq((select count(*) from webhook_deliveries d join webhook_events e on e.id = d.event_id where e.business_id = (select id from t where k = 'biz') and e.data->>'name' = 'Quiet Quinn'), 1::bigint, 'inactive endpoint skipped');

-- signed-in users can't read keys, endpoints (secrets) or events
set local role authenticated;
do $$ begin
  perform 1 from webhook_endpoints; raise exception 'FAIL: authenticated read webhook_endpoints';
exception when insufficient_privilege then null; end $$;
do $$ begin
  perform 1 from api_keys; raise exception 'FAIL: authenticated read api_keys';
exception when insufficient_privilege then null; end $$;
do $$ begin
  perform emit_event(gen_random_uuid(), 'sale.created', '{}'); raise exception 'FAIL: authenticated called emit_event';
exception when insufficient_privilege then null; end $$;
reset role;

-- sending: claimed deliveries aren't handed out twice; failures back off, then give up
delete from webhook_deliveries where endpoint_id <> '0d300000-0000-0000-0000-000000000001' or event_id not in (select id from webhook_events where business_id = (select id from t where k = 'biz') and type = 'sale.created' and data->>'id' = (select id from t where k = 'sale')::text);
create temp table claimed as select * from claim_webhook_deliveries(1000) where business_id = (select id from t where k = 'biz');
select pg_temp.eq((select count(*) from claimed), 1::bigint, 'claimed one');
select pg_temp.eq((select count(*) from claim_webhook_deliveries(1000) where business_id = (select id from t where k = 'biz')), 0::bigint, 'not handed out twice');
select finish_webhook_delivery((select delivery_id from claimed), false, 500, 'HTTP 500');
select pg_temp.eq((select status || '/' || attempts from webhook_deliveries where id = (select delivery_id from claimed)), 'pending/1', 'retry after a failure');
select pg_temp.eq((select next_attempt_at between now() + interval '55 seconds' and now() + interval '65 seconds' from webhook_deliveries where id = (select delivery_id from claimed)), true, 'first retry after a minute');
select pg_temp.eq((select failing_since is not null from webhook_endpoints where id = '0d300000-0000-0000-0000-000000000001'), true, 'endpoint marked failing');
select finish_webhook_delivery((select delivery_id from claimed), false, null, 'timeout') from generate_series(1, 7);
select pg_temp.eq((select status || '/' || attempts from webhook_deliveries where id = (select delivery_id from claimed)), 'failed/8', 'gives up after 8 tries');
-- 3 days of failures switches the endpoint off; a success clears the failing mark
update webhook_endpoints set failing_since = now() - interval '4 days' where id = '0d300000-0000-0000-0000-000000000001';
update webhook_deliveries set status = 'pending', attempts = 0 where id = (select delivery_id from claimed);
select finish_webhook_delivery((select delivery_id from claimed), false, 502, 'bad gateway');
select pg_temp.eq((select active from webhook_endpoints where id = '0d300000-0000-0000-0000-000000000001'), false, 'switched off after 3 days');
update webhook_endpoints set active = true, failing_since = now() where id = '0d300000-0000-0000-0000-000000000001';
select finish_webhook_delivery((select delivery_id from claimed), true, 200, null);
select pg_temp.eq((select status from webhook_deliveries where id = (select delivery_id from claimed)), 'delivered', 'delivered');
select pg_temp.eq((select failing_since from webhook_endpoints where id = '0d300000-0000-0000-0000-000000000001'), null::timestamptz, 'failing mark cleared');

-- API keys: requests are counted per minute; cancelled keys stop working
insert into api_keys (business_id, name, prefix, key_hash, scopes, created_by)
  values ((select id from t where k = 'biz'), 'POS', 'mk_live_Test', 'hash-1', array['sales:read'], (select id from t where k = 'owner'));
select pg_temp.eq((select hits from api_authenticate('hash-1')), 1, 'first request');
select pg_temp.eq((select hits from api_authenticate('hash-1')), 2, 'second request');
select pg_temp.eq((select business_name from api_authenticate('hash-1')), 'Hook Hardware', 'key → shop');
select pg_temp.eq((select count(*) from api_authenticate('nope')), 0::bigint, 'unknown key');
update api_keys set revoked_at = now() where key_hash = 'hash-1';
select pg_temp.eq((select count(*) from api_authenticate('hash-1')), 0::bigint, 'cancelled key');
do $$ begin
  insert into api_keys (business_id, name, prefix, key_hash, scopes, created_by)
    values ((select id from t where k = 'biz'), 'Bad', 'x', 'hash-2', array['everything'], (select id from t where k = 'owner'));
  raise exception 'FAIL: unknown scope accepted';
exception when check_violation then null; end $$;

-- lists: newest first, pages follow starting_after
insert into products (business_id, name, unit, sell_price, created_at)
  select (select id from t where k = 'biz'), 'Item ' || n, 'each', 100 * n, now() - make_interval(mins => n) from generate_series(1, 5) n;
create temp table page1 as select r from api_list((select id from t where k = 'biz'), 'products', 3, null) r;
select pg_temp.eq((select count(*) from page1), 3::bigint, 'page size');
select pg_temp.eq((select count(*) from api_list((select id from t where k = 'biz'), 'products', 10,
  (select (r->>'id')::uuid from page1 order by (r->>'created_at')::timestamptz limit 1))), 3::bigint, 'next page: the rest');
select pg_temp.eq((select count(*) from api_list((select id from t where k = 'biz'), 'sales', 10, null, '{"from":"2000-01-01","to":"2000-01-02"}')), 0::bigint, 'date filter');

\o
select 'api and webhooks: all assertions passed';
rollback;
