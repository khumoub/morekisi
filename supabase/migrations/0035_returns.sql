-- Returns and refunds: a credit note (CN-00001) for some or all of a sale's items. It is stored as
-- a sale with negative quantities and amounts, linked to the original, so every total (revenue,
-- VAT, profit, cash-up by refund method, customer balances, lender figures) is net of returns
-- without each report having to know. Only counts (number of invoices, trading days, repeat
-- customers) skip credit notes. Returned goods go back into stock unless marked damaged.

create type sale_kind as enum ('sale', 'credit_note');
alter table sales
  add column kind sale_kind not null default 'sale',
  add column credit_for uuid references sales(id),
  add column return_reason text,
  -- a credit note keeps the original seller in created_by (so staff sales and commission are net
  -- of returns); issued_by is who gave the refund
  add column issued_by uuid references business_users(id),
  add constraint sales_credit_note_link check ((kind = 'credit_note') = (credit_for is not null)),
  add constraint sales_credit_note_sign check ((kind = 'sale' and total >= 0) or (kind = 'credit_note' and total <= 0));
create index sales_credit_for on sales (credit_for) where credit_for is not null;
grant select (kind, credit_for, return_reason, issued_by) on sales to authenticated;

alter table sale_items
  drop constraint sale_items_qty_check,
  add column returned_item bigint references sale_items(id),
  add constraint sale_items_qty_check check (qty <> 0),
  add constraint sale_items_return_sign check ((returned_item is null and qty > 0) or (returned_item is not null and qty < 0));
create index sale_items_returned on sale_items (returned_item) where returned_item is not null;

/** What is left to return on each line of a sale (credit notes that were voided don't count). */
create view sale_item_returnable with (security_invoker = true) as
  select i.id, i.sale_id, i.product_id, i.description, i.qty, i.unit_price, i.line_total,
         coalesce(-r.qty, 0) as returned_qty,
         i.qty - coalesce(-r.qty, 0) as returnable_qty,
         coalesce(-r.amount, 0)::bigint as returned_amount
    from sale_items i
    left join lateral (
      select sum(ri.qty) as qty, sum(ri.line_total) as amount
        from sale_items ri join sales cn on cn.id = ri.sale_id
       where ri.returned_item = i.id and cn.status = 'completed'
    ) r on true
   where i.returned_item is null;

/**
 * Issues a credit note for returned items. p_items: [{"item_id": <sale_items.id>, "qty": n,
 * "restock": true|false}]. p_method: how the money went back (cash, mobile money, card, EFT), or
 * 'credit' to put it on the customer's account (reduces what they owe, or leaves them credit).
 * Prices, VAT and cost come from the original sale, not today's prices.
 */
create function create_credit_note(p_sale uuid, p_user uuid, p_items jsonb, p_method payment_method, p_reason text)
returns sales
language plpgsql as $$
declare
  s sales; cn sales; it jsonb; r record; v_qty numeric; v_line bigint; v_cost bigint;
  v_total bigint := 0; v_cost_total bigint := 0; v_vat bigint; v_prev_vat bigint; v_prev_total bigint;
  v_lines jsonb := '[]'::jsonb; v_all_back boolean;
