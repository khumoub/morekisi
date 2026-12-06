-- Phase 3: stock counts (stock-takes), on WhatsApp or the dashboard

create table stock_counts (
  id             uuid primary key default gen_random_uuid(),
  business_id    uuid not null references businesses(id) on delete cascade,
  count_no       text not null,
  lines          integer not null,
  lines_changed  integer not null,
  variance_value bigint not null,          -- at cost price, thebe (negative = stock missing)
  counted_by     uuid references business_users(id),   -- who counted
  approved_by    uuid references business_users(id),   -- set when an owner/manager approved a staff count
  channel        channel not null,
  created_at     timestamptz not null default now(),
  unique (business_id, count_no)
);

create table stock_count_items (
  id          bigint generated always as identity primary key,
  count_id    uuid not null references stock_counts(id) on delete cascade,
  product_id  uuid not null references products(id),
  description text not null,
  system_qty  numeric not null,           -- on hand just before the count was applied
  counted_qty numeric not null check (counted_qty >= 0),
  variance    numeric not null,           -- counted − system
  unit_cost   bigint not null default 0
);

/**
 * Applies a count: for each product, the difference between what was counted and what the system
 * holds on hand becomes an adjustment movement. System quantities are read under a lock at the
 * moment of applying, so sales made while the summary was waiting are taken into account.
 * p_items: [{"product_id","counted"}]
 */
create function apply_stock_count(p_business uuid, p_user uuid, p_items jsonb, p_channel channel default 'whatsapp', p_approved_by uuid default null)
returns stock_counts
language plpgsql as $$
declare c stock_counts; it jsonb; pr products; v_on_hand numeric; v_counted numeric; v_var numeric;
        v_lines int := 0; v_changed int := 0; v_value bigint := 0;
begin
  if jsonb_array_length(p_items) = 0 then raise exception 'nothing was counted'; end if;
  insert into stock_counts (business_id, count_no, lines, lines_changed, variance_value, counted_by, approved_by, channel)
  values (p_business, next_doc_no(p_business, 'SC'), 0, 0, 0, p_user, p_approved_by, p_channel)
  returning * into c;
  for it in select * from jsonb_array_elements(p_items) loop
    select * into pr from products where id = (it->>'product_id')::uuid and business_id = p_business for update;
    if not found then raise exception 'product % not found', it->>'product_id'; end if;
    if not pr.track_stock then raise exception '% is not stock-tracked', pr.name; end if;
    v_counted := (it->>'counted')::numeric;
    if v_counted is null or v_counted < 0 then raise exception 'count for % must be 0 or more', pr.name; end if;
    if exists (select 1 from stock_count_items where count_id = c.id and product_id = pr.id) then
      raise exception '% was counted twice', pr.name;
    end if;
    select coalesce(sum(qty), 0) into v_on_hand from stock_movements where product_id = pr.id;
    v_var := v_counted - v_on_hand;
    insert into stock_count_items (count_id, product_id, description, system_qty, counted_qty, variance, unit_cost)
    values (c.id, pr.id, pr.name, v_on_hand, v_counted, v_var, coalesce(pr.cost_price, 0));
    if v_var <> 0 then
      insert into stock_movements (business_id, product_id, qty, type, reason, unit_cost, created_by)
      values (p_business, pr.id, v_var, 'adjustment', 'stock count ' || c.count_no, pr.cost_price, p_user);
      v_changed := v_changed + 1;
      v_value := v_value + round(v_var * coalesce(pr.cost_price, 0));
    end if;
    v_lines := v_lines + 1;
  end loop;
  update stock_counts set lines = v_lines, lines_changed = v_changed, variance_value = v_value
  where id = c.id returning * into c;
  return c;
end $$;

alter table stock_counts enable row level security;
create policy tenant_isolation on stock_counts using (business_id in (select my_business_ids()));
alter table stock_count_items enable row level security;
create policy tenant_isolation on stock_count_items using (count_id in (select id from stock_counts where business_id in (select my_business_ids())));

-- Counts carry cost values: read by owners/managers through the server only.
revoke all on stock_counts, stock_count_items from anon, authenticated;
revoke execute on function apply_stock_count from public, anon, authenticated;
