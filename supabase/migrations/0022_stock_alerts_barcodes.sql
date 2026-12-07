-- Back-in-stock alerts and barcodes
--
-- A customer who finds a product out of stock can ask to be told when it's back
-- ("🔔 Tell me when it's in"). When stock arrives, the shop messages them once.
create table stock_alerts (
  id          uuid primary key default gen_random_uuid(),
  business_id uuid not null references businesses(id) on delete cascade,
  customer_id uuid not null references customers(id) on delete cascade,
  product_id  uuid not null references products(id) on delete cascade,
  created_at  timestamptz not null default now(),
  notified_at timestamptz,
  cancelled_at timestamptz             -- expired (30 days) or the customer bought it anyway
);
-- one open request per customer and product
create unique index stock_alerts_open on stock_alerts (customer_id, product_id) where notified_at is null and cancelled_at is null;
create index stock_alerts_business_open on stock_alerts (business_id) where notified_at is null and cancelled_at is null;

/** Open requests for products that are available again, with what's needed to message the customer. */
create function due_stock_alerts(p_business uuid)
returns table (alert_id uuid, customer_id uuid, customer_name text, wa_id text, last_inbound_at timestamptz,
               product_id uuid, product_name text, unit text, price bigint, available numeric)
language sql stable as $$
  select a.id, c.id, c.name, c.wa_id,
         (select max(v.last_inbound_at) from conversations v where v.business_id = a.business_id and v.customer_id = c.id),
         p.id, p.name, p.unit, p.sell_price, ps.available
  from stock_alerts a
  join customers c on c.id = a.customer_id
  join products p on p.id = a.product_id and p.active and p.show_in_shop
  join product_stock ps on ps.product_id = p.id
  where a.business_id = p_business and a.notified_at is null and a.cancelled_at is null
    and c.wa_id is not null and ps.available > 0
  order by a.created_at;
$$;

/** Requests older than 30 days lapse, so customers aren't surprised months later. */
create function expire_stock_alerts(p_business uuid) returns integer
language sql as $$
  with x as (
    update stock_alerts set cancelled_at = now()
    where business_id = p_business and notified_at is null and cancelled_at is null and created_at < now() - interval '30 days'
    returning 1)
  select count(*)::int from x;
$$;

alter table stock_alerts enable row level security;
create policy tenant_isolation on stock_alerts using (business_id in (select my_business_ids()));
revoke insert, update, delete on stock_alerts from anon, authenticated;
revoke execute on function due_stock_alerts, expire_stock_alerts from public, anon, authenticated;

-- ───────────────────────── Barcodes ─────────────────────────
alter table products add column barcode text check (barcode is null or barcode ~ '^[0-9A-Za-z-]{4,40}$');
create unique index products_barcode on products (business_id, barcode) where barcode is not null;
grant select (barcode) on products to authenticated;   -- products uses column-level grants (0004)
