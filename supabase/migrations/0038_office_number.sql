-- The Morekisi office number: one shared WhatsApp number that owners and staff can message from the
-- day they sign up, before (or instead of) connecting their shop's own number. Morekisi knows them
-- by their phone number. Someone who works in several businesses picks one; the choice is kept here.
-- Customers still use the shop's own number.

create table office_choices (
  wa_id       text primary key,                -- the sender as WhatsApp gives it
  business_id uuid not null references businesses on delete cascade,
  updated_at  timestamptz not null default now()
);

alter table office_choices enable row level security;
revoke all on office_choices from anon, authenticated;
