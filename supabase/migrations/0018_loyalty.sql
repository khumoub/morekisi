-- Phase 3: loyalty points
-- Customers earn points on money they actually pay (paid sales, account payments, lay-bye
-- instalments, online payments), not on credit they haven't paid yet. Points are redeemed as
-- credit on the customer's account (a payment with method 'loyalty').
alter type payment_method add value if not exists 'loyalty';

alter table businesses
  add column loyalty_enabled       boolean not null default false,
  add column loyalty_points_per_10 numeric not null default 1 check (loyalty_points_per_10 >= 0 and loyalty_points_per_10 <= 100), -- per P10 paid
  add column loyalty_point_value   bigint  not null default 10 check (loyalty_point_value >= 0),  -- thebe per point (10 = P0.10)
  add column loyalty_min_redeem    integer not null default 100 check (loyalty_min_redeem >= 1);

create table loyalty_ledger (
  id          bigint generated always as identity primary key,
  business_id uuid not null references businesses(id) on delete cascade,
  customer_id uuid not null references customers(id) on delete cascade,
  points      integer not null check (points <> 0),
  reason      text not null,                 -- 'INV-00012', 'RCPT-00004', 'redeemed', 'void INV-00012'
  sale_id     uuid references sales(id),
  created_by  uuid references business_users(id),
  created_at  timestamptz not null default now()
);
create index loyalty_ledger_customer on loyalty_ledger (customer_id);

create view customer_points with (security_invoker = true) as
select customer_id, business_id, sum(points)::integer as points from loyalty_ledger group by customer_id, business_id;

/** Points for an amount paid (thebe), or 0 when the shop has no loyalty programme. */
create function loyalty_points_for(p_business uuid, p_amount bigint) returns integer
language sql stable as $$
  select case when loyalty_enabled then floor(p_amount / 1000.0 * loyalty_points_per_10)::integer else 0 end
  from businesses where id = p_business;
$$;

-- create_sale inserts the sale first and fills in its total afterwards, so instead of reacting to
-- the insert this reconciles: what the sale should have earned now vs what the ledger holds for it.
create function loyalty_on_sale() returns trigger
language plpgsql as $$
declare v_should integer := 0; v_has integer;
begin
  if new.customer_id is not null and new.status = 'completed' and new.payment_method::text not in ('credit', 'layby', 'loyalty') then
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
create trigger loyalty_sale after insert or update of status, total on sales for each row execute function loyalty_on_sale();

create function loyalty_on_payment() returns trigger
language plpgsql as $$
declare v integer; v_customer uuid;
begin
  if new.method::text = 'loyalty' then return null; end if;
  if tg_table_name = 'layby_payments' then
    select customer_id into v_customer from laybys where id = new.layby_id;
  else
    v_customer := new.customer_id;
  end if;
  v := loyalty_points_for(new.business_id, new.amount);
  if v > 0 and v_customer is not null then
    insert into loyalty_ledger (business_id, customer_id, points, reason, created_by)
    values (new.business_id, v_customer, v, new.receipt_no, new.created_by);
  end if;
  return null;
end $$;
create trigger loyalty_payment after insert on payments for each row execute function loyalty_on_payment();
create trigger loyalty_layby_payment after insert on layby_payments for each row execute function loyalty_on_payment();

/** Turns points into credit on the customer's account. Returns the payment (receipt). */
create function redeem_points(p_business uuid, p_customer uuid, p_points integer, p_user uuid) returns payments
language plpgsql as $$
declare b businesses; v_have integer; p payments;
begin
  select * into b from businesses where id = p_business;
  if not b.loyalty_enabled then raise exception 'the loyalty programme is switched off'; end if;
  if p_points < b.loyalty_min_redeem then raise exception 'at least % points are needed to redeem', b.loyalty_min_redeem; end if;
  perform 1 from customers where id = p_customer and business_id = p_business for update;
  if not found then raise exception 'customer not found'; end if;
  select coalesce(sum(points), 0) into v_have from loyalty_ledger where customer_id = p_customer;
  if p_points > v_have then raise exception 'the customer only has % points', v_have; end if;
  insert into loyalty_ledger (business_id, customer_id, points, reason, created_by)
  values (p_business, p_customer, -p_points, 'redeemed', p_user);
  insert into payments (business_id, customer_id, amount, method, reference, receipt_no, created_by)
  values (p_business, p_customer, p_points * b.loyalty_point_value, 'loyalty', p_points || ' loyalty points',
          next_doc_no(p_business, 'RCPT'), p_user)
  returning * into p;
  return p;
end $$;

alter table loyalty_ledger enable row level security;
create policy tenant_isolation on loyalty_ledger using (business_id in (select my_business_ids()));
revoke insert, update, delete on loyalty_ledger from anon, authenticated;
revoke execute on function redeem_points from public, anon, authenticated;
