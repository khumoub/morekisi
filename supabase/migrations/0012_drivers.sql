-- Phase 2: delivery drivers
alter type user_role add value if not exists 'driver';

alter table orders
  add column driver_id      uuid references business_users(id),
  add column picked_up_at   timestamptz,
  add column proof_media_id text;           -- WhatsApp media id of the driver's delivery photo

-- Drivers work only on WhatsApp: they get no dashboard access to the shop's data.
-- (role::text: the new enum value can't be used as a literal in the same transaction that adds it)
create or replace function my_business_ids() returns setof uuid
language sql stable security definer set search_path = public as $$
  select business_id from business_users where auth_user_id = auth.uid() and active and role::text <> 'driver';
$$;
