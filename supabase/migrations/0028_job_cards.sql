-- Job cards: repairs and other work done on a customer's item (car, phone, appliance, garment...)
--
--   received → quoted (sent to the customer) → approved → in progress → ready → collected (invoiced)
--   (or declined / cancelled)
--
-- Lines are parts (products from stock) or labour. When the item is collected the job becomes a
-- normal sale (stock, cash-up, reports, balances); money paid online before that sits on the
-- customer's account as credit and comes off the invoice, as with booking deposits.

create type job_status as enum ('received', 'quoted', 'approved', 'in_progress', 'ready', 'collected', 'declined', 'cancelled');

create table job_cards (
  id            uuid primary key default gen_random_uuid(),
  business_id   uuid not null references businesses(id) on delete cascade,
  job_no        text not null,
  customer_id   uuid not null references customers(id),
  staff_id      uuid references business_users(id),     -- who is doing the work
  item          text not null,                           -- "Toyota Corolla 2012", "Samsung A14", "Wedding dress"
  item_ref      text,                                    -- registration, IMEI, serial number
  problem       text,                                    -- what the customer reported
  notes         text,                                    -- for staff
  promised_on   date,
  status        job_status not null default 'received',
  paid          bigint not null default 0 check (paid >= 0),   -- paid online before collection (account credit)
  quote_sent_at timestamptz,
  approved_at   timestamptz,
  ready_at      timestamptz,
  collected_at  timestamptz,
  sale_id       uuid references sales(id),
  created_by    uuid references business_users(id),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  unique (business_id, job_no)
);
create index job_cards_open on job_cards (business_id, status, created_at desc);
create index job_cards_customer on job_cards (customer_id, created_at desc);

create table job_card_lines (
  id          bigint generated always as identity primary key,
  job_id      uuid not null references job_cards(id) on delete cascade,
  kind        text not null check (kind in ('part', 'labour')),
  product_id  uuid references products(id),
  description text not null,
  qty         numeric not null check (qty > 0),
  unit_price  bigint not null check (unit_price >= 0),
  created_at  timestamptz not null default now(),
  check (kind = 'labour' or product_id is not null)
);

-- Intake photos (scratches, damage, the fault): kept in the receipts file table (0015)
create table job_card_photos (
  id          uuid primary key default gen_random_uuid(),
  job_id      uuid not null references job_cards(id) on delete cascade,
  receipt_id  uuid not null references receipts(id) on delete cascade,
  created_at  timestamptz not null default now()
);

alter table job_cards enable row level security;
alter table job_card_lines enable row level security;
alter table job_card_photos enable row level security;
create policy tenant_isolation on job_cards using (business_id in (select my_business_ids()));
create policy tenant_isolation on job_card_lines using (job_id in (select id from job_cards));
create policy tenant_isolation on job_card_photos using (job_id in (select id from job_cards));
revoke insert, update, delete on job_cards, job_card_lines, job_card_photos from anon, authenticated;

-- The per-business "Labour" product used for labour lines on invoices
create function labour_product(p_business uuid) returns uuid
language plpgsql as $$
declare v_id uuid;
begin
  select id into v_id from products where business_id = p_business and sku = 'LABOUR';
  if v_id is null then
    insert into products (business_id, sku, name, unit, sell_price, show_in_shop, track_stock)
    values (p_business, 'LABOUR', 'Labour', 'job', 0, false, false)
    returning id into v_id;
  end if;
  return v_id;
end $$;

create function create_job_card(
  p_business uuid, p_user uuid, p_customer uuid, p_item text, p_item_ref text, p_problem text,
  p_promised date default null, p_staff uuid default null, p_notes text default null
) returns job_cards
language plpgsql as $$
declare j job_cards;
begin
  if not exists (select 1 from customers where id = p_customer and business_id = p_business) then raise exception 'customer not found'; end if;
  if p_staff is not null and not exists (select 1 from business_users where id = p_staff and business_id = p_business and active) then raise exception 'staff member not found'; end if;
  if coalesce(trim(p_item), '') = '' then raise exception 'say what the item is'; end if;
  insert into job_cards (business_id, job_no, customer_id, staff_id, item, item_ref, problem, notes, promised_on, created_by)
  values (p_business, next_doc_no(p_business, 'JC'), p_customer, p_staff, trim(p_item), nullif(trim(p_item_ref), ''),
          nullif(trim(p_problem), ''), nullif(trim(p_notes), ''), p_promised, p_user)
  returning * into j;
  return j;