begin
  select * into s from sales where id = p_sale for update;
  if not found or s.kind <> 'sale' then raise exception 'sale not found'; end if;
  if s.status <> 'completed' then raise exception 'sale % is void', s.invoice_no; end if;
  if p_method::text in ('layby', 'loyalty') then raise exception 'choose how the money was given back'; end if;
  if p_method = 'credit' and s.customer_id is null then raise exception 'a refund to an account needs a customer on the sale'; end if;
  if coalesce(trim(p_reason), '') = '' then raise exception 'give a reason for the return'; end if;
  if p_items is null or jsonb_array_length(p_items) = 0 then raise exception 'choose what is being returned'; end if;

  for it in select * from jsonb_array_elements(p_items) loop
    v_qty := (it->>'qty')::numeric;
    if v_qty is null or v_qty <= 0 then raise exception 'return quantities must be more than 0'; end if;
    select * into r from sale_item_returnable where id = (it->>'item_id')::bigint and sale_id = s.id;
    if not found then raise exception 'that item is not on %', s.invoice_no; end if;
    if v_lines @> jsonb_build_array(jsonb_build_object('item_id', r.id)) then raise exception '% is listed twice', r.description; end if;
    if v_qty > r.returnable_qty then
      raise exception 'only % of % can still be returned', r.returnable_qty, r.description;
    end if;
    -- the last of a line gives back exactly what is left of it (no rounding drift)
    v_line := case when v_qty = r.returnable_qty then r.line_total - r.returned_amount else round(v_qty * r.unit_price) end;
    select round(v_qty * unit_cost) into v_cost from sale_items where id = r.id;
    v_total := v_total + v_line;
    v_cost_total := v_cost_total + v_cost;
    v_lines := v_lines || jsonb_build_object('item_id', r.id, 'product_id', r.product_id, 'description', r.description, 'qty', v_qty,
      'unit_price', r.unit_price, 'unit_cost', v_cost / nullif(v_qty, 0), 'line', v_line, 'cost', v_cost,
      'restock', coalesce((it->>'restock')::boolean, true));
  end loop;

  -- VAT in the same proportion as on the sale; once everything is back, exactly what is left
  select coalesce(-sum(total), 0), coalesce(-sum(vat_amount), 0) into v_prev_total, v_prev_vat
    from sales where credit_for = s.id and status = 'completed';
  select bool_and(returnable_qty = coalesce((select (l->>'qty')::numeric from jsonb_array_elements(v_lines) l where (l->>'item_id')::bigint = x.id), 0))
    into v_all_back from sale_item_returnable x where x.sale_id = s.id;
  v_vat := case when v_all_back then s.vat_amount - v_prev_vat
                when s.total > 0 then round(v_total::numeric * s.vat_amount / s.total) else 0 end;

  insert into sales (business_id, branch_id, invoice_no, customer_id, payment_method, kind, credit_for, return_reason,
                     subtotal_excl, vat_amount, total, cost_total, channel, created_by, issued_by)
  values (s.business_id, s.branch_id, next_doc_no(s.business_id, 'CN'), s.customer_id, p_method, 'credit_note', s.id, trim(p_reason),
          -(v_total - v_vat), -v_vat, -v_total, -v_cost_total, 'dashboard', s.created_by, p_user)
  returning * into cn;

  for it in select * from jsonb_array_elements(v_lines) loop
    insert into sale_items (sale_id, product_id, description, qty, unit_price, unit_cost, line_total, returned_item)
    values (cn.id, (it->>'product_id')::uuid, it->>'description', -(it->>'qty')::numeric, (it->>'unit_price')::bigint,
            round((it->>'cost')::numeric / (it->>'qty')::numeric), -(it->>'line')::bigint, (it->>'item_id')::bigint);
    if (it->>'restock')::boolean then
      insert into stock_movements (business_id, branch_id, product_id, qty, type, sale_id, reason, created_by)
      values (s.business_id, s.branch_id, (it->>'product_id')::uuid, (it->>'qty')::numeric, 'return', cn.id, 'Returned: ' || cn.invoice_no, p_user);
    end if;
  end loop;
  return cn;
end $$;

-- A sale with returns can't be voided (the credit note would count twice), and a credit note
-- can't be voided (record a new sale instead).
create or replace function void_sale(p_sale uuid, p_user uuid, p_reason text) returns sales
language plpgsql as $$
declare s sales;
begin
  if exists (select 1 from sales where id = p_sale and kind = 'credit_note') then
    raise exception 'a credit note can''t be voided; record a new sale instead';
  end if;
  if exists (select 1 from sales where credit_for = p_sale and status = 'completed') then
    raise exception 'this sale has returns; return the remaining items instead of voiding it';
  end if;
  update sales set status = 'void', void_reason = p_reason
  where id = p_sale and status = 'completed' returning * into s;
  if not found then raise exception 'sale not found or already void'; end if;

  insert into stock_movements (business_id, product_id, qty, type, sale_id, reason, created_by)
  select s.business_id, product_id, qty, 'void', s.id, p_reason, p_user
  from sale_items where sale_id = s.id;
  return s;
end $$;

-- Loyalty: a credit note takes back the points its amount earned (if the sale earned any)
create or replace function loyalty_on_sale() returns trigger
language plpgsql as $$
declare v_should integer := 0; v_has integer; v_orig text;
begin
  if new.kind = 'credit_note' then
    select payment_method::text into v_orig from sales where id = new.credit_for;
    if new.customer_id is not null and new.status = 'completed' and v_orig not in ('credit', 'layby', 'loyalty') then
      v_should := -loyalty_points_for(new.business_id, -new.total);
    end if;
  elsif new.customer_id is not null and new.status = 'completed' and new.payment_method::text not in ('credit', 'layby', 'loyalty') then
    v_should := loyalty_points_for(new.business_id, new.total);
  end if;
  select coalesce(sum(points), 0) into v_has from loyalty_ledger where sale_id = new.id;
  if v_should <> v_has and new.customer_id is not null then
    insert into loyalty_ledger (business_id, customer_id, points, reason, sale_id, created_by)
    values (new.business_id, new.customer_id, v_should - v_has,
            case when new.status = 'void' then 'void ' else '' end || new.invoice_no, new.id, new.created_by);
  end if;
  return null;
