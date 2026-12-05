-- Phase 2: lay-bye (reserve goods, pay in instalments, collect when paid)
alter type payment_method add value if not exists 'layby';   -- the sale at collection (money came in as instalments)

create type layby_status as enum ('open', 'paid', 'collected', 'cancelled');

create table laybys (
  id          uuid primary key default gen_random_uuid(),
  business_id uuid not null references businesses(id) on delete cascade,
  layby_no    text not null,
  customer_id uuid not null references customers(id),
  status      layby_status not null default 'open',
  total       bigint not null,
  paid        bigint not null default 0,
  due_date    date not null,
  sale_id     uuid references sales(id),
  created_by  uuid references business_users(id),
  created_at  timestamptz not null default now(),
  unique (business_id, layby_no)
);

create table layby_items (
  id          bigint generated always as identity primary key,
  layby_id    uuid not null references laybys(id) on delete cascade,
  product_id  uuid not null references products(id),
  description text not null,
  qty         numeric not null check (qty > 0),
  unit_price  bigint not null,
  line_total  bigint not null
);

create table layby_payments (
  id          uuid primary key default gen_random_uuid(),
  business_id uuid not null references businesses(id) on delete cascade,
  layby_id    uuid not null references laybys(id) on delete cascade,
  amount      bigint not null check (amount > 0),
  method      payment_method not null,
  receipt_no  text not null,
  created_by  uuid references business_users(id),
  created_at  timestamptz not null default now()
);

-- Stock on lay-bye is set aside like stock for confirmed orders
drop view product_stock;
create view product_stock with (security_invoker = true) as
select p.id as product_id, p.business_id, p.name, p.unit, p.reorder_level, p.track_stock,
       coalesce(m.on_hand, 0)                         as on_hand,
       coalesce(r.reserved, 0)                        as reserved,
       coalesce(m.on_hand, 0) - coalesce(r.reserved, 0) as available,
       p.track_stock and coalesce(m.on_hand, 0) - coalesce(r.reserved, 0) <= p.reorder_level as low_stock
from products p
left join (select product_id, sum(qty) as on_hand from stock_movements group by product_id) m on m.product_id = p.id
left join (
  select product_id, sum(qty) as reserved from (
    select oi.product_id, oi.qty from order_items oi join orders o on o.id = oi.order_id
     where o.status in ('confirmed', 'ready', 'out_for_delivery')
    union all
    select li.product_id, li.qty from layby_items li join laybys l on l.id = li.layby_id
     where l.status in ('open', 'paid')
  ) x group by product_id
) r on r.product_id = p.id;

-- Cash-up: lay-bye instalments are money in on the day they're paid
create or replace function expected_takings(p_business uuid, p_date date)
returns table (cash bigint, card bigint, mobile bigint, credit bigint)
language sql stable as $$
  with b as (select timezone from businesses where id = p_business),
  bounds as (select (p_date::timestamp at time zone b.timezone) as t0,
                    ((p_date + 1)::timestamp at time zone b.timezone) as t1 from b),
  money_in as (
    select payment_method as m, total as amt from sales, bounds
     where business_id = p_business and status = 'completed' and created_at >= t0 and created_at < t1
    union all
    select method, amount from payments, bounds
     where business_id = p_business and created_at >= t0 and created_at < t1
    union all
    select method, amount from layby_payments, bounds
     where business_id = p_business and created_at >= t0 and created_at < t1
  )
  select coalesce(sum(amt) filter (where m::text = 'cash'), 0)::bigint,
         coalesce(sum(amt) filter (where m::text in ('card', 'eft')), 0)::bigint,
         coalesce(sum(amt) filter (where m::text in ('orange_money', 'myzaka', 'smega')), 0)::bigint,
         coalesce(sum(amt) filter (where m::text = 'credit'), 0)::bigint
  from money_in;
$$;

