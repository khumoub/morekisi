-- Country packs: a business is in a country, which sets its currency, how local phone numbers are
-- written, its time zone, the default VAT rate and the mobile money customers use there
-- (src/lib/countries.ts). Amounts stay integers in the currency's smallest unit.

alter table businesses add column country text not null default 'BW'
  check (country in ('BW', 'NA', 'ZA', 'ZM', 'ZW', 'LS', 'SZ', 'KE', 'MW'));

-- Mobile money outside Botswana
alter type payment_method add value if not exists 'mpesa';
alter type payment_method add value if not exists 'mtn_momo';
alter type payment_method add value if not exists 'airtel_money';
alter type payment_method add value if not exists 'ecocash';
alter type payment_method add value if not exists 'ewallet';
alter type payment_method add value if not exists 'mobile_money';

-- The defaults a new business gets from its country.
create table country_defaults (
  country  text primary key,
  timezone text not null,
  vat_bp   integer not null check (vat_bp between 0 and 3000)
);
insert into country_defaults values
  ('BW', 'Africa/Gaborone', 1400), ('NA', 'Africa/Windhoek', 1500), ('ZA', 'Africa/Johannesburg', 1500),
  ('ZM', 'Africa/Lusaka', 1600), ('ZW', 'Africa/Harare', 1550), ('LS', 'Africa/Maseru', 1500),
  ('SZ', 'Africa/Mbabane', 1500), ('KE', 'Africa/Nairobi', 1600), ('MW', 'Africa/Blantyre', 1750);
alter table country_defaults enable row level security;
create policy anyone_reads on country_defaults for select using (true);
revoke insert, update, delete on country_defaults from anon, authenticated;

drop function create_business(text, text, text);
create function create_business(p_name text, p_owner_name text, p_type text default 'retail', p_country text default 'BW') returns uuid
language plpgsql security definer set search_path = public as $$
declare v_id uuid; v_phone text := my_phone(); d country_defaults;
begin
  if auth.uid() is null or v_phone is null then raise exception 'sign in with a phone number first'; end if;
  if coalesce(trim(p_name), '') = '' then raise exception 'shop name is required'; end if;
  if p_type not in ('retail', 'services', 'both', 'group') then raise exception 'unknown kind of business'; end if;
  select * into d from country_defaults where country = p_country;
  if not found then raise exception 'choose your country'; end if;

  insert into businesses (name, slug, business_type, group_kind, country, timezone, vat_rate_bp)
  values (trim(p_name), unique_slug(p_name), p_type, case when p_type = 'group' then 'savings' end, p_country, d.timezone, d.vat_bp)
  returning id into v_id;
  -- In a service business the owner usually serves customers too: they take bookings until changed.
  insert into business_users (business_id, auth_user_id, name, phone, role, bookable)
  values (v_id, auth.uid(), coalesce(nullif(trim(p_owner_name), ''), 'Owner'), v_phone, 'owner', p_type in ('services', 'both'));
  return v_id;
end $$;
revoke execute on function create_business from public, anon;
grant execute on function create_business to authenticated;

/**
 * Moving a business to another country changes its currency, so it's only allowed before any money
 * has been recorded (amounts would otherwise change meaning).
 */


-- Mobile money everywhere money is grouped: the cash-up's "mobile" column, a lender report's
-- traceable sales, and the methods a proof of payment can have.
-- (Compared as text: new enum values can't be used as literals in the transaction that adds them.)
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
    union all
    select method, -amount from expenses
     where business_id = p_business and spent_on = p_date and voided_at is null
  )
  select coalesce(sum(amt) filter (where m::text = 'cash'), 0)::bigint,
         coalesce(sum(amt) filter (where m::text in ('card', 'eft')), 0)::bigint,
         coalesce(sum(amt) filter (where m::text in ('orange_money', 'myzaka', 'smega', 'mpesa', 'mtn_momo', 'airtel_money', 'ecocash', 'ewallet', 'mobile_money')), 0)::bigint,
         coalesce(sum(amt) filter (where m::text = 'credit'), 0)::bigint
  from money_in;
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
    select m, count(*) as invoices, sum(total) as revenue, sum(vat_amount) as vat, sum(subtotal_excl) as net_sales, sum(cost_total) as cost,
           sum(total) filter (where payment_method = 'credit') as credit_sales,
           sum(total) filter (where payment_method::text in ('card', 'eft', 'orange_money', 'myzaka', 'smega', 'mpesa', 'mtn_momo', 'airtel_money', 'ecocash', 'ewallet', 'mobile_money')) as traceable_sales,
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