end $$;

-- Balances: a credit note to the account reduces what is owed; the oldest unpaid date is a sale's
create or replace view customer_balances with (security_invoker = true) as
select c.id as customer_id, c.business_id, c.name, c.credit_limit,
       (coalesce(s.owed, 0) - coalesce(p.paid, 0))::bigint as balance,
       s.oldest_unpaid
from customers c
left join (select customer_id, sum(total) as owed, min(created_at) filter (where kind = 'sale') as oldest_unpaid
           from sales where payment_method = 'credit' and status = 'completed'
           group by customer_id) s on s.customer_id = c.id
left join (select customer_id, sum(amount) as paid from payments group by customer_id) p
       on p.customer_id = c.id;

create or replace function customer_statement(p_customer uuid)
returns table (at timestamptz, kind text, ref text, debit bigint, credit bigint, detail text)
language sql stable security invoker as $$
  select s.created_at, 'invoice', s.invoice_no, s.total, 0::bigint, 'On account'
  from sales s
  where s.customer_id = p_customer and s.status = 'completed' and s.payment_method = 'credit' and s.kind = 'sale'
  union all
  select s.created_at, 'credit_note', s.invoice_no, 0::bigint, -s.total, 'Returned goods (' || o.invoice_no || ')'
  from sales s join sales o on o.id = s.credit_for
  where s.customer_id = p_customer and s.status = 'completed' and s.payment_method = 'credit' and s.kind = 'credit_note'
  union all
  select p.created_at, 'payment', p.receipt_no, 0::bigint, p.amount, replace(p.method::text, '_', ' ')
  from payments p
  where p.customer_id = p_customer
  order by 1, 3;
$$;

create or replace function sales_summary(p_business uuid, p_from timestamptz, p_to timestamptz)
returns table (sales_count bigint, revenue bigint, vat bigint, gross_profit bigint, credit_sales bigint)
language sql stable as $$
  select count(*) filter (where kind = 'sale'), coalesce(sum(total), 0), coalesce(sum(vat_amount), 0),
         coalesce(sum(subtotal_excl - cost_total), 0),
         coalesce(sum(total) filter (where payment_method = 'credit'), 0)
  from sales
  where business_id = p_business and status = 'completed'
    and created_at >= p_from and created_at < p_to;
$$;

create or replace function lender_monthly(p_business uuid, p_from date, p_to date)
returns table (
  month date, invoices bigint, revenue bigint, vat bigint, net_sales bigint, cost bigint,
  credit_sales bigint, traceable_sales bigint, cash_sales bigint,
  payments_received bigint, expenses bigint, expenses_vat bigint, stock_bought bigint,
  trading_days bigint, customers bigint
)
language sql stable as $$
  with b as (select timezone as tz from businesses where id = p_business),
  months as (
    select generate_series(date_trunc('month', p_from), date_trunc('month', p_to - 1), interval '1 month')::date as month
  ),
  s as (
    select date_trunc('month', (x.created_at at time zone b.tz))::date as m, (x.created_at at time zone b.tz)::date as d, x.*
    from sales x, b
    where x.business_id = p_business and x.status = 'completed'
      and x.created_at >= (p_from::timestamp at time zone b.tz) and x.created_at < (p_to::timestamp at time zone b.tz)
  ),
  sm as (
    select m, count(*) filter (where kind = 'sale') as invoices, sum(total) as revenue, sum(vat_amount) as vat, sum(subtotal_excl) as net_sales, sum(cost_total) as cost,
           sum(total) filter (where payment_method = 'credit') as credit_sales,
           sum(total) filter (where payment_method::text in ('card', 'eft', 'orange_money', 'myzaka', 'smega', 'mpesa', 'mtn_momo', 'airtel_money', 'ecocash', 'ewallet', 'mobile_money')) as traceable_sales,
           sum(total) filter (where payment_method = 'cash') as cash_sales,
           count(distinct d) filter (where kind = 'sale') as trading_days, count(distinct customer_id) filter (where kind = 'sale') as customers
    from s group by m
  ),
  pm as (
    select date_trunc('month', (p.created_at at time zone b.tz))::date as m, sum(p.amount) as amount
    from payments p, b
    where p.business_id = p_business
      and p.created_at >= (p_from::timestamp at time zone b.tz) and p.created_at < (p_to::timestamp at time zone b.tz)
    group by 1
  ),
  em as (
    select date_trunc('month', spent_on)::date as m, sum(amount) as amount, sum(vat) as vat
    from expenses where business_id = p_business and voided_at is null and spent_on >= p_from and spent_on < p_to
    group by 1
  ),
  bm as (
    select date_trunc('month', (k.created_at at time zone b.tz))::date as m, sum(round(k.qty * coalesce(k.unit_cost, 0)))::bigint as amount
    from stock_movements k, b
    where k.business_id = p_business and k.type = 'purchase'
      and k.created_at >= (p_from::timestamp at time zone b.tz) and k.created_at < (p_to::timestamp at time zone b.tz)
    group by 1
  )
  select months.month,
         coalesce(sm.invoices, 0), coalesce(sm.revenue, 0)::bigint, coalesce(sm.vat, 0)::bigint, coalesce(sm.net_sales, 0)::bigint, coalesce(sm.cost, 0)::bigint,
         coalesce(sm.credit_sales, 0)::bigint, coalesce(sm.traceable_sales, 0)::bigint, coalesce(sm.cash_sales, 0)::bigint,
         coalesce(pm.amount, 0)::bigint, coalesce(em.amount, 0)::bigint, coalesce(em.vat, 0)::bigint, coalesce(bm.amount, 0)::bigint,
         coalesce(sm.trading_days, 0), coalesce(sm.customers, 0)
  from months
  left join sm on sm.m = months.month
  left join pm on pm.m = months.month
  left join em on em.m = months.month
  left join bm on bm.m = months.month
  order by months.month;
