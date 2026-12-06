-- Phase 3: branches and stock transfers
--
-- Every shop has a main branch. Stock movements and sales are tagged with a branch automatically:
-- the branch of the staff member who recorded them, else the main branch. So every existing flow
-- keeps working unchanged, and shop-wide figures (product_stock) are simply the sum over branches.
alter type movement_type add value if not exists 'transfer';

alter table branches
  add column is_main boolean not null default false,
  add column address text,
  add column active  boolean not null default true;
create unique index branches_one_main on branches (business_id) where is_main;
create unique index branches_unique_name on branches (business_id, lower(name));

alter table business_users add column branch_id uuid references branches(id) on delete set null;

insert into branches (business_id, name, is_main)
select b.id, 'Main shop', true from businesses b
where not exists (select 1 from branches br where br.business_id = b.id and br.is_main);

create function add_main_branch() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into branches (business_id, name, is_main) values (new.id, 'Main shop', true);
  return null;
end $$;
create trigger businesses_main_branch after insert on businesses for each row execute function add_main_branch();

/** The branch a person works at (if set and active), otherwise the shop's main branch. */
create function default_branch(p_business uuid, p_user uuid) returns uuid
language sql stable security definer set search_path = public as $$
  select coalesce(
    (select br.id from business_users u join branches br on br.id = u.branch_id and br.active
      where u.id = p_user and u.business_id = p_business),
    (select id from branches where business_id = p_business and is_main));
$$;

create function fill_branch() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.branch_id is null then new.branch_id := default_branch(new.business_id, new.created_by); end if;
  return new;
end $$;
create trigger stock_movements_branch before insert on stock_movements for each row execute function fill_branch();
create trigger sales_branch before insert on sales for each row execute function fill_branch();

update stock_movements m set branch_id = (select id from branches where business_id = m.business_id and is_main) where branch_id is null;
update sales s set branch_id = (select id from branches where business_id = s.business_id and is_main) where branch_id is null;
create index stock_movements_branch_product on stock_movements (branch_id, product_id);

create view branch_stock with (security_invoker = true) as
select m.business_id, m.branch_id, m.product_id, sum(m.qty) as on_hand
from stock_movements m group by m.business_id, m.branch_id, m.product_id;

-- ───────────────────────── Transfers ─────────────────────────
create table stock_transfers (
  id          uuid primary key default gen_random_uuid(),
  business_id uuid not null references businesses(id) on delete cascade,
  transfer_no text not null,
  from_branch uuid not null references branches(id),
  to_branch   uuid not null references branches(id),
  notes       text,
  created_by  uuid references business_users(id),
  approved_by uuid references business_users(id),
  created_at  timestamptz not null default now(),
  unique (business_id, transfer_no),
  check (from_branch <> to_branch)
);

create table stock_transfer_items (
  id          bigint generated always as identity primary key,
  transfer_id uuid not null references stock_transfers(id) on delete cascade,
  product_id  uuid not null references products(id),
  description text not null,
  qty         numeric not null check (qty > 0)
);

/** Moves stock between two branches of a shop. p_items: [{"product_id","qty"}] */
create function transfer_stock(p_business uuid, p_user uuid, p_from uuid, p_to uuid, p_items jsonb,
                               p_notes text default null, p_approved_by uuid default null)