end $$;

/** Moves a job along. Only sensible steps are allowed; collecting goes through collect_job. */
create function set_job_status(p_job uuid, p_status job_status) returns job_cards
language plpgsql as $$
declare j job_cards; v_ok boolean;
begin
  select * into j from job_cards where id = p_job for update;
  if not found then raise exception 'job not found'; end if;
  v_ok := case p_status
    when 'quoted'      then j.status in ('received', 'quoted', 'approved', 'in_progress', 'declined')
    when 'approved'    then j.status in ('received', 'quoted', 'declined')
    when 'declined'    then j.status = 'quoted'
    when 'in_progress' then j.status in ('received', 'approved', 'ready')
    when 'ready'       then j.status in ('received', 'approved', 'in_progress')
    when 'cancelled'   then j.status not in ('collected', 'cancelled')
    else false end;
  if not v_ok then raise exception 'a % job can''t be marked %', replace(j.status::text, '_', ' '), replace(p_status::text, '_', ' '); end if;
  if p_status = 'quoted' and not exists (select 1 from job_card_lines where job_id = p_job) then raise exception 'add parts or labour before sending a quote'; end if;
  update job_cards set status = p_status, updated_at = now(),
    quote_sent_at = case when p_status = 'quoted' then now() else quote_sent_at end,
    approved_at   = case when p_status = 'approved' then now() when p_status in ('quoted', 'declined') then null else approved_at end,
    ready_at      = case when p_status = 'ready' then now() else ready_at end
  where id = p_job returning * into j;
  return j;
end $$;

/** The customer approved or declined the quote (WhatsApp or by phone). */
create function respond_job_quote(p_job uuid, p_approve boolean) returns job_cards
language plpgsql as $$
declare j job_cards;
begin
  select * into j from job_cards where id = p_job for update;
  if not found then raise exception 'job not found'; end if;
  if j.status <> 'quoted' then raise exception 'this quote has already been answered'; end if;
  return set_job_status(p_job, case when p_approve then 'approved' else 'declined' end::job_status);
end $$;

-- What the customer will pay (as the invoice will show it, VAT included)
create view job_card_totals with (security_invoker = true) as
select j.id as job_id, j.business_id, t.subtotal,
       case when not b.vat_registered or b.prices_include_vat then t.subtotal
            else t.subtotal + round(t.subtotal * b.vat_rate_bp / 10000.0)::bigint end as total
from job_cards j
join businesses b on b.id = j.business_id
cross join lateral (select coalesce(sum(round(l.qty * l.unit_price)), 0)::bigint as subtotal from job_card_lines l where l.job_id = j.id) t;

create function job_total(p_job uuid) returns bigint
language sql stable as $$ select total from job_card_totals where job_id = p_job $$;

/**
 * The customer collects the item: the job becomes a sale (parts come out of stock). Money already
 * paid online is account credit, so the sale goes on account and the rest is received with p_method.
 */
