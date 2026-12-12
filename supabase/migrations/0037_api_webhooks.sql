-- Public API and webhooks, so shops can connect Morekisi to their POS, ERP, accounting or CRM.
--
-- API keys: owners create them in Settings → Integrations. Only a SHA-256 hash of each key is kept;
-- the key itself is shown once. Each key has scopes (what it may read or change) and is rate limited.
--
-- Webhooks: when something happens (a sale, a payment, a new order...) an event is written to
-- webhook_events with one row per subscribed endpoint in webhook_deliveries, in the same
-- transaction as the change, so nothing is lost. The app sends pending deliveries (signed with the
-- endpoint's secret) and retries failures with growing gaps.
--
-- The api_*_json functions give the one JSON shape of each object, used by both the API and webhooks.
-- Everything here is used only by the server (service role): no access for signed-in users.

-- ---------------------------------------------------------------------------------------------
-- API keys and rate limiting

create table api_keys (
  id           uuid primary key default gen_random_uuid(),
  business_id  uuid not null references businesses on delete cascade,
  name         text not null check (length(name) between 1 and 80),
  prefix       text not null,                 -- the first characters, to tell keys apart in lists
  key_hash     text not null unique,          -- sha256 (hex) of the whole key
  scopes       text[] not null check (array_length(scopes, 1) > 0 and scopes <@ array[
                 'products:read', 'products:write', 'stock:write', 'customers:read', 'customers:write',
                 'sales:read', 'sales:write', 'payments:read', 'payments:write', 'orders:read']),
  created_by   uuid not null references business_users,
  created_at   timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at   timestamptz
);
create index api_keys_business on api_keys (business_id);

create table api_usage (
  key_id uuid not null references api_keys on delete cascade,
  minute timestamptz not null,
  hits   integer not null default 0,
  primary key (key_id, minute)
);

/**
 * Finds the key for a request, counts the request against this minute's limit and returns what
 * the server needs to decide (no row: unknown or revoked key).
 */
create function api_authenticate(p_hash text)
returns table (key_id uuid, business_id uuid, user_id uuid, scopes text[], hits integer,
               plan text, status text, trial_ends_at timestamptz, paid_until timestamptz,
               country text, timezone text, business_name text)
language plpgsql as $$
declare k api_keys; v_hits integer;
begin
  select * into k from api_keys where key_hash = p_hash and revoked_at is null;
  if not found then return; end if;
  insert into api_usage (key_id, minute, hits) values (k.id, date_trunc('minute', now()), 1)
  on conflict on constraint api_usage_pkey do update set hits = api_usage.hits + 1
  returning api_usage.hits into v_hits;
  update api_keys set last_used_at = now()
  where id = k.id and (last_used_at is null or last_used_at < now() - interval '1 minute');
  return query
    select k.id, k.business_id, k.created_by, k.scopes, v_hits, b.plan, b.status::text, b.trial_ends_at,
           b.paid_until, b.country, b.timezone, b.name
    from businesses b where b.id = k.business_id;
end $$;

-- ---------------------------------------------------------------------------------------------
-- Webhooks

create table webhook_endpoints (
  id             uuid primary key default gen_random_uuid(),
  business_id    uuid not null references businesses on delete cascade,
  url            text not null check (url ~ '^https?://' and length(url) <= 500),
  description    text,
  events         text[] not null check (array_length(events, 1) > 0),
  secret         text not null,
  active         boolean not null default true,
  failing_since  timestamptz,                 -- first failure since the last success
  disabled_reason text,
  created_by     uuid references business_users,
  created_at     timestamptz not null default now()
);
create index webhook_endpoints_business on webhook_endpoints (business_id) where active;

create table webhook_events (
  id          uuid primary key default gen_random_uuid(),
  business_id uuid not null references businesses on delete cascade,
  type        text not null,
  data        jsonb not null,
  created_at  timestamptz not null default now()
);
create index webhook_events_business on webhook_events (business_id, created_at desc);

create table webhook_deliveries (
  id              bigint generated always as identity primary key,
  endpoint_id     uuid not null references webhook_endpoints on delete cascade,
  event_id        uuid not null references webhook_events on delete cascade,
  status          text not null default 'pending' check (status in ('pending', 'delivered', 'failed')),
  attempts        integer not null default 0,
  next_attempt_at timestamptz not null default now(),
  last_status     integer,
  last_error      text,
  delivered_at    timestamptz,
  created_at      timestamptz not null default now()
);
create index webhook_deliveries_due on webhook_deliveries (next_attempt_at) where status = 'pending';
create index webhook_deliveries_endpoint on webhook_deliveries (endpoint_id, created_at desc);

/** Records an event for every active endpoint that asked for it. Cheap when nobody listens. */
create function emit_event(p_business uuid, p_type text, p_data jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  if not exists (select 1 from webhook_endpoints where business_id = p_business and active and p_type = any (events)) then
    return;
  end if;
  insert into webhook_events (business_id, type, data) values (p_business, p_type, p_data) returning id into v_id;
  insert into webhook_deliveries (endpoint_id, event_id)
  select id, v_id from webhook_endpoints where business_id = p_business and active and p_type = any (events);
end $$;

/**
 * Hands out deliveries that are due, each with its endpoint and event. A claimed delivery is not
 * handed out again for two minutes, so two senders running at once don't send it twice.
 */
create function claim_webhook_deliveries(p_limit integer default 50)
returns table (delivery_id bigint, attempts integer, endpoint_id uuid, url text, secret text,
               event_id uuid, event_type text, event_data jsonb, event_created_at timestamptz,
               business_id uuid, country text)
language sql as $$
  with due as (
    select d.id from webhook_deliveries d
    join webhook_endpoints e on e.id = d.endpoint_id and e.active
    where d.status = 'pending' and d.next_attempt_at <= now()
    order by d.next_attempt_at
    limit p_limit
    for update of d skip locked
  ), claimed as (
    update webhook_deliveries d set next_attempt_at = now() + interval '2 minutes'
    from due where d.id = due.id
    returning d.*
  )
  select c.id, c.attempts, e.id, e.url, e.secret, ev.id, ev.type, ev.data, ev.created_at, e.business_id, b.country
  from claimed c
  join webhook_endpoints e on e.id = c.endpoint_id
  join webhook_events ev on ev.id = c.event_id
  join businesses b on b.id = e.business_id;
$$;

/**
 * The result of one attempt. Failures are retried after 1 min, 5 min, 30 min, 2 h, 6 h, 12 h and
 * 24 h, then given up. An endpoint that has failed everything for 3 days is switched off.
 */
create function finish_webhook_delivery(p_delivery bigint, p_ok boolean, p_status integer, p_error text)
returns void
language plpgsql as $$
declare
  d webhook_deliveries;
  v_gaps interval[] := array['1 minute', '5 minutes', '30 minutes', '2 hours', '6 hours', '12 hours', '24 hours']::interval[];
begin
  update webhook_deliveries set attempts = attempts + 1 where id = p_delivery returning * into d;
  if not found then return; end if;
  if p_ok then
    update webhook_deliveries set status = 'delivered', delivered_at = now(), last_status = p_status, last_error = null
    where id = p_delivery;
    update webhook_endpoints set failing_since = null where id = d.endpoint_id;
    return;
  end if;
  update webhook_deliveries
  set last_status = p_status, last_error = left(p_error, 500),
      status = case when d.attempts > array_length(v_gaps, 1) then 'failed' else 'pending' end,
      next_attempt_at = case when d.attempts > array_length(v_gaps, 1) then next_attempt_at else now() + v_gaps[d.attempts] end
  where id = p_delivery;
  update webhook_endpoints set failing_since = coalesce(failing_since, now()) where id = d.endpoint_id;
  update webhook_endpoints
  set active = false, disabled_reason = 'Every delivery failed for 3 days'
  where id = d.endpoint_id and failing_since < now() - interval '3 days';
end $$;

-- ---------------------------------------------------------------------------------------------
-- One JSON shape per object (amounts are integers in the currency's minor unit, e.g. thebe)

create function api_product_json(p_id uuid) returns jsonb
language sql stable as $$
  select jsonb_build_object(
    'object', 'product', 'id', p.id, 'name', p.name, 'sku', p.sku, 'barcode', p.barcode, 'unit', p.unit,
    'kind', p.kind, 'category', c.name, 'price', p.sell_price, 'trade_price', p.trade_price,
    'cost_price', p.cost_price, 'reorder_level', p.reorder_level, 'track_stock', p.track_stock,
    'active', p.active, 'show_in_shop', p.show_in_shop,
    'stock', case when p.track_stock then jsonb_build_object('on_hand', s.on_hand, 'available', s.available, 'low', s.low_stock) end,
    'created_at', p.created_at)
  from products p
  left join categories c on c.id = p.category_id
  left join product_stock s on s.product_id = p.id
  where p.id = p_id;
$$;

create function api_customer_json(p_id uuid) returns jsonb
language sql stable as $$
  select jsonb_build_object(
    'object', 'customer', 'id', c.id, 'name', c.name, 'phone', c.phone, 'company', c.company,
    'tags', to_jsonb(c.tags), 'trade', c.trade, 'credit_limit', c.credit_limit,
    'balance', coalesce(b.balance, 0), 'notes', c.notes, 'source', c.source, 'created_at', c.created_at)
  from customers c
  left join customer_balances b on b.customer_id = c.id
  where c.id = p_id;
$$;

create function api_sale_json(p_id uuid) returns jsonb
language sql stable as $$
  select jsonb_build_object(
    'object', 'sale', 'id', s.id, 'number', s.invoice_no, 'kind', s.kind, 'status', s.status,
    'customer', case when c.id is not null then jsonb_build_object('id', c.id, 'name', c.name) end,
    'payment_method', s.payment_method, 'channel', s.channel,
    'subtotal_excl_vat', s.subtotal_excl, 'vat', s.vat_amount, 'total', s.total,
    'credit_for', s.credit_for, 'return_reason', s.return_reason, 'void_reason', s.void_reason,
    'reference', s.client_ref, 'branch_id', s.branch_id, 'served_by', u.name, 'created_at', s.created_at,
    'items', coalesce((
      select jsonb_agg(jsonb_build_object(
        'product_id', i.product_id, 'description', i.description, 'qty', i.qty,
        'unit_price', i.unit_price, 'list_price', i.list_price, 'line_total', i.line_total) order by i.id)
      from sale_items i where i.sale_id = s.id), '[]'::jsonb))
  from sales s
  left join customers c on c.id = s.customer_id
  left join business_users u on u.id = s.created_by
  where s.id = p_id;
$$;

create function api_payment_json(p_id uuid) returns jsonb
language sql stable as $$
  select jsonb_build_object(
    'object', 'payment', 'id', p.id, 'number', p.receipt_no,
    'customer', jsonb_build_object('id', c.id, 'name', c.name),
    'amount', p.amount, 'method', p.method, 'reference', p.reference, 'created_at', p.created_at)
  from payments p join customers c on c.id = p.customer_id
  where p.id = p_id;
$$;

create function api_order_json(p_id uuid) returns jsonb
language sql stable as $$
  select jsonb_build_object(
    'object', 'order', 'id', o.id, 'number', o.order_no, 'status', o.status, 'fulfilment', o.fulfilment,
    'channel', o.channel, 'customer', case when c.id is not null then jsonb_build_object('id', c.id, 'name', c.name, 'phone', c.phone) end,
    'delivery_area', o.delivery_area, 'delivery_address', o.delivery_address, 'delivery_fee', o.delivery_fee,
    'items_total', o.items_total, 'total', o.total, 'paid_online', o.paid_online, 'customer_note', o.customer_note,
    'sale_id', o.sale_id, 'created_at', o.created_at, 'updated_at', o.updated_at,
    'items', coalesce((
      select jsonb_agg(jsonb_build_object('product_id', i.product_id, 'description', i.description, 'qty', i.qty,
                                          'unit_price', i.unit_price, 'line_total', i.line_total) order by i.id)
      from order_items i where i.order_id = o.id), '[]'::jsonb))
  from orders o left join customers c on c.id = o.customer_id
  where o.id = p_id;
$$;

/**
 * One page of a list, newest first. p_after is the id of the last object on the previous page.
 * Filters (all optional): from / to (created_at), active (products), phone (customers),
 * status (orders), customer_id (sales, payments).
 */
create function api_list(p_business uuid, p_resource text, p_limit integer, p_after uuid, p_filters jsonb default '{}')
returns setof jsonb
language plpgsql stable as $$
declare
  v_from timestamptz := (p_filters->>'from')::timestamptz;
  v_to   timestamptz := (p_filters->>'to')::timestamptz;
  v_customer uuid := (p_filters->>'customer_id')::uuid;
begin
  if p_resource = 'products' then
    return query
      select api_product_json(p.id) from products p
      where p.business_id = p_business
        and (p_filters->>'active' is null or p.active = (p_filters->>'active')::boolean)
        and (p_after is null or (p.created_at, p.id) < (select created_at, id from products where id = p_after))
      order by p.created_at desc, p.id desc limit p_limit;
  elsif p_resource = 'customers' then
    return query
      select api_customer_json(c.id) from customers c
      where c.business_id = p_business
        and (p_filters->>'phone' is null or c.phone = p_filters->>'phone')
        and (v_from is null or c.created_at >= v_from) and (v_to is null or c.created_at < v_to)
        and (p_after is null or (c.created_at, c.id) < (select created_at, id from customers where id = p_after))
      order by c.created_at desc, c.id desc limit p_limit;
  elsif p_resource = 'sales' then
    return query
      select api_sale_json(s.id) from sales s
      where s.business_id = p_business
        and (v_customer is null or s.customer_id = v_customer)
        and (v_from is null or s.created_at >= v_from) and (v_to is null or s.created_at < v_to)
        and (p_after is null or (s.created_at, s.id) < (select created_at, id from sales where id = p_after))
      order by s.created_at desc, s.id desc limit p_limit;
  elsif p_resource = 'payments' then
    return query
      select api_payment_json(p.id) from payments p
      where p.business_id = p_business
        and (v_customer is null or p.customer_id = v_customer)
        and (v_from is null or p.created_at >= v_from) and (v_to is null or p.created_at < v_to)
        and (p_after is null or (p.created_at, p.id) < (select created_at, id from payments where id = p_after))
      order by p.created_at desc, p.id desc limit p_limit;
  elsif p_resource = 'orders' then
    return query
      select api_order_json(o.id) from orders o
      where o.business_id = p_business
        and (p_filters->>'status' is null or o.status::text = p_filters->>'status')
        and (v_from is null or o.created_at >= v_from) and (v_to is null or o.created_at < v_to)
        and (p_after is null or (o.created_at, o.id) < (select created_at, id from orders where id = p_after))
      order by o.created_at desc, o.id desc limit p_limit;
  else
    raise exception 'unknown resource %', p_resource;
  end if;
end $$;

-- ---------------------------------------------------------------------------------------------
-- Events. Sales, payments, orders and stock changes are sent when the transaction commits
-- (deferred triggers), so a sale's lines and totals are complete. A problem here must never stop a
-- sale, so errors only raise a warning. They run as the owner (security definer): the people
-- making the change can't read the webhook tables.

create function webhook_sales_trg() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  begin
    if tg_op = 'INSERT' then
      perform emit_event(new.business_id, case when new.kind = 'credit_note' then 'return.created' else 'sale.created' end, api_sale_json(new.id));
    elsif new.status = 'void' and old.status is distinct from 'void' then
      perform emit_event(new.business_id, 'sale.voided', api_sale_json(new.id));
    end if;
  exception when others then
    raise warning 'webhook event for sale % not recorded: %', new.id, sqlerrm;
  end;
  return null;
end $$;
create constraint trigger webhook_sales_insert after insert on sales deferrable initially deferred
  for each row execute function webhook_sales_trg();
create trigger webhook_sales_update after update of status on sales
  for each row execute function webhook_sales_trg();

create function webhook_payments_trg() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  begin
    perform emit_event(new.business_id, 'payment.received', api_payment_json(new.id));
  exception when others then
    raise warning 'webhook event for payment % not recorded: %', new.id, sqlerrm;
  end;
  return null;
end $$;
create constraint trigger webhook_payments_insert after insert on payments deferrable initially deferred
  for each row execute function webhook_payments_trg();

create function webhook_orders_trg() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  begin
    if tg_op = 'INSERT' then
      perform emit_event(new.business_id, 'order.created', api_order_json(new.id));
    elsif new.status is distinct from old.status then
      perform emit_event(new.business_id, 'order.updated', api_order_json(new.id) || jsonb_build_object('previous_status', old.status));
    end if;
  exception when others then
    raise warning 'webhook event for order % not recorded: %', new.id, sqlerrm;
  end;
  return null;
end $$;
create constraint trigger webhook_orders_insert after insert on orders deferrable initially deferred
  for each row execute function webhook_orders_trg();
create trigger webhook_orders_update after update of status on orders
  for each row execute function webhook_orders_trg();

create function webhook_customers_trg() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  begin
    if tg_op = 'INSERT' then
      perform emit_event(new.business_id, 'customer.created', api_customer_json(new.id));
    elsif (new.name, new.phone, new.company, new.tags, new.trade, new.credit_limit, new.notes)
          is distinct from (old.name, old.phone, old.company, old.tags, old.trade, old.credit_limit, old.notes) then
      perform emit_event(new.business_id, 'customer.updated', api_customer_json(new.id));
    end if;
  exception when others then
    raise warning 'webhook event for customer % not recorded: %', new.id, sqlerrm;
  end;
  return null;
end $$;
create trigger webhook_customers after insert or update on customers
  for each row execute function webhook_customers_trg();

create function webhook_products_trg() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  begin
    if tg_op = 'INSERT' then
      perform emit_event(new.business_id, 'product.created', api_product_json(new.id));
    elsif (new.name, new.sku, new.barcode, new.unit, new.sell_price, new.trade_price, new.active, new.category_id, new.reorder_level)
          is distinct from (old.name, old.sku, old.barcode, old.unit, old.sell_price, old.trade_price, old.active, old.category_id, old.reorder_level) then
      perform emit_event(new.business_id, 'product.updated', api_product_json(new.id));
    end if;
  exception when others then
    raise warning 'webhook event for product % not recorded: %', new.id, sqlerrm;
  end;
  return null;
end $$;
create trigger webhook_products after insert or update on products
  for each row execute function webhook_products_trg();

/** stock.changed after every movement; stock.low when a product goes down to its reorder level. */
create function webhook_stock_trg() returns trigger
language plpgsql security definer set search_path = public as $$
declare s product_stock;
begin
  begin
    select * into s from product_stock where product_id = new.product_id;
    if not found or not s.track_stock then return null; end if;
    perform emit_event(new.business_id, 'stock.changed', jsonb_build_object(
      'object', 'stock', 'product_id', s.product_id, 'name', s.name, 'unit', s.unit, 'change', new.qty,
      'reason', new.type, 'branch_id', new.branch_id, 'on_hand', s.on_hand, 'available', s.available));
    if new.qty < 0 and s.available <= s.reorder_level and s.available - new.qty > s.reorder_level then
      perform emit_event(new.business_id, 'stock.low', jsonb_build_object(
        'object', 'stock', 'product_id', s.product_id, 'name', s.name, 'unit', s.unit,
        'on_hand', s.on_hand, 'available', s.available, 'reorder_level', s.reorder_level));
    end if;
  exception when others then
    raise warning 'webhook stock event for % not recorded: %', new.product_id, sqlerrm;
  end;
  return null;
end $$;
create constraint trigger webhook_stock after insert on stock_movements deferrable initially deferred
  for each row execute function webhook_stock_trg();

-- ---------------------------------------------------------------------------------------------
-- Server only

alter table api_keys enable row level security;
alter table api_usage enable row level security;
alter table webhook_endpoints enable row level security;
alter table webhook_events enable row level security;
alter table webhook_deliveries enable row level security;
revoke all on api_keys, api_usage, webhook_endpoints, webhook_events, webhook_deliveries from anon, authenticated;
revoke execute on function webhook_sales_trg, webhook_payments_trg, webhook_orders_trg, webhook_customers_trg,
  webhook_products_trg, webhook_stock_trg from public, anon, authenticated;
revoke execute on function api_authenticate, emit_event, claim_webhook_deliveries, finish_webhook_delivery,
  api_product_json, api_customer_json, api_sale_json, api_payment_json, api_order_json, api_list
  from public, anon, authenticated;
