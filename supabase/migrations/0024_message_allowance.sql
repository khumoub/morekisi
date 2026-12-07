-- Monthly WhatsApp message allowances and Meta cost estimates
--
-- Since 1 October 2026 Meta charges per message: marketing, utility and authentication templates
-- each at their own rate, and free-form replies inside the 24-hour window ("service") free for the
-- first 1,000 per number per month, then at the utility rate. Each message a shop sends is counted
-- by category so the billing page can show an estimate, and plans get a monthly allowance. Over the
-- allowance only promotions stop; replies, order updates and reminders keep working.
-- Messenger / Instagram messages are counted separately (Meta doesn't charge for them).

alter table usage_monthly
  add column wa_service        integer not null default 0,
  add column wa_marketing      integer not null default 0,
  add column wa_utility        integer not null default 0,
  add column wa_authentication integer not null default 0,
  add column social_in         integer not null default 0,
  add column social_out        integer not null default 0,
  add column warned_80_at      timestamptz,
  add column warned_100_at     timestamptz;

alter table plans add column message_allowance integer check (message_allowance is null or message_allowance >= 0);  -- WhatsApp messages sent per month; null = unlimited
update plans set message_allowance = case code when 'trial' then 500 when 'starter' then 1000 when 'growth' then 4000 when 'pro' then 15000 end;

/** Meta's prices for the shops' market (Botswana is in "Rest of Africa"), editable by the platform admin. */
create table meta_pricing (
  id                  integer primary key default 1 check (id = 1),
  market              text not null default 'Rest of Africa',
  marketing_usd       numeric(10, 5) not null default 0.0259,
  utility_usd         numeric(10, 5) not null default 0.0046,
  authentication_usd  numeric(10, 5) not null default 0.0046,
  free_service        integer not null default 1000,      -- free service messages per number per month
  usd_to_bwp          numeric(10, 4) not null default 13.6,
  updated_at          timestamptz not null default now()
);
insert into meta_pricing default values;
alter table meta_pricing enable row level security;
revoke all on meta_pricing from anon, authenticated;

create or replace function bump_usage(p_business uuid, p_kind text, p_n integer default 1) returns void
language plpgsql security definer set search_path = public as $$
begin
  if p_kind not in ('messages_in', 'messages_out', 'ai_calls', 'wa_service', 'wa_marketing', 'wa_utility',
                    'wa_authentication', 'social_in', 'social_out') then
    raise exception 'unknown usage kind %', p_kind;
  end if;
  execute format(
    'insert into usage_monthly (business_id, month, %1$I) values ($1, usage_month(), $2)
     on conflict (business_id, month) do update set %1$I = usage_monthly.%1$I + excluded.%1$I', p_kind)
  using p_business, p_n;
end $$;

/** Which Meta price an outgoing WhatsApp message falls under. */
create function wa_message_category(p_payload jsonb) returns text
language sql immutable as $$
  select case
    when p_payload->>'type' <> 'template' or p_payload->>'type' is null then 'service'
    when p_payload->>'category' in ('marketing', 'utility', 'authentication') then p_payload->>'category'
    else 'utility' end;
$$;

create or replace function count_message_usage() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.business_id is null then return null; end if;
  if new.phone like 'fb:%' or new.phone like 'ig:%' then
    perform bump_usage(new.business_id, case when new.direction = 'in' then 'social_in' else 'social_out' end);
    return null;
  end if;
  if new.direction = 'in' then
    perform bump_usage(new.business_id, 'messages_in');
  else
    perform bump_usage(new.business_id, 'messages_out');
    -- Meta charges only what it accepted: a failed send has no message id
    if new.wa_message_id is not null then
      perform bump_usage(new.business_id, 'wa_' || wa_message_category(new.payload));
    end if;
  end if;
  return null;
end $$;

/** WhatsApp messages a shop sent this month and its allowance (null = unlimited). Server only. */
create function message_allowance(p_business uuid)
returns table (used integer, allowance integer, marketing integer)
language sql stable security definer set search_path = public as $$
  select coalesce(u.wa_service + u.wa_marketing + u.wa_utility + u.wa_authentication, 0),
         p.message_allowance,
         coalesce(u.wa_marketing, 0)
  from businesses b
  join plans p on p.code = b.plan
  left join usage_monthly u on u.business_id = b.id and u.month = usage_month()
  where b.id = p_business;
$$;

-- downgrades: a plan whose allowance this month's use already passes is still allowed (it only
-- pauses promotions), so set_plan needs no change.

revoke execute on function message_allowance, wa_message_category from public, anon, authenticated;
grant execute on function message_allowance to service_role;