create function collect_job(p_job uuid, p_user uuid, p_method payment_method) returns sales
language plpgsql as $$
declare j job_cards; s sales; v_items jsonb; v_rest bigint;
begin
  select * into j from job_cards where id = p_job for update;
  if not found then raise exception 'job not found'; end if;
  if j.status in ('collected', 'cancelled', 'declined') then raise exception 'this job is already %', j.status; end if;
  select jsonb_agg(jsonb_build_object(
           'product_id', coalesce(l.product_id, labour_product(j.business_id)),
           'qty', l.qty, 'unit_price', l.unit_price, 'description', l.description) order by l.id)
    into v_items from job_card_lines l where l.job_id = p_job;
  if v_items is null then raise exception 'add parts or labour before collecting'; end if;

  if j.paid > 0 then
    s := create_sale(j.business_id, p_user, j.customer_id, 'credit', v_items, 'dashboard');
    v_rest := s.total - j.paid;
    if v_rest > 0 and p_method <> 'credit' then
      perform record_payment(j.business_id, p_user, j.customer_id, v_rest, p_method, 'Job ' || j.job_no);
    end if;
  else
    s := create_sale(j.business_id, p_user, j.customer_id, p_method, v_items, 'dashboard');
  end if;
  update job_cards set status = 'collected', collected_at = now(), sale_id = s.id, updated_at = now() where id = p_job;
  return s;
end $$;

revoke execute on function labour_product, create_job_card, set_job_status, respond_job_quote, job_total, collect_job from public, anon, authenticated;

-- ───────────────────────── Paying online before collection ─────────────────────────
alter table payment_requests drop constraint payment_requests_kind_check;
alter table payment_requests add constraint payment_requests_kind_check check (kind in ('balance', 'order', 'layby', 'subscription', 'booking', 'job'));

create or replace function apply_online_payment(p_ref text, p_method payment_method, p_provider_ref text default null) returns payment_requests
language plpgsql as $$
declare r payment_requests; l laybys; v_apply bigint;
begin
  update payment_requests set status = 'paid', paid_at = now(), paid_method = p_method, provider_ref = coalesce(p_provider_ref, provider_ref)
  where ref = p_ref and status = 'pending'
  returning * into r;
  if not found then
    select * into r from payment_requests where ref = p_ref;
    return r;   -- already applied (or unknown: null)
  end if;
  if r.kind = 'subscription' then
    perform record_subscription_payment(r.business_id, r.amount, coalesce(r.months, 1), r.ref || coalesce(' / ' || p_provider_ref, ''), 'Orange Money (online)');
  elsif r.kind = 'layby' then
    -- Money already taken by the gateway must never be lost: apply what's still owed on the lay-bye
    -- (it may have been part-paid in cash, collected or cancelled since), and keep any rest as
    -- credit on the customer's account.
    select * into l from laybys where id = r.target_id for update;
    v_apply := case when l.status = 'open' then least(r.amount, l.total - l.paid) else 0 end;
    if v_apply > 0 then perform layby_pay(l.id, null, v_apply, p_method); end if;
    if r.amount > v_apply then
      perform record_payment(r.business_id, null, r.customer_id, r.amount - v_apply, p_method, 'Online ' || r.ref || ' (lay-bye overpayment)');
    end if;
  else
    -- Balances, orders, booking deposits and jobs: the money goes on the customer's account.
    perform record_payment(r.business_id, null, r.customer_id, r.amount, p_method, 'Online ' || r.ref);
    if r.kind = 'order' then update orders set paid_online = true where id = r.target_id; end if;
    if r.kind = 'job' then
      -- Paid after collection (it's already on the invoice) only adds account credit.
      update job_cards set paid = paid + r.amount, updated_at = now() where id = r.target_id and status <> 'collected';
    end if;
    if r.kind = 'booking' then
      -- Paid after the hold ran out: keep the money as credit, and re-confirm only if the slot is still free.
      update bookings set deposit_paid = deposit_paid + r.amount,
        status = case when status = 'pending' or (status = 'cancelled' and cancel_reason = 'deposit not paid in time'
                        and booking_free(business_id, staff_id, starts_at, ends_at, id) and starts_at > now())
                      then 'confirmed' else status end::booking_status,
        cancel_reason = case when status = 'cancelled' and cancel_reason = 'deposit not paid in time'
                          and booking_free(business_id, staff_id, starts_at, ends_at, id) and starts_at > now() then null else cancel_reason end,
        hold_until = null
      where id = r.target_id;
    end if;
  end if;
  return r;
end $$;
revoke execute on function apply_online_payment from public, anon, authenticated;
