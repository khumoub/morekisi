-- WhatsApp Flows: the checkout form (delivery or collection, area and address on one screen).
-- The Flow lives in the shop's WhatsApp Business Account; Morekisi only keeps its id. Without one,
-- the bot asks the checkout questions one by one, as before.

alter table wa_accounts add column checkout_flow_id text check (checkout_flow_id is null or checkout_flow_id ~ '^[A-Za-z0-9_-]{1,64}$');

create function set_checkout_flow(p_business uuid, p_flow_id text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not is_owner(p_business) then raise exception 'only the owner can change the checkout form'; end if;
  update wa_accounts set checkout_flow_id = nullif(trim(p_flow_id), '') where business_id = p_business and active;
  if not found then raise exception 'connect a WhatsApp number first'; end if;
end $$;

revoke execute on function set_checkout_flow from public, anon;
grant execute on function set_checkout_flow to authenticated;
