-- Lender-ready reports: a business health pack (monthly sales, profit, expenses, cash in and out,
-- payment mix, customers, debtors, stock) that an owner can take to a bank or microlender.
--
-- Each PDF carries a verification code. The lender opens /verify/<code> to see the headline figures
-- as Morekisi recorded them, so an edited PDF is caught. Owners can revoke a code.

/** Month by month, in the business's time zone. p_from / p_to are local dates: [p_from, p_to). */
create function lender_monthly(p_business uuid, p_from date, p_to date)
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
    select m, count(*) as invoices, sum(total) as revenue, sum(vat_amount) as vat, sum(subtotal_excl) as net_sales, sum(cost_total) as cost,
           sum(total) filter (where payment_method = 'credit') as credit_sales,
           sum(total) filter (where payment_method in ('card', 'orange_money', 'myzaka', 'smega', 'eft')) as traceable_sales,
           sum(total) filter (where payment_method = 'cash') as cash_sales,
           count(distinct d) as trading_days, count(distinct customer_id) as customers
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

/** Who buys: named customers, repeat buyers, and how much rides on the biggest ones. */
create function lender_customers(p_business uuid, p_from date, p_to date)
returns table (active bigint, repeat bigint, walk_in_revenue bigint, top1_revenue bigint, top5_revenue bigint, total_revenue bigint)
language sql stable as $$
  with b as (select timezone as tz from businesses where id = p_business),
  s as (
    select x.customer_id, x.total from sales x, b
    where x.business_id = p_business and x.status = 'completed'
      and x.created_at >= (p_from::timestamp at time zone b.tz) and x.created_at < (p_to::timestamp at time zone b.tz)
  ),
  per as (select customer_id, count(*) as n, sum(total) as revenue from s where customer_id is not null group by customer_id),
  ranked as (select revenue, row_number() over (order by revenue desc) as r from per)
  select (select count(*) from per),
         (select count(*) from per where n >= 2),
         (select coalesce(sum(total), 0) from s where customer_id is null)::bigint,
         (select coalesce(sum(revenue), 0) from ranked where r = 1)::bigint,
         (select coalesce(sum(revenue), 0) from ranked where r <= 5)::bigint,
         (select coalesce(sum(total), 0) from s)::bigint;
$$;

/** What the stock on hand cost. */
create function stock_value(p_business uuid) returns bigint
language sql stable as $$
  select coalesce(sum(round(greatest(ps.on_hand, 0) * p.cost_price)), 0)::bigint
  from product_stock ps join products p on p.id = ps.product_id
  where p.business_id = p_business and p.track_stock and p.active;
$$;

revoke execute on function lender_monthly, lender_customers, stock_value from public, anon, authenticated;

create table business_reports (
  id          uuid primary key default gen_random_uuid(),
  business_id uuid not null references businesses(id) on delete cascade,
  code        text not null unique,              -- shown on the PDF; opens /verify/<code>
  kind        text not null default 'lender' check (kind in ('lender')),
  period_from date not null,
  period_to   date not null,                     -- exclusive
  figures     jsonb not null,                    -- the headline figures as printed
  created_by  uuid references business_users(id),
  created_at  timestamptz not null default now(),
  revoked_at  timestamptz
);
create index business_reports_business on business_reports (business_id, created_at desc);

-- Financial figures: owners only (staff can't see profit anywhere else either)
alter table business_reports enable row level security;
create policy owners_only on business_reports using (business_id in (select my_business_ids()) and my_role(business_id) = 'owner');
revoke insert, update, delete on business_reports from anon, authenticated;
