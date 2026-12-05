-- Morekisi weeks 5–8: customer ordering, approvals, cash-up/summary bookkeeping
-- Depends on 0001–0006

-- ───────────────────────── Orders: delivery area and fee chosen by the customer ─────────────────────────
alter table orders add column delivery_area text;

drop function place_order(uuid, uuid, fulfilment_type, text, double precision, double precision, text);

/**
 * Customer checks out their cart. The delivery fee comes from the shop's delivery areas
 * (null = area not listed: staff set the fee when approving).
 */
create function place_order(
  p_business uuid, p_customer uuid, p_fulfilment fulfilment_type,
  p_delivery_area text default null, p_delivery_fee bigint default null,
  p_address text default null, p_lat double precision default null, p_lng double precision default null,
  p_note text default null
) returns orders
language plpgsql as $$
declare
  b       businesses;
  c       carts;
  o       orders;
  v_items bigint;
  v_fee   bigint := case when p_fulfilment = 'delivery' then coalesce(p_delivery_fee, 0) else 0 end;
begin
  select * into b from businesses where id = p_business;
  select * into c from carts where customer_id = p_customer and business_id = p_business;
  if not found or not exists (select 1 from cart_items where cart_id = c.id) then
    raise exception 'cart is empty';
  end if;

  insert into orders (business_id, order_no, customer_id, status, fulfilment, delivery_area,
                      delivery_address, delivery_lat, delivery_lng, delivery_fee, items_total, total, customer_note)
  values (p_business, next_doc_no(p_business, 'ORD'), p_customer,
          case when b.require_order_approval then 'pending_approval' else 'confirmed' end::order_status,
          p_fulfilment, p_delivery_area, p_address, p_lat, p_lng, v_fee, 0, 0, p_note)
  returning * into o;

  insert into order_items (order_id, product_id, description, qty, unit_price, line_total)
  select o.id, p.id, p.name, ci.qty, p.sell_price, round(ci.qty * p.sell_price)
  from cart_items ci join products p on p.id = ci.product_id
  where ci.cart_id = c.id and p.active;

  select coalesce(sum(line_total), 0) into v_items from order_items where order_id = o.id;
  update orders set items_total = v_items, total = v_items + v_fee where id = o.id returning * into o;

  delete from cart_items where cart_id = c.id;
  return o;
end $$;

/** Sets a cart line (creates the cart if needed). qty <= 0 removes the line. Returns the cart id. */
create function cart_set_item(p_business uuid, p_customer uuid, p_product uuid, p_qty numeric) returns uuid
language plpgsql as $$
declare v_cart uuid;
begin
  insert into carts (business_id, customer_id) values (p_business, p_customer)
  on conflict (customer_id) do update set updated_at = now()
  returning id into v_cart;
  if p_qty <= 0 then
    delete from cart_items where cart_id = v_cart and product_id = p_product;
  else
    insert into cart_items (cart_id, product_id, qty) values (v_cart, p_product, p_qty)
    on conflict (cart_id, product_id) do update set qty = excluded.qty;
  end if;
  return v_cart;
end $$;

-- ───────────────────────── Owner approvals (big discounts, large credit sales) ─────────────────────────
create type approval_status as enum ('pending', 'approved', 'rejected', 'expired');

create table approvals (
  id           uuid primary key default gen_random_uuid(),
  business_id  uuid not null references businesses(id) on delete cascade,
  requested_by uuid not null references business_users(id) on delete cascade,
  kind         text not null,               -- 'sale' (drafts that need the owner's OK)
  payload      jsonb not null,               -- the confirmed draft, executed as the requester on approval
  summary      text not null,
  reason       text not null,                -- why approval is needed
  status       approval_status not null default 'pending',
  decided_by   uuid references business_users(id),
  decided_at   timestamptz,
  created_at   timestamptz not null default now()
);
create index approvals_pending on approvals (business_id, created_at desc) where status = 'pending';

alter table approvals enable row level security;
create policy tenant_isolation on approvals using (business_id in (select my_business_ids()));
revoke insert, update, delete on approvals from anon, authenticated;

-- ───────────────────────── Evening summary bookkeeping ─────────────────────────
alter table businesses add column last_summary_on date;

revoke execute on function place_order, cart_set_item from public, anon, authenticated;
