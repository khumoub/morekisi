-- Phase 2: suppliers and purchase orders
create table suppliers (
  id          uuid primary key default gen_random_uuid(),
  business_id uuid not null references businesses(id) on delete cascade,
  name        text not null,
  phone       text,
  wa_id       text,
  email       text,
  notes       text,
  created_at  timestamptz not null default now(),
  unique (business_id, name)
);

create type po_status as enum ('draft', 'sent', 'received', 'cancelled');

create table purchase_orders (
  id          uuid primary key default gen_random_uuid(),
  business_id uuid not null references businesses(id) on delete cascade,
  po_no       text not null,
  supplier_id uuid not null references suppliers(id),
  status      po_status not null default 'draft',
  total       bigint not null default 0,      -- at cost
  notes       text,
  created_by  uuid references business_users(id),
  created_at  timestamptz not null default now(),
  sent_at     timestamptz,
  received_at timestamptz,
  unique (business_id, po_no)
);

create table purchase_order_items (
  id           bigint generated always as identity primary key,
  po_id        uuid not null references purchase_orders(id) on delete cascade,
  product_id   uuid not null references products(id),
  description  text not null,
  qty          numeric not null check (qty > 0),
  unit_cost    bigint not null check (unit_cost >= 0),
  line_total   bigint not null,
  received_qty numeric
);

/** p_items: [{"product_id","qty","unit_cost"}] */
create function create_purchase_order(p_business uuid, p_user uuid, p_supplier uuid, p_items jsonb, p_notes text default null)
returns purchase_orders
language plpgsql as $$
declare po purchase_orders; it jsonb; pr products; v_total bigint := 0; v_line bigint;
begin
  if jsonb_array_length(p_items) = 0 then raise exception 'purchase order has no items'; end if;
  if not exists (select 1 from suppliers where id = p_supplier and business_id = p_business) then raise exception 'supplier not found'; end if;
  insert into purchase_orders (business_id, po_no, supplier_id, notes, created_by)
  values (p_business, next_doc_no(p_business, 'PO'), p_supplier, p_notes, p_user)
  returning * into po;
  for it in select * from jsonb_array_elements(p_items) loop
    select * into pr from products where id = (it->>'product_id')::uuid and business_id = p_business;
    if not found then raise exception 'product % not found', it->>'product_id'; end if;
    v_line := round((it->>'qty')::numeric * (it->>'unit_cost')::bigint);
    insert into purchase_order_items (po_id, product_id, description, qty, unit_cost, line_total)
    values (po.id, pr.id, pr.name, (it->>'qty')::numeric, (it->>'unit_cost')::bigint, v_line);
    v_total := v_total + v_line;
  end loop;
  update purchase_orders set total = v_total where id = po.id returning * into po;
  return po;
end $$;

/**
 * Goods arrived. p_received: {"<item id>": qty, ...} for short deliveries; null = everything as ordered.
 * Each received line becomes a stock movement (purchase) and updates the product's cost price.
 */
create function receive_purchase_order(p_po uuid, p_user uuid, p_received jsonb default null) returns purchase_orders
language plpgsql as $$
declare po purchase_orders; it purchase_order_items; v_qty numeric; v_supplier text;
begin
  select * into po from purchase_orders where id = p_po for update;
  if not found then raise exception 'purchase order not found'; end if;
  if po.status not in ('draft', 'sent') then raise exception 'purchase order % is %', po.po_no, po.status; end if;
  select name into v_supplier from suppliers where id = po.supplier_id;
  for it in select * from purchase_order_items where po_id = po.id loop
    v_qty := coalesce((p_received ->> it.id::text)::numeric, it.qty);
    update purchase_order_items set received_qty = v_qty where id = it.id;
    if v_qty > 0 then
      perform stock_in(po.business_id, p_user, it.product_id, v_qty, it.unit_cost, v_supplier || ' (' || po.po_no || ')');
    end if;
  end loop;
  update purchase_orders set status = 'received', received_at = now() where id = po.id returning * into po;
  return po;
end $$;

-- Data for the purchase order PDF (same shape as invoice_data)
create function purchase_order_data(p_po uuid) returns jsonb
language sql stable as $$
  select jsonb_build_object(
    'kind', 'purchase_order',
    'business', jsonb_build_object('name', b.name, 'trading_name', b.trading_name, 'address', b.address, 'phone', b.phone,
      'email', b.email, 'vat_registered', false, 'vat_number', b.vat_number, 'vat_rate_bp', b.vat_rate_bp, 'invoice_footer', null),
    'sale', jsonb_build_object('id', po.id, 'invoice_no', po.po_no, 'created_at', po.created_at, 'payment_method', null,
      'subtotal_excl', po.total, 'vat_amount', 0, 'total', po.total, 'status', po.status::text),
    'customer', jsonb_build_object('name', s.name, 'phone', s.phone, 'company', null),
    'served_by', u.name,
    'notes', po.notes,
    'items', (select coalesce(jsonb_agg(jsonb_build_object('description', i.description, 'qty', i.qty, 'unit_price', i.unit_cost, 'line_total', i.line_total) order by i.id), '[]'::jsonb)
              from purchase_order_items i where i.po_id = po.id),
    'balance_after', null)
  from purchase_orders po
  join businesses b on b.id = po.business_id
  join suppliers s on s.id = po.supplier_id
  left join business_users u on u.id = po.created_by
  where po.id = p_po;
$$;

alter table suppliers enable row level security;
create policy tenant_isolation on suppliers using (business_id in (select my_business_ids()));
create policy managers_write on suppliers as restrictive for insert with check (is_manager(business_id));
create policy managers_update on suppliers as restrictive for update using (is_manager(business_id));
alter table purchase_orders enable row level security;
create policy tenant_isolation on purchase_orders using (business_id in (select my_business_ids()));
alter table purchase_order_items enable row level security;
create policy tenant_isolation on purchase_order_items using (po_id in (select id from purchase_orders where business_id in (select my_business_ids())));

-- Purchase orders carry cost prices: managers only, through the server
revoke all on purchase_orders, purchase_order_items from anon, authenticated;
revoke execute on function create_purchase_order, receive_purchase_order, purchase_order_data from public, anon, authenticated;