create function layby_pay(p_layby uuid, p_user uuid, p_amount bigint, p_method payment_method) returns layby_payments
language plpgsql as $$
declare l laybys; p layby_payments;
begin
  select * into l from laybys where id = p_layby for update;
  if not found then raise exception 'lay-bye not found'; end if;
  if l.status <> 'open' then raise exception 'lay-bye % is %', l.layby_no, l.status; end if;
  if p_method::text in ('credit', 'layby') then raise exception 'choose how the money was paid'; end if;
  if p_amount > l.total - l.paid then raise exception 'only % is still owed on %', l.total - l.paid, l.layby_no; end if;
  insert into layby_payments (business_id, layby_id, amount, method, receipt_no, created_by)
  values (l.business_id, l.id, p_amount, p_method, next_doc_no(l.business_id, 'RCPT'), p_user)
  returning * into p;
  update laybys set paid = paid + p_amount,
                    status = case when paid + p_amount >= total then 'paid' else 'open' end::layby_status
  where id = l.id;
  return p;
end $$;

/** p_items: [{"product_id","qty","unit_price"?}]; optional deposit paid now. */
create function create_layby(
  p_business uuid, p_user uuid, p_customer uuid, p_items jsonb,
  p_deposit bigint default 0, p_method payment_method default 'cash', p_due_days int default 90
) returns laybys
language plpgsql as $$
declare b businesses; l laybys; it jsonb; pr products; v_line bigint; v_total bigint := 0;
begin
  select * into b from businesses where id = p_business;
  if jsonb_array_length(p_items) = 0 then raise exception 'lay-bye has no items'; end if;
  insert into laybys (business_id, layby_no, customer_id, total, due_date, created_by)
  values (p_business, next_doc_no(p_business, 'LB'), p_customer, 0, current_date + greatest(p_due_days, 1), p_user)
  returning * into l;
  for it in select * from jsonb_array_elements(p_items) loop
    select * into pr from products where id = (it->>'product_id')::uuid and business_id = p_business;
    if not found then raise exception 'product % not found', it->>'product_id'; end if;
    v_line := round((it->>'qty')::numeric * coalesce((it->>'unit_price')::bigint, pr.sell_price));
    insert into layby_items (layby_id, product_id, description, qty, unit_price, line_total)
    values (l.id, pr.id, pr.name, (it->>'qty')::numeric, coalesce((it->>'unit_price')::bigint, pr.sell_price), v_line);
    v_total := v_total + v_line;
  end loop;
  if b.vat_registered and not b.prices_include_vat then
    v_total := v_total + round(v_total * b.vat_rate_bp / 10000.0);
  end if;
  update laybys set total = v_total where id = l.id;
  if coalesce(p_deposit, 0) > 0 then perform layby_pay(l.id, p_user, p_deposit, p_method); end if;
  select * into l from laybys where id = l.id;
  return l;
end $$;

/** Fully paid and collected: becomes a sale (method 'layby'), stock goes out, invoice issued. */
create function collect_layby(p_layby uuid, p_user uuid) returns sales
language plpgsql as $$
declare l laybys; s sales; v_items jsonb;
begin
  select * into l from laybys where id = p_layby for update;
  if not found then raise exception 'lay-bye not found'; end if;
  if l.status <> 'paid' then raise exception 'lay-bye % is %, not fully paid', l.layby_no, l.status; end if;
  select jsonb_agg(jsonb_build_object('product_id', product_id, 'qty', qty, 'unit_price', unit_price) order by id)
  into v_items from layby_items where layby_id = l.id;
  s := create_sale(l.business_id, p_user, l.customer_id, 'layby', v_items, 'whatsapp');
  update laybys set status = 'collected', sale_id = s.id where id = l.id;
  return s;
end $$;

create function cancel_layby(p_layby uuid) returns laybys
language plpgsql as $$
declare l laybys;
begin
  update laybys set status = 'cancelled' where id = p_layby and status in ('open', 'paid') returning * into l;
  if not found then raise exception 'lay-bye not found or already closed'; end if;
  return l;   -- any refund of l.paid is handled by the shop
end $$;

alter table laybys enable row level security;
create policy tenant_isolation on laybys using (business_id in (select my_business_ids()));
alter table layby_items enable row level security;
create policy tenant_isolation on layby_items using (layby_id in (select id from laybys where business_id in (select my_business_ids())));
alter table layby_payments enable row level security;
create policy tenant_isolation on layby_payments using (business_id in (select my_business_ids()));
revoke insert, update, delete on laybys, layby_items, layby_payments from anon, authenticated;
revoke execute on function create_layby, layby_pay, collect_layby, cancel_layby from public, anon, authenticated;