alter table payment_proofs drop constraint if exists payment_proofs_method_check;
alter table payment_proofs add constraint payment_proofs_method_check
  check (method is null or method::text in ('eft', 'card', 'orange_money', 'myzaka', 'smega', 'mpesa', 'mtn_momo', 'airtel_money', 'ecocash', 'ewallet', 'mobile_money'));

create or replace function confirm_payment_proof(p_proof uuid, p_user uuid, p_amount bigint, p_method payment_method, p_kind text, p_target uuid) returns payment_proofs
language plpgsql as $$
declare p payment_proofs; v_ref text; v_label text;
begin
  select * into p from payment_proofs where id = p_proof for update;
  if not found then raise exception 'proof not found'; end if;
  if p.status <> 'pending' then raise exception 'this payment has already been %', p.status; end if;
  if p_amount is null or p_amount <= 0 then raise exception 'enter the amount received'; end if;
  if p_method::text not in ('eft', 'card', 'cash', 'orange_money', 'myzaka', 'smega', 'mpesa', 'mtn_momo', 'airtel_money', 'ecocash', 'ewallet', 'mobile_money') then raise exception 'choose how the money was paid'; end if;
  if coalesce(p_kind, 'balance') <> 'balance' then
    -- it must be one of this customer's own orders / jobs / bookings / lay-byes
    select label into v_label from payment_targets(p.customer_id) t where t.kind = p_kind and t.target_id = p_target;
    if v_label is null then raise exception 'that % is not open for this customer', p_kind; end if;
  end if;

  v_ref := 'POP-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 10));
  insert into payment_requests (business_id, ref, kind, target_id, customer_id, amount, description, provider, provider_ref)
  values (p.business_id, v_ref, coalesce(p_kind, 'balance'), case when coalesce(p_kind, 'balance') = 'balance' then null else p_target end,
          p.customer_id, p_amount, 'Proof of payment' || coalesce(' ' || p.reference, ''), 'proof', p.reference);
  perform apply_online_payment(v_ref, p_method, p.reference);

  update payment_proofs set status = 'confirmed', confirmed_amount = p_amount, confirmed_method = p_method,
    kind = coalesce(p_kind, 'balance'), target_id = case when coalesce(p_kind, 'balance') = 'balance' then null else p_target end,
    target_label = coalesce(v_label, 'account balance'), payment_ref = v_ref, decided_by = p_user, decided_at = now()
  where id = p_proof returning * into p;
  return p;
end $$;


-- Documents carry the business's country so PDFs show its currency.
create or replace function invoice_data(p_sale uuid) returns jsonb
language sql stable as $$
  select jsonb_build_object(
    'business', jsonb_build_object(
      'name', b.name, 'country', b.country, 'trading_name', b.trading_name, 'address', b.address, 'phone', b.phone,
      'email', b.email, 'vat_registered', b.vat_registered, 'vat_number', b.vat_number,
      'vat_rate_bp', b.vat_rate_bp, 'invoice_footer', b.invoice_footer),
    'sale', jsonb_build_object(
      'id', s.id, 'invoice_no', s.invoice_no, 'created_at', s.created_at, 'payment_method', s.payment_method,
      'subtotal_excl', s.subtotal_excl, 'vat_amount', s.vat_amount, 'total', s.total, 'status', s.status),
    'customer', case when c.id is null then null else jsonb_build_object(
      'name', c.name, 'phone', c.phone, 'company', c.company) end,
    'served_by', u.name,
    'items', (select coalesce(jsonb_agg(jsonb_build_object(
                'description', i.description, 'qty', i.qty, 'unit_price', i.unit_price, 'line_total', i.line_total)
                order by i.id), '[]'::jsonb)
              from sale_items i where i.sale_id = s.id),
    'balance_after', case when s.payment_method = 'credit' then
      (select balance from customer_balances cb where cb.customer_id = s.customer_id) end
  )
  from sales s
  join businesses b on b.id = s.business_id
  left join customers c on c.id = s.customer_id
  left join business_users u on u.id = s.created_by
  where s.id = p_sale;
