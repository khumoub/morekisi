-- Message allowances: counting what each WhatsApp message costs
\o /dev/null
begin;
create function pg_temp.eq(actual anyelement, expected anyelement, label text) returns void
language plpgsql as $$ begin if actual is distinct from expected then raise exception 'FAIL %: expected %, got %', label, expected, actual; end if; end $$;
insert into businesses (id, name, plan) values ('1a000000-0000-0000-0000-000000000001', 'Shop', 'starter');

do $$
declare biz uuid := '1a000000-0000-0000-0000-000000000001'; u record; a record;
begin
  insert into wa_messages (wa_message_id, business_id, direction, phone, body, payload) values
    ('in.1', biz, 'in', '26772000001', 'hi', '{}'),
    ('out.1', biz, 'out', '26772000001', 'Welcome', '{"type":"text","text":"Welcome"}'),
    ('out.2', biz, 'out', '26772000001', 'menu', '{"type":"buttons","body":"x"}'),
    ('out.3', biz, 'out', '26772000001', 'promo', '{"type":"template","name":"promo","category":"marketing"}'),
    ('out.4', biz, 'out', '26772000001', 'reminder', '{"type":"template","name":"reminder","category":"utility"}'),
    ('out.5', biz, 'out', '26772000001', 'old', '{"type":"template","name":"old"}'),                 -- no category: utility
    ( null,   biz, 'out', '26772000001', 'failed', '{"type":"text","text":"x"}'),                     -- Meta refused: not charged
    ('m_1',   biz, 'in',  'fb:5550001', 'hello', '{}'),                                                -- Messenger: not WhatsApp
    ('m_2',   biz, 'out', 'ig:5550001', 'hi', '{"type":"text","text":"hi"}');
  select * into u from usage_monthly where business_id = biz and month = usage_month();
  perform pg_temp.eq(format('%s %s %s %s', u.wa_service, u.wa_marketing, u.wa_utility, u.wa_authentication), '2 1 2 0', 'by category');
  perform pg_temp.eq(format('%s %s %s %s', u.messages_in, u.messages_out, u.social_in, u.social_out), '1 6 1 1', 'in/out, social apart');

  select * into a from message_allowance(biz);
  perform pg_temp.eq(format('%s %s %s', a.used, a.allowance, a.marketing), '5 1000 1', 'allowance');
  update businesses set plan = 'pro' where id = biz;
  perform pg_temp.eq((select allowance from message_allowance(biz)), 15000, 'plan allowance');
  perform pg_temp.eq((select count(*)::int from meta_pricing), 1, 'one pricing row');
end $$;

set local role authenticated;
do $$ begin
  perform 1 from meta_pricing;
  raise exception 'FAIL: browsers must not read pricing';
exception when insufficient_privilege then null; end $$;
reset role;

rollback;
\o
\echo '  message allowance: all assertions passed'
