-- Phase 2: payment reminders, broadcasts (promotions), opt-out
alter table customers
  add column opted_out_at     timestamptz,     -- replied STOP: no reminders or promotions
  add column last_reminded_at timestamptz;

alter table businesses
  add column reminders_enabled     boolean not null default false,
  add column reminder_every_days   integer not null default 7 check (reminder_every_days between 1 and 90),
  add column reminder_min_balance  bigint  not null default 10000;   -- P100

create type campaign_status as enum ('draft', 'sent');

create table campaigns (
  id          uuid primary key default gen_random_uuid(),
  business_id uuid not null references businesses(id) on delete cascade,
  name        text not null,
  message     text not null,
  segment     jsonb not null,                 -- {"kind":"all"|"tag"|"owing"|"recent"|"lapsed","tag"?,"days"?}
  status      campaign_status not null default 'draft',
  sent_count  integer not null default 0,
  skipped_count integer not null default 0,
  created_by  uuid references business_users(id),
  created_at  timestamptz not null default now(),
  sent_at     timestamptz
);

create table campaign_recipients (
  campaign_id uuid not null references campaigns(id) on delete cascade,
  customer_id uuid not null references customers(id) on delete cascade,
  status      text not null,                   -- sent | failed | skipped
  sent_at     timestamptz not null default now(),
  primary key (campaign_id, customer_id)
);

alter table campaigns enable row level security;
create policy tenant_isolation on campaigns using (business_id in (select my_business_ids()));
alter table campaign_recipients enable row level security;
create policy tenant_isolation on campaign_recipients
  using (campaign_id in (select id from campaigns where business_id in (select my_business_ids())));
revoke insert, update, delete on campaigns, campaign_recipients from anon, authenticated;
