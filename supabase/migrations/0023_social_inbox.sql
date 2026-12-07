-- Facebook Messenger and Instagram Direct messages in the same inbox as WhatsApp
--
-- A shop connects its Facebook Page (and the Instagram account linked to it). Messages arrive on
-- /api/meta and land in the normal inbox, answered by people (the WhatsApp bot stays on WhatsApp).
-- Conversation addresses are prefixed ("fb:<PSID>", "ig:<IGSID>") so they can never be mistaken
-- for a WhatsApp number or collide with one.

create table social_accounts (
  id              uuid primary key default gen_random_uuid(),
  business_id     uuid not null references businesses(id) on delete cascade,
  platform        text not null check (platform in ('messenger', 'instagram')),
  external_id     text not null check (external_id ~ '^[0-9]{5,30}$'),   -- Page id / Instagram account id
  page_id         text not null check (page_id ~ '^[0-9]{5,30}$'),       -- the Page that sends (Instagram goes through its linked Page)
  name            text,
  token_secret_id uuid,                                                   -- Page access token, in Vault
  active          boolean not null default true,
  created_at      timestamptz not null default now(),
  unique (platform, external_id)
);
create unique index social_accounts_one_per_platform on social_accounts (business_id, platform) where active;

alter table social_accounts enable row level security;
create policy tenant_isolation on social_accounts using (business_id in (select my_business_ids()));
revoke insert, update, delete on social_accounts from anon, authenticated;

alter table conversations add column channel text not null default 'whatsapp' check (channel in ('whatsapp', 'messenger', 'instagram'));
alter table customers add column messenger_id text, add column instagram_id text, add column instagram_username text;
create unique index customers_messenger_id on customers (business_id, messenger_id) where messenger_id is not null;
create unique index customers_instagram_id on customers (business_id, instagram_id) where instagram_id is not null;

/** Owner connects (or updates) the shop's Facebook Page / Instagram account. The token goes into Vault. */
create function connect_social_account(
  p_business uuid, p_platform text, p_external_id text, p_page_id text, p_name text, p_token text default null
) returns uuid
language plpgsql security definer set search_path = public as $$
declare a social_accounts; v_secret uuid; v_id uuid;
begin
  if not is_owner(p_business) then raise exception 'only the owner can connect Facebook or Instagram'; end if;
  if exists (select 1 from social_accounts where platform = p_platform and external_id = p_external_id and business_id <> p_business) then
    raise exception 'this account is already connected to another business';
  end if;
  update social_accounts set active = false where business_id = p_business and platform = p_platform and external_id <> p_external_id;

  select * into a from social_accounts where platform = p_platform and external_id = p_external_id;
  if p_token is not null and p_token <> '' then
    if a.token_secret_id is not null then
      perform vault.update_secret(a.token_secret_id, p_token);
      v_secret := a.token_secret_id;
    else
      v_secret := vault.create_secret(p_token, 'meta_token_' || p_platform || '_' || p_external_id, 'Facebook Page access token');
    end if;
  else
    v_secret := a.token_secret_id;
  end if;
  if v_secret is null then raise exception 'a Page access token is needed'; end if;

  insert into social_accounts (business_id, platform, external_id, page_id, name, token_secret_id, active)
  values (p_business, p_platform, p_external_id, p_page_id, nullif(trim(p_name), ''), v_secret, true)
  on conflict (platform, external_id) do update set
    page_id = excluded.page_id, name = excluded.name, token_secret_id = excluded.token_secret_id, active = true
  returning id into v_id;
  return v_id;
end $$;

