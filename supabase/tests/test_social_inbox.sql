-- Facebook Messenger / Instagram messages in the inbox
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

insert into auth.users (id, phone) values ('a9000000-0000-0000-0000-000000000001', '26771000091'), ('a9000000-0000-0000-0000-000000000002', '26771000092');
insert into businesses (id, name) values ('19000000-0000-0000-0000-000000000001', 'Shop'), ('19000000-0000-0000-0000-000000000002', 'Other');
insert into business_users (business_id, auth_user_id, name, phone, role) values
  ('19000000-0000-0000-0000-000000000001', 'a9000000-0000-0000-0000-000000000001', 'Neo', '+26771000091', 'owner'),
  ('19000000-0000-0000-0000-000000000001', 'a9000000-0000-0000-0000-000000000002', 'Kago', '+26771000092', 'staff');

-- the owner connects the Page and the Instagram account; staff can't; tokens stay in Vault
set local role authenticated;
set local request.uid = 'a9000000-0000-0000-0000-000000000002';
select pg_temp.fails($$select connect_social_account('19000000-0000-0000-0000-000000000001', 'messenger', '111111', '111111', 'Shop', 'tok')$$, 'only the owner', 'staff cannot connect');
set local request.uid = 'a9000000-0000-0000-0000-000000000001';
select pg_temp.fails($$select connect_social_account('19000000-0000-0000-0000-000000000001', 'messenger', '111111', '111111', 'Shop')$$, 'token is needed', 'first connect needs a token');
select connect_social_account('19000000-0000-0000-0000-000000000001', 'messenger', '111111', '111111', 'Shop', 'PAGE-TOKEN');
select connect_social_account('19000000-0000-0000-0000-000000000001', 'instagram', '222222', '111111', '@shop', 'PAGE-TOKEN');
select connect_social_account('19000000-0000-0000-0000-000000000001', 'messenger', '111111', '111111', 'Shop Page'); -- keeps the token
select pg_temp.eq((select count(*)::int from social_accounts), 2, 'owner sees the accounts');
select pg_temp.fails($$select social_account_for('messenger', '111111')$$, 'permission denied', 'tokens are server-only');
select pg_temp.fails($$select record_social_message('19000000-0000-0000-0000-000000000001', 'messenger', '9', 'm', 'in', 'x', '{}')$$, 'permission denied', 'recording is server-only');
reset role;

-- another shop can't claim the same Page
insert into business_users (business_id, auth_user_id, name, phone, role) values ('19000000-0000-0000-0000-000000000002', 'a9000000-0000-0000-0000-000000000001', 'Neo', '+26771000091', 'owner');
set local role authenticated;
select pg_temp.fails($$select connect_social_account('19000000-0000-0000-0000-000000000002', 'messenger', '111111', '111111', 'X', 't')$$, 'already connected', 'page belongs to one shop');
reset role;

do $$
declare biz uuid := '19000000-0000-0000-0000-000000000001'; r record; c1 uuid; c2 uuid;
begin
  select * into r from social_account_for('messenger', '111111');
  perform pg_temp.eq(r.business_id || ' ' || r.page_id || ' ' || r.token, biz || ' 111111 PAGE-TOKEN', 'account lookup with token');
  perform pg_temp.eq((select token from social_account_of(biz, 'instagram')), 'PAGE-TOKEN', 'reply account');

  -- a first Messenger message creates a customer and a human-handled conversation
  c1 := record_social_message(biz, 'messenger', '5550001', 'mid.1', 'in', 'Do you have cement?', '{}', 'Tumelo Kgosi');
  perform pg_temp.eq((select channel || ' ' || wa_id || ' ' || mode || ' ' || unread_count from conversations where id = c1), 'messenger fb:5550001 human 1', 'conversation');
  perform pg_temp.eq((select name || ' ' || source || ' ' || messenger_id || ' ' || (wa_id is null) from customers where messenger_id = '5550001'), 'Tumelo Kgosi messenger 5550001 true', 'customer, no WhatsApp id (so no broadcasts)');
  -- Meta retries: no duplicate
  perform pg_temp.eq(record_social_message(biz, 'messenger', '5550001', 'mid.1', 'in', 'Do you have cement?', '{}'), null::uuid, 'duplicate ignored');
  -- a reply typed in Meta's own app (echo) shows in the thread but isn't unread
  perform record_social_message(biz, 'messenger', '5550001', 'mid.2', 'out', 'Yes, P95', '{}');
  perform pg_temp.eq((select unread_count from conversations where id = c1), 1, 'echo not unread');
  perform pg_temp.eq((select string_agg(direction || ':' || body, ' | ' order by id) from wa_messages where conversation_id = c1), 'in:Do you have cement? | out:Yes, P95', 'thread');

  -- Instagram: same digits as a WhatsApp number can't collide; the name arrives later
  insert into customers (business_id, name, wa_id) values (biz, 'WA person', '5550001');
  c2 := record_social_message(biz, 'instagram', '5550001', 'mid.3', 'in', 'hi', '{}');
  perform pg_temp.eq((select wa_id from conversations where id = c2), 'ig:5550001', 'prefixed address');
  perform pg_temp.eq((select name from customers where instagram_id = '5550001'), 'Instagram user', 'placeholder name');
  perform record_social_message(biz, 'instagram', '5550001', 'mid.4', 'in', 'hello?', '{}', null, 'lesedi.bw');
  perform pg_temp.eq((select name || ' ' || instagram_username from customers where instagram_id = '5550001'), '@lesedi.bw lesedi.bw', 'name from username');
  perform pg_temp.eq((select unread_count from conversations where id = c2), 2, 'unread counts');
end $$;

rollback;
\o
\echo 'social inbox: all assertions passed'