returns stock_transfers
language plpgsql as $$
declare t stock_transfers; it jsonb; pr products; v_qty numeric; v_have numeric; v_from text;
begin
  if p_from = p_to then raise exception 'choose two different branches'; end if;
  select name into v_from from branches where id = p_from and business_id = p_business and active;
  if not found then raise exception 'branch to send from not found'; end if;
  perform 1 from branches where id = p_to and business_id = p_business and active;
  if not found then raise exception 'branch to send to not found'; end if;
  if jsonb_array_length(p_items) = 0 then raise exception 'nothing to transfer'; end if;

  insert into stock_transfers (business_id, transfer_no, from_branch, to_branch, notes, created_by, approved_by)
  values (p_business, next_doc_no(p_business, 'TR'), p_from, p_to, p_notes, p_user, p_approved_by)
  returning * into t;
  for it in select * from jsonb_array_elements(p_items) loop
    select * into pr from products where id = (it->>'product_id')::uuid and business_id = p_business for update;
    if not found then raise exception 'product % not found', it->>'product_id'; end if;
    if not pr.track_stock then raise exception '% is not stock-tracked', pr.name; end if;
    v_qty := (it->>'qty')::numeric;
    if v_qty is null or v_qty <= 0 then raise exception 'quantity for % must be more than 0', pr.name; end if;
    select coalesce(sum(qty), 0) into v_have from stock_movements where product_id = pr.id and branch_id = p_from;
    if v_have < v_qty then raise exception 'only % % of % at %', v_have, pr.unit, pr.name, v_from; end if;
    insert into stock_transfer_items (transfer_id, product_id, description, qty) values (t.id, pr.id, pr.name, v_qty);
    insert into stock_movements (business_id, branch_id, product_id, qty, type, reason, created_by) values
      (p_business, p_from, pr.id, -v_qty, 'transfer', t.transfer_no, p_user),
      (p_business, p_to,   pr.id,  v_qty, 'transfer', t.transfer_no, p_user);
  end loop;
  return t;
end $$;

-- ───────────────────────── Stock counts are per branch ─────────────────────────
alter table stock_counts add column branch_id uuid references branches(id);
update stock_counts c set branch_id = (select id from branches where business_id = c.business_id and is_main);

drop function apply_stock_count(uuid, uuid, jsonb, channel, uuid);
create function apply_stock_count(p_business uuid, p_user uuid, p_items jsonb, p_channel channel default 'whatsapp',
                                  p_approved_by uuid default null, p_branch uuid default null)
returns stock_counts
language plpgsql as $$
declare c stock_counts; it jsonb; pr products; v_on_hand numeric; v_counted numeric; v_var numeric;
        v_lines int := 0; v_changed int := 0; v_value bigint := 0; v_branch uuid;
begin
  if jsonb_array_length(p_items) = 0 then raise exception 'nothing was counted'; end if;
  v_branch := coalesce(p_branch, default_branch(p_business, p_user));
  perform 1 from branches where id = v_branch and business_id = p_business;
  if not found then raise exception 'branch not found'; end if;
  insert into stock_counts (business_id, count_no, lines, lines_changed, variance_value, counted_by, approved_by, channel, branch_id)
  values (p_business, next_doc_no(p_business, 'SC'), 0, 0, 0, p_user, p_approved_by, p_channel, v_branch)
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
    select coalesce(sum(qty), 0) into v_on_hand from stock_movements where product_id = pr.id and branch_id = v_branch;
    v_var := v_counted - v_on_hand;
    insert into stock_count_items (count_id, product_id, description, system_qty, counted_qty, variance, unit_cost)
    values (c.id, pr.id, pr.name, v_on_hand, v_counted, v_var, coalesce(pr.cost_price, 0));
    if v_var <> 0 then
      insert into stock_movements (business_id, branch_id, product_id, qty, type, reason, unit_cost, created_by)
      values (p_business, v_branch, pr.id, v_var, 'adjustment', 'stock count ' || c.count_no, pr.cost_price, p_user);
      v_changed := v_changed + 1;
      v_value := v_value + round(v_var * coalesce(pr.cost_price, 0));
    end if;
    v_lines := v_lines + 1;
  end loop;
  update stock_counts set lines = v_lines, lines_changed = v_changed, variance_value = v_value
  where id = c.id returning * into c;
  return c;
end $$;

alter table stock_transfers enable row level security;
create policy tenant_isolation on stock_transfers using (business_id in (select my_business_ids()));
alter table stock_transfer_items enable row level security;
create policy tenant_isolation on stock_transfer_items using (transfer_id in (select id from stock_transfers where business_id in (select my_business_ids())));
create policy managers_insert on branches as restrictive for insert with check (is_owner(business_id));
create policy managers_update on branches as restrictive for update using (is_owner(business_id));
create policy managers_delete on branches as restrictive for delete using (false);

revoke insert, update, delete on stock_transfers, stock_transfer_items from anon, authenticated;
revoke execute on function transfer_stock, apply_stock_count, default_branch, add_main_branch from public, anon, authenticated;
