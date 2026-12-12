-- Supplier accounts (payables): bills from suppliers with due dates, payments to suppliers, and
-- what is owed. A bill can come from a received purchase order or be typed in from the supplier's
-- invoice. A payment is made against one bill, or spread over the supplier's oldest bills first;
-- anything left over stays as credit with the supplier. Cash paid to a supplier comes out of that
-- day's expected cash in the cash-up. Cost information: owners and managers only, via the server.

alter table suppliers add column payment_terms_days int not null default 30 check (payment_terms_days between 0 and 365);

create table supplier_bills (
  id          uuid primary key default gen_random_uuid(),
  business_id uuid not null references businesses(id) on delete cascade,
  supplier_id uuid not null references suppliers(id),
  bill_no     text check (bill_no is null or length(bill_no) between 1 and 60),  -- the supplier's invoice number
  po_id       uuid references purchase_orders(id),
  bill_date   date not null,
  due_date    date not null,
  amount      bigint not null check (amount > 0),
  notes       text,
  created_by  uuid references business_users(id),
  created_at  timestamptz not null default now(),
  voided_at   timestamptz,
  voided_by   uuid references business_users(id),
  check (due_date >= bill_date)
);
create index supplier_bills_business_due on supplier_bills (business_id, due_date) where voided_at is null;
-- the same supplier invoice, or the same purchase order, entered twice
create unique index supplier_bills_no on supplier_bills (business_id, supplier_id, lower(bill_no)) where bill_no is not null and voided_at is null;
create unique index supplier_bills_po on supplier_bills (po_id) where po_id is not null and voided_at is null;

create table supplier_payments (
  id          uuid primary key default gen_random_uuid(),
  business_id uuid not null references businesses(id) on delete cascade,
  supplier_id uuid not null references suppliers(id),
  bill_id     uuid references supplier_bills(id),  -- null: credit with the supplier
  batch_id    uuid not null,                        -- one payment spread over several bills
  paid_on     date not null,
  amount      bigint not null check (amount > 0),
  method      payment_method not null check (method::text not in ('credit', 'layby', 'loyalty')),
  reference   text,
  created_by  uuid references business_users(id),
  created_at  timestamptz not null default now(),
  voided_at   timestamptz,
  voided_by   uuid references business_users(id)
);
create index supplier_payments_business_date on supplier_payments (business_id, paid_on) where voided_at is null;
create index supplier_payments_bill on supplier_payments (bill_id) where voided_at is null;

/** Each bill with what has been paid and what is still owed. */
create view supplier_bill_balances with (security_invoker = true) as
  select b.*, s.name as supplier_name,
         coalesce(p.paid, 0)::bigint as paid,
         (b.amount - coalesce(p.paid, 0))::bigint as outstanding
    from supplier_bills b
    join suppliers s on s.id = b.supplier_id
    left join lateral (select sum(amount) as paid from supplier_payments where bill_id = b.id and voided_at is null) p on true
   where b.voided_at is null;

/** What the business owes each supplier (negative: credit with the supplier). */
create view supplier_balances with (security_invoker = true) as
  select s.id as supplier_id, s.business_id, s.name, s.payment_terms_days,
         coalesce(b.billed, 0)::bigint as billed,
         coalesce(p.paid, 0)::bigint as paid,
         (coalesce(b.billed, 0) - coalesce(p.paid, 0))::bigint as balance
    from suppliers s
    left join lateral (select sum(amount) as billed from supplier_bills where supplier_id = s.id and voided_at is null) b on true
    left join lateral (select sum(amount) as paid from supplier_payments where supplier_id = s.id and voided_at is null) p on true;

/**
 * Records a supplier's bill. p_due_date null: the bill date plus the supplier's payment terms.
 * p_po: the purchase order it is for (same supplier, not cancelled); its amount defaults to the
 * value received (or ordered, if not received yet). Any credit with the supplier is used first.
 */
create function record_supplier_bill(
  p_business uuid, p_user uuid, p_supplier uuid, p_amount bigint, p_bill_date date,
  p_due_date date default null, p_bill_no text default null, p_po uuid default null, p_notes text default null
) returns supplier_bills
language plpgsql as $$
declare b supplier_bills; v_terms int; po purchase_orders; v_amount bigint := p_amount; v_use bigint; v_left bigint; cr record;
begin
  select payment_terms_days into v_terms from suppliers where id = p_supplier and business_id = p_business;
  if not found then raise exception 'supplier not found'; end if;
  if p_bill_date is null or p_bill_date > current_date + 1 then raise exception 'the bill date can''t be in the future'; end if;
  if p_po is not null then
    select * into po from purchase_orders where id = p_po and business_id = p_business;
    if not found then raise exception 'purchase order not found'; end if;
    if po.supplier_id <> p_supplier then raise exception 'that purchase order is from another supplier'; end if;
    if po.status = 'cancelled' then raise exception 'purchase order % was cancelled', po.po_no; end if;
    if v_amount is null then
      select coalesce(sum(case when po.status = 'received' then round(coalesce(received_qty, 0) * unit_cost) else line_total end), 0)
        into v_amount from purchase_order_items where po_id = po.id;
    end if;
  end if;
  if v_amount is null or v_amount <= 0 then raise exception 'enter the amount on the bill'; end if;
  if p_due_date is not null and p_due_date < p_bill_date then raise exception 'the due date is before the bill date'; end if;

  insert into supplier_bills (business_id, supplier_id, bill_no, po_id, bill_date, due_date, amount, notes, created_by)
  values (p_business, p_supplier, nullif(trim(p_bill_no), ''), p_po, p_bill_date, coalesce(p_due_date, p_bill_date + v_terms),
          v_amount, nullif(trim(p_notes), ''), p_user)
  returning * into b;

  -- credit with the supplier (paid in advance, or overpaid) pays this bill first
  v_left := v_amount;
  for cr in select * from supplier_payments where supplier_id = p_supplier and bill_id is null and voided_at is null order by paid_on, created_at for update loop
    exit when v_left <= 0;
    v_use := least(cr.amount, v_left);
    if v_use = cr.amount then
      update supplier_payments set bill_id = b.id where id = cr.id;
    else
      update supplier_payments set amount = cr.amount - v_use where id = cr.id;
      insert into supplier_payments (business_id, supplier_id, bill_id, batch_id, paid_on, amount, method, reference, created_by, created_at)
      values (cr.business_id, cr.supplier_id, b.id, cr.batch_id, cr.paid_on, v_use, cr.method, cr.reference, cr.created_by, cr.created_at);
    end if;
    v_left := v_left - v_use;
  end loop;
  return b;