$$;

create or replace function quote_data(p_quote uuid) returns jsonb
language sql stable as $$
  select jsonb_build_object(
    'kind', 'quote',
    'business', jsonb_build_object(
      'name', b.name, 'country', b.country, 'trading_name', b.trading_name, 'address', b.address, 'phone', b.phone,
      'email', b.email, 'vat_registered', b.vat_registered, 'vat_number', b.vat_number,
      'vat_rate_bp', b.vat_rate_bp, 'invoice_footer', b.invoice_footer),
    'sale', jsonb_build_object(
      'id', q.id, 'invoice_no', q.quote_no, 'created_at', q.created_at, 'payment_method', null,
      'subtotal_excl', q.subtotal_excl, 'vat_amount', q.vat_amount, 'total', q.total,
      'status', case when q.status = 'open' and q.valid_until < current_date then 'expired' else q.status::text end),
    'valid_until', q.valid_until,
    'customer', case
      when c.id is not null then jsonb_build_object('name', c.name, 'phone', c.phone, 'company', c.company)
      when q.customer_name is not null then jsonb_build_object('name', q.customer_name, 'phone', null, 'company', null)
      else null end,
    'served_by', u.name,
    'items', (select coalesce(jsonb_agg(jsonb_build_object(
                'description', i.description, 'qty', i.qty, 'unit_price', i.unit_price, 'line_total', i.line_total)
                order by i.id), '[]'::jsonb)
              from quotation_items i where i.quotation_id = q.id),
    'balance_after', null
  )
  from quotations q
  join businesses b on b.id = q.business_id
  left join customers c on c.id = q.customer_id
  left join business_users u on u.id = q.created_by
  where q.id = p_quote;
$$;

create or replace function purchase_order_data(p_po uuid) returns jsonb
language sql stable as $$
  select jsonb_build_object(
    'kind', 'purchase_order',
    'business', jsonb_build_object('name', b.name, 'country', b.country, 'trading_name', b.trading_name, 'address', b.address, 'phone', b.phone,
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

-- The country (and so the currency) only changes through set_business_country, which checks that
-- nothing has been recorded yet. A direct update of the column is refused.
create function set_business_country(p_business uuid, p_country text) returns void
language plpgsql as $$
declare d country_defaults;
begin
  select * into d from country_defaults where country = p_country;
  if not found then raise exception 'choose your country'; end if;
  if exists (select 1 from sales where business_id = p_business)
     or exists (select 1 from payments where business_id = p_business)
     or exists (select 1 from expenses where business_id = p_business)
     or exists (select 1 from group_entries where business_id = p_business) then
    raise exception 'the country can''t be changed once sales or payments have been recorded (amounts would change currency)';
  end if;
  perform set_config('morekisi.country_change', 'on', true);
  update businesses set country = p_country, timezone = d.timezone, vat_rate_bp = d.vat_bp where id = p_business;
  perform set_config('morekisi.country_change', 'off', true);
end $$;
revoke execute on function set_business_country from public, anon, authenticated;

create function guard_business_country() returns trigger
language plpgsql as $$
begin
  if new.country is distinct from old.country and coalesce(current_setting('morekisi.country_change', true), 'off') <> 'on' then
    raise exception 'change the country in Settings (it can''t change once money has been recorded)';
  end if;
  return new;
end $$;
create trigger guard_country before update of country on businesses
  for each row execute function guard_business_country();