$$;

create or replace function lender_customers(p_business uuid, p_from date, p_to date)
returns table (active bigint, repeat bigint, walk_in_revenue bigint, top1_revenue bigint, top5_revenue bigint, total_revenue bigint)
language sql stable as $$
  with b as (select timezone as tz from businesses where id = p_business),
  s as (
    select x.customer_id, x.total, x.kind from sales x, b
    where x.business_id = p_business and x.status = 'completed'
      and x.created_at >= (p_from::timestamp at time zone b.tz) and x.created_at < (p_to::timestamp at time zone b.tz)
  ),
  per as (select customer_id, count(*) filter (where kind = 'sale') as n, sum(total) as revenue from s where customer_id is not null group by customer_id),
  ranked as (select revenue, row_number() over (order by revenue desc) as r from per)
  select (select count(*) from per where n > 0),
         (select count(*) from per where n >= 2),
         (select coalesce(sum(total), 0) from s where customer_id is null)::bigint,
         (select coalesce(sum(revenue), 0) from ranked where r = 1)::bigint,
         (select coalesce(sum(revenue), 0) from ranked where r <= 5)::bigint,
         (select coalesce(sum(total), 0) from s)::bigint;
$$;

-- The credit note PDF: same data as an invoice, plus what it is for and why
create or replace function invoice_data(p_sale uuid) returns jsonb
language sql stable as $$
  select jsonb_build_object(
    'kind', case when s.kind = 'credit_note' then 'credit_note' else 'invoice' end,
    'credit_for', o.invoice_no,
    'notes', s.return_reason,
    'business', jsonb_build_object(
      'name', b.name, 'country', b.country, 'trading_name', b.trading_name, 'address', b.address, 'phone', b.phone,
      'email', b.email, 'vat_registered', b.vat_registered, 'vat_number', b.vat_number,
      'vat_rate_bp', b.vat_rate_bp, 'invoice_footer', b.invoice_footer),
    'sale', jsonb_build_object(
      'id', s.id, 'invoice_no', s.invoice_no, 'created_at', s.created_at, 'payment_method', s.payment_method,
      'subtotal_excl', s.subtotal_excl, 'vat_amount', s.vat_amount, 'total', s.total, 'status', s.status),
    'customer', case when c.id is null then null else jsonb_build_object(
      'name', c.name, 'phone', c.phone, 'company', c.company) end,
    'served_by', coalesce(iu.name, u.name),
    'items', (select coalesce(jsonb_agg(jsonb_build_object(
                'description', i.description, 'qty', i.qty, 'unit_price', i.unit_price, 'line_total', i.line_total)
                order by i.id), '[]'::jsonb)
              from sale_items i where i.sale_id = s.id),
    'balance_after', case when s.payment_method = 'credit' then
      (select balance from customer_balances cb where cb.customer_id = s.customer_id) end
  )
  from sales s
  join businesses b on b.id = s.business_id
  left join business_users iu on iu.id = s.issued_by
  left join sales o on o.id = s.credit_for
  left join customers c on c.id = s.customer_id
  left join business_users u on u.id = s.created_by
  where s.id = p_sale;
$$;

revoke all on sale_item_returnable from anon, authenticated;
revoke execute on function create_credit_note from public, anon, authenticated;