create function disconnect_social_account(p_business uuid, p_platform text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not is_owner(p_business) then raise exception 'only the owner can disconnect Facebook or Instagram'; end if;
  update social_accounts set active = false where business_id = p_business and platform = p_platform;
end $$;

/** Server only: the account an incoming webhook entry belongs to, with its decrypted token. */
create function social_account_for(p_platform text, p_external_id text)
returns table (id uuid, business_id uuid, page_id text, token text)
language sql stable security definer set search_path = public as $$
  select a.id, a.business_id, a.page_id, ds.decrypted_secret
  from social_accounts a left join vault.decrypted_secrets ds on ds.id = a.token_secret_id
  where a.platform = p_platform and a.external_id = p_external_id and a.active;
$$;

/** Server only: the active account of a shop for replying. */
create function social_account_of(p_business uuid, p_platform text)
returns table (id uuid, page_id text, token text)
language sql stable security definer set search_path = public as $$
  select a.id, a.page_id, ds.decrypted_secret
  from social_accounts a left join vault.decrypted_secrets ds on ds.id = a.token_secret_id
  where a.business_id = p_business and a.platform = p_platform and a.active;
$$;

/**
 * Server only: one incoming (or echoed) Messenger / Instagram message → customer, conversation, message.
 * p_direction 'in' = the customer wrote; 'out' = the Page replied from Meta's own apps (an echo), so the
 * inbox shows the whole chat. Returns the conversation id, or null for a duplicate delivery.
 */
create function record_social_message(
  p_business uuid, p_platform text, p_person text, p_mid text, p_direction text,
  p_text text, p_payload jsonb, p_name text default null, p_username text default null, p_at timestamptz default now()
) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_addr text := (case p_platform when 'messenger' then 'fb:' else 'ig:' end) || p_person;
  v_cust uuid;
  v_conv uuid;
begin
  if p_platform not in ('messenger', 'instagram') or p_direction not in ('in', 'out') then raise exception 'bad social message'; end if;
  if exists (select 1 from wa_messages where wa_message_id = p_mid) then return null; end if;

  if p_platform = 'messenger' then
    select id into v_cust from customers where business_id = p_business and messenger_id = p_person;
  else
    select id into v_cust from customers where business_id = p_business and instagram_id = p_person;
  end if;
  if v_cust is null then
    insert into customers (business_id, name, source, messenger_id, instagram_id, instagram_username)
    values (p_business,
            coalesce(nullif(trim(p_name), ''), case when p_username is not null then '@' || p_username end,
                     case p_platform when 'messenger' then 'Facebook user' else 'Instagram user' end),
            p_platform,
            case when p_platform = 'messenger' then p_person end,
            case when p_platform = 'instagram' then p_person end,
            p_username)
    returning id into v_cust;
  elsif p_name is not null or p_username is not null then
    -- a placeholder name gets replaced once the real one is known
    update customers set
      name = case when name in ('Facebook user', 'Instagram user') then coalesce(nullif(trim(p_name), ''), '@' || p_username, name) else name end,
      instagram_username = coalesce(p_username, instagram_username)
    where id = v_cust;
  end if;

  insert into conversations (business_id, wa_id, customer_id, channel, mode)
  values (p_business, v_addr, v_cust, p_platform, 'human')
  on conflict (business_id, wa_id) do update set customer_id = coalesce(conversations.customer_id, excluded.customer_id)
  returning id into v_conv;

  insert into wa_messages (wa_message_id, business_id, direction, phone, body, payload, conversation_id, created_at)
  values (p_mid, p_business, p_direction, v_addr, p_text, p_payload, v_conv, p_at)
  on conflict (wa_message_id) do nothing;

  if p_direction = 'in' then
    update conversations set unread_count = unread_count + 1, last_inbound_at = greatest(coalesce(last_inbound_at, p_at), p_at), updated_at = now()
    where id = v_conv;
    update customers set last_seen_at = now() where id = v_cust;
  else
    update conversations set updated_at = now() where id = v_conv;
  end if;
  return v_conv;
end $$;

revoke execute on function connect_social_account, disconnect_social_account from public, anon;
grant execute on function connect_social_account, disconnect_social_account to authenticated;
revoke execute on function social_account_for, social_account_of, record_social_message from public, anon, authenticated;
grant execute on function social_account_for, social_account_of, record_social_message to service_role;