end $$;

/**
 * Pays a supplier. p_bill: that bill only (no more than it still owes). Without p_bill the amount
 * pays the oldest bills first (by due date); anything over stays as credit with the supplier.
 * Returns the payment rows (all sharing one batch_id).
 */
create function pay_supplier(
  p_business uuid, p_user uuid, p_supplier uuid, p_amount bigint, p_method payment_method,
  p_paid_on date, p_reference text default null, p_bill uuid default null
) returns setof supplier_payments
language plpgsql as $$
declare v_batch uuid := gen_random_uuid(); v_left bigint := p_amount; v_use bigint; bb record; v_ref text := nullif(trim(p_reference), '');
begin
  if not exists (select 1 from suppliers where id = p_supplier and business_id = p_business) then raise exception 'supplier not found'; end if;
  if p_amount is null or p_amount <= 0 then raise exception 'enter the amount paid'; end if;
  if p_method::text in ('credit', 'layby', 'loyalty') then raise exception 'choose how the supplier was paid'; end if;
  if p_paid_on is null or p_paid_on > current_date + 1 then raise exception 'the payment date can''t be in the future'; end if;
  perform 1 from suppliers where id = p_supplier for update; -- one payment at a time per supplier

  if p_bill is not null then
    select * into bb from supplier_bill_balances where id = p_bill and supplier_id = p_supplier and business_id = p_business;
    if not found then raise exception 'bill not found'; end if;
    if bb.outstanding <= 0 then raise exception 'that bill is already paid'; end if;
    if p_amount > bb.outstanding then raise exception 'that is more than the % still owed on this bill', bb.outstanding; end if;
    return query insert into supplier_payments (business_id, supplier_id, bill_id, batch_id, paid_on, amount, method, reference, created_by)
      values (p_business, p_supplier, p_bill, v_batch, p_paid_on, p_amount, p_method, v_ref, p_user) returning *;
    return;
  end if;

  for bb in select * from supplier_bill_balances where supplier_id = p_supplier and outstanding > 0 order by due_date, bill_date, created_at loop
    exit when v_left <= 0;
    v_use := least(bb.outstanding, v_left);
    return query insert into supplier_payments (business_id, supplier_id, bill_id, batch_id, paid_on, amount, method, reference, created_by)
      values (p_business, p_supplier, bb.id, v_batch, p_paid_on, v_use, p_method, v_ref, p_user) returning *;
    v_left := v_left - v_use;
  end loop;
  if v_left > 0 then
    return query insert into supplier_payments (business_id, supplier_id, bill_id, batch_id, paid_on, amount, method, reference, created_by)
      values (p_business, p_supplier, null, v_batch, p_paid_on, v_left, p_method, v_ref, p_user) returning *;
  end if;
end $$;

/** Cancels a bill entered by mistake; its payments must be cancelled first. */
create function void_supplier_bill(p_business uuid, p_user uuid, p_bill uuid) returns void
language plpgsql as $$
begin
  if exists (select 1 from supplier_payments where bill_id = p_bill and voided_at is null) then
    raise exception 'cancel the payments on this bill first';
  end if;
  update supplier_bills set voided_at = now(), voided_by = p_user where id = p_bill and business_id = p_business and voided_at is null;
  if not found then raise exception 'bill not found'; end if;
end $$;

/** Cancels a payment entered by mistake (the whole payment, if it was spread over several bills). */
create function void_supplier_payment(p_business uuid, p_user uuid, p_batch uuid) returns void
language plpgsql as $$
begin
  update supplier_payments set voided_at = now(), voided_by = p_user where batch_id = p_batch and business_id = p_business and voided_at is null;
  if not found then raise exception 'payment not found'; end if;
end $$;

-- Cash paid to suppliers leaves the till: the cash-up expects less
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
    union all
    select method, -amount from supplier_payments
     where business_id = p_business and paid_on = p_date and voided_at is null
  )
  select coalesce(sum(amt) filter (where m::text = 'cash'), 0)::bigint,
         coalesce(sum(amt) filter (where m::text in ('card', 'eft')), 0)::bigint,
         coalesce(sum(amt) filter (where m::text in ('orange_money', 'myzaka', 'smega', 'mpesa', 'mtn_momo', 'airtel_money', 'ecocash', 'ewallet', 'mobile_money')), 0)::bigint,
         coalesce(sum(amt) filter (where m::text = 'credit'), 0)::bigint
  from money_in;
$$;

alter table supplier_bills enable row level security;
create policy tenant_isolation on supplier_bills using (business_id in (select my_business_ids()));
alter table supplier_payments enable row level security;
create policy tenant_isolation on supplier_payments using (business_id in (select my_business_ids()));
revoke all on supplier_bills, supplier_payments, supplier_bill_balances, supplier_balances from anon, authenticated;
revoke execute on function record_supplier_bill, pay_supplier, void_supplier_bill, void_supplier_payment from public, anon, authenticated;
