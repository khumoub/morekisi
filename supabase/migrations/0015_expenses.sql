-- Phase 3: expenses (with receipt photos)

-- Receipt images are kept in the database (a few hundred KB each): WhatsApp media ids expire,
-- and the local stack has no object storage. Uploaded before the expense is confirmed.
create table receipts (
  id          uuid primary key default gen_random_uuid(),
  business_id uuid not null references businesses(id) on delete cascade,
  uploaded_by uuid references business_users(id),
  mime_type   text not null,
  data        bytea not null,
  created_at  timestamptz not null default now()
);

create table expenses (
  id           uuid primary key default gen_random_uuid(),
  business_id  uuid not null references businesses(id) on delete cascade,
  expense_no   text not null,
  spent_on     date not null,
  category     text not null check (category in
                 ('rent', 'salaries', 'transport', 'fuel', 'utilities', 'airtime', 'repairs',
                  'supplies', 'bank_charges', 'marketing', 'other')),
  description  text not null,
  payee        text,
  amount       bigint not null check (amount > 0),  -- thebe, VAT-inclusive
  vat          bigint not null default 0 check (vat >= 0),
  method       payment_method not null,
  receipt_id   uuid references receipts(id) on delete set null,
  created_by   uuid references business_users(id),
  created_at   timestamptz not null default now(),
  voided_at    timestamptz,
  voided_by    uuid references business_users(id),
  unique (business_id, expense_no)
);
create index expenses_business_date on expenses (business_id, spent_on);

create function record_expense(
  p_business uuid, p_user uuid, p_date date, p_category text, p_description text, p_payee text,
  p_amount bigint, p_vat bigint, p_method payment_method, p_receipt uuid default null
) returns expenses
language plpgsql as $$
declare e expenses;
begin
  if p_method::text in ('credit', 'layby') then raise exception 'choose how the expense was paid'; end if;
  if p_vat > p_amount then raise exception 'VAT cannot be more than the amount'; end if;
  if p_receipt is not null and not exists (select 1 from receipts where id = p_receipt and business_id = p_business) then
    raise exception 'receipt not found';
  end if;
  insert into expenses (business_id, expense_no, spent_on, category, description, payee, amount, vat, method, receipt_id, created_by)
  values (p_business, next_doc_no(p_business, 'EXP'), p_date, p_category, p_description, nullif(trim(p_payee), ''),
          p_amount, coalesce(p_vat, 0), p_method, p_receipt, p_user)
  returning * into e;
  return e;
end $$;

-- Cash-up: expenses paid from the till reduce the cash (and other tenders) expected.
-- Columns are net money in for the day.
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
         coalesce(sum(amt) filter (where m::text in ('orange_money', 'myzaka', 'smega')), 0)::bigint,
         coalesce(sum(amt) filter (where m::text = 'credit'), 0)::bigint
  from money_in;
$$;

-- Staff see the expenses they recorded; owners and managers see all (salaries, rent…).
alter table receipts enable row level security;
create policy tenant_isolation on receipts using (business_id in (select my_business_ids()));
alter table expenses enable row level security;
create policy tenant_isolation on expenses using (business_id in (select my_business_ids()));
create policy own_or_manager on expenses as restrictive for select
  using (is_manager(business_id) or created_by in (select id from business_users where auth_user_id = auth.uid()));
create policy own_or_manager on receipts as restrictive for select
  using (is_manager(business_id) or uploaded_by in (select id from business_users where auth_user_id = auth.uid()));

revoke insert, update, delete on expenses, receipts from anon, authenticated;
revoke execute on function record_expense from public, anon, authenticated;
