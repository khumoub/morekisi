-- Offline till: the counter keeps selling without internet (power cuts, weak signal) and sends the
-- sales when it's back online. Every till sale carries a reference made on the device, so a sale
-- that is sent twice (the reply was lost, the tab was reopened) is only recorded once. A sale made
-- offline keeps the time it was made, so it lands on the right day's cash-up and reports.

alter table sales add column client_ref uuid;
create unique index sales_client_ref on sales (business_id, client_ref) where client_ref is not null;

/**
 * create_sale, once per client reference. Returns the sale and whether it already existed.
 * p_sold_at: when the sale was made on the device (null = now). A clock running ahead is
 * treated as now; a sale more than 30 days old is refused (look into it rather than backdate).
 */
create function create_sale_once(
  p_business uuid, p_user uuid, p_customer uuid, p_method payment_method, p_items jsonb,
  p_client_ref uuid, p_sold_at timestamptz default null
) returns table (sale sales, already boolean)
language plpgsql as $$
declare s sales; v_at timestamptz := least(coalesce(p_sold_at, now()), now());
begin
  if p_client_ref is null then raise exception 'missing sale reference'; end if;
  if v_at < now() - interval '30 days' then raise exception 'this sale is more than 30 days old; record it by hand'; end if;
  -- two uploads of the same sale at the same moment: the second waits, then finds the first
  perform pg_advisory_xact_lock(hashtextextended(p_business::text || p_client_ref::text, 0));
  select * into s from sales where business_id = p_business and client_ref = p_client_ref;
  if found then return query select s, true; return; end if;

  s := create_sale(p_business, p_user, p_customer, p_method, p_items, 'dashboard');
  -- a sale made earlier while offline keeps its own time (more than a minute ago)
  if v_at < now() - interval '1 minute' then
    update stock_movements set created_at = v_at where sale_id = s.id;
    update sales set created_at = v_at, client_ref = p_client_ref where id = s.id returning * into s;
  else
    update sales set client_ref = p_client_ref where id = s.id returning * into s;
  end if;
  return query select s, false;
end $$;
revoke execute on function create_sale_once from public, anon, authenticated;
