-- WhatsApp usernames (2026): people who adopt a username can hide their phone number from businesses.
-- Webhooks then identify them by a business-scoped user id ("BSUID", e.g. "US.13491208655302741918")
-- instead of — or as well as — their number. We store that id next to the phone everywhere we
-- recognise people, and learn it whenever both arrive together, so a staff member or customer is
-- still recognised after their number disappears from webhooks.
--
-- `wa_id` keeps meaning "the address we message": phone digits when we have them, otherwise the BSUID.

alter table customers      add column wa_user_id text;
alter table conversations  add column wa_user_id text;
alter table business_users add column wa_user_id text,
                           add column link_code text,              -- one-time code: staff send "join 123456" to link a hidden number
                           add column link_code_expires_at timestamptz;

create unique index customers_wa_user_id on customers (business_id, wa_user_id) where wa_user_id is not null;
create unique index conversations_wa_user_id on conversations (business_id, wa_user_id) where wa_user_id is not null;
create unique index business_users_wa_user_id on business_users (business_id, wa_user_id) where wa_user_id is not null;
create unique index business_users_link_code on business_users (business_id, link_code) where link_code is not null;

/**
 * A person's BSUID changed (they changed number, or WhatsApp re-issued it). Moves the shop's
 * records to the new id. When the new phone number is known and the old address was their phone,
 * the address follows too. Returns the number of rows updated.
 */
create function change_wa_user_id(p_business uuid, p_previous text, p_current text, p_new_phone text default null)
returns integer
language plpgsql as $$
declare n integer := 0; k integer;
begin
  if coalesce(p_previous, '') = '' or coalesce(p_current, '') = '' or p_previous = p_current then return 0; end if;
  -- a new number that already belongs to another customer is left alone (merge them by hand)
  if p_new_phone is not null and exists (select 1 from customers where business_id = p_business and wa_id = p_new_phone) then
    p_new_phone := null;
  end if;
  update customers set wa_user_id = p_current,
    wa_id = coalesce(p_new_phone, case when wa_id = p_previous then p_current else wa_id end),
    phone = case when p_new_phone is not null then '+' || p_new_phone else phone end
  where business_id = p_business and wa_user_id = p_previous
    and not exists (select 1 from customers c2 where c2.business_id = p_business and c2.wa_user_id = p_current);
  get diagnostics k = row_count; n := n + k;
  update conversations set wa_user_id = p_current,
    wa_id = case when p_new_phone is not null then p_new_phone when wa_id = p_previous then p_current else wa_id end
  where business_id = p_business and wa_user_id = p_previous
    and not exists (select 1 from conversations c2 where c2.business_id = p_business and c2.wa_user_id = p_current)
    and (p_new_phone is null or not exists (select 1 from conversations c3 where c3.business_id = p_business and c3.wa_id = p_new_phone));
  get diagnostics k = row_count; n := n + k;
  -- Staff keep their registered phone (only the owner changes that); the id just follows them.
  update business_users set wa_user_id = p_current
  where business_id = p_business and wa_user_id = p_previous
    and not exists (select 1 from business_users u2 where u2.business_id = p_business and u2.wa_user_id = p_current);
  get diagnostics k = row_count; n := n + k;
  return n;
end $$;

/** Staff link a hidden number: "join 123456" from WhatsApp. Single use; returns the staff row id or null. */
create function link_staff_by_code(p_business uuid, p_code text, p_user_id text) returns uuid
language plpgsql as $$
declare v_id uuid;
begin
  update business_users set wa_user_id = p_user_id, link_code = null, link_code_expires_at = null
  where business_id = p_business and active and link_code = p_code and link_code_expires_at > now()
    and not exists (select 1 from business_users u2 where u2.business_id = p_business and u2.wa_user_id = p_user_id)
  returning id into v_id;
  return v_id;
end $$;

-- Link codes are secrets: a staff member who could read the owner's code could link their own
-- WhatsApp as the owner. Hide them (and user ids) from the browser API; the server reads them.
revoke select on business_users from anon, authenticated;
grant select (id, business_id, auth_user_id, name, phone, role, active, created_at, commission_bp, branch_id)
  on business_users to authenticated;

revoke execute on function change_wa_user_id, link_staff_by_code from public, anon, authenticated;
