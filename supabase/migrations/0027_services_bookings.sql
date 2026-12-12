-- Services and bookings
--
-- A business is a shop (retail), a service business (salon, mechanic, cleaner, tutor...), or both.
-- Services are products of kind 'service' with a duration and an optional deposit. Customers book
-- them on WhatsApp (or staff book them on the dashboard) with a staff member who takes bookings.
-- Two bookings for the same person can never overlap: create_booking locks per business and checks,
-- and an exclusion constraint backs it up.

create extension if not exists btree_gist;

alter table businesses
  add column business_type text not null default 'retail' check (business_type in ('retail', 'services', 'both')),
  add column slot_minutes integer not null default 30 check (slot_minutes in (10, 15, 20, 30, 45, 60)),
  add column booking_notice_minutes integer not null default 60 check (booking_notice_minutes between 0 and 10080),
  add column booking_days_ahead integer not null default 14 check (booking_days_ahead between 1 and 90);

-- opening_hours (0002, unused until now): {"mon": ["08:00","17:00"], ..., "sun": null}; one period a day, null = closed
alter table businesses alter column opening_hours set default
  '{"mon":["08:00","17:00"],"tue":["08:00","17:00"],"wed":["08:00","17:00"],"thu":["08:00","17:00"],"fri":["08:00","17:00"],"sat":["08:00","13:00"],"sun":null}';
update businesses set opening_hours = default where opening_hours = '{}';

alter table products
  add column kind text not null default 'product' check (kind in ('product', 'service')),
  add column duration_minutes integer check (duration_minutes is null or duration_minutes between 5 and 720),
  add column deposit bigint not null default 0 check (deposit >= 0);
alter table products add constraint products_service_fields
  check (kind = 'product' or (not track_stock and duration_minutes is not null));
grant select (kind, duration_minutes, deposit) on products to authenticated;

alter table business_users
  add column bookable boolean not null default false,  -- appears in the booking calendar
  add column work_hours jsonb;                          -- null = the business's opening hours
grant select (bookable, work_hours) on business_users to authenticated;

-- Services are booked, not put in the cart
create or replace function shop_products(p_business uuid, p_category uuid default null)
returns table (id uuid, name text, description text, unit text, price bigint, available numeric, image_path text)
language sql stable as $$
  select p.id, p.name, p.description, p.unit, p.sell_price, ps.available, p.image_path
  from products p join product_stock ps on ps.product_id = p.id
  where p.business_id = p_business and p.active and p.show_in_shop and p.kind = 'product'
    and (p_category is null or p.category_id = p_category)
    and (not p.track_stock or ps.available > 0)
  order by p.name;
$$;

-- ───────────────────────── Bookings ─────────────────────────
create type booking_status as enum ('pending', 'confirmed', 'completed', 'cancelled', 'no_show');

create table bookings (
  id             uuid primary key default gen_random_uuid(),
  business_id    uuid not null references businesses(id) on delete cascade,
  booking_no     text not null,
  customer_id    uuid not null references customers(id),
  service_id     uuid not null references products(id),
  staff_id       uuid references business_users(id),   -- null when the business has nobody set to take bookings
  starts_at      timestamptz not null,
  ends_at        timestamptz not null,
  status         booking_status not null default 'confirmed',
  price          bigint not null check (price >= 0),
  deposit        bigint not null default 0 check (deposit >= 0),   -- asked for when booking
  deposit_paid   bigint not null default 0 check (deposit_paid >= 0),
  hold_until     timestamptz,                          -- pending: the slot is released if the deposit isn't paid by then
  source         text not null default 'whatsapp' check (source in ('whatsapp', 'dashboard')),
  notes          text,
  cancel_reason  text,
  sale_id        uuid references sales(id),
  reminded_day_at  timestamptz,
  reminded_soon_at timestamptz,
  released_notified_at timestamptz,                    -- the customer was told their unpaid hold was released
  created_by     uuid references business_users(id),
  created_at     timestamptz not null default now(),
  unique (business_id, booking_no),
  check (ends_at > starts_at)
);
create index bookings_day on bookings (business_id, starts_at);
create index bookings_customer on bookings (customer_id, starts_at desc);
alter table bookings add constraint bookings_no_overlap
  exclude using gist (staff_id with =, tstzrange(starts_at, ends_at) with &&)
  where (staff_id is not null and status in ('pending', 'confirmed'));

alter table bookings enable row level security;
create policy tenant_isolation on bookings using (business_id in (select my_business_ids()));
revoke insert, update, delete on bookings from anon, authenticated;

/** Unpaid deposits past their hold time release the slot (called before every booking, and hourly). */
create function release_unpaid_bookings(p_business uuid default null) returns setof bookings
language sql as $$
  update bookings set status = 'cancelled', cancel_reason = 'deposit not paid in time'
  where status = 'pending' and hold_until < now() and deposit_paid < deposit
    and (p_business is null or business_id = p_business)
  returning *;
$$;

/** True when the person (or, with no staff, the business) is free for the whole period. */
create function booking_free(p_business uuid, p_staff uuid, p_start timestamptz, p_end timestamptz, p_except uuid default null) returns boolean
language sql stable as $$
  select not exists (
    select 1 from bookings b
    where b.business_id = p_business and b.status in ('pending', 'confirmed')
      and b.staff_id is not distinct from p_staff
      and tstzrange(b.starts_at, b.ends_at) && tstzrange(p_start, p_end)
      and b.id is distinct from p_except
  );
$$;

/**
 * Books a service. The caller (server) has already checked opening hours for customers; this checks
 * the service, the staff member, the time and overlaps. A deposit makes the booking 'pending' until paid.
 */
create function create_booking(
  p_business uuid, p_customer uuid, p_service uuid, p_staff uuid, p_starts_at timestamptz,
  p_source text default 'whatsapp', p_notes text default null, p_user uuid default null, p_hold_minutes integer default 120
) returns bookings
language plpgsql as $$
declare s products; b bookings; v_end timestamptz;
begin
  perform pg_advisory_xact_lock(hashtext('booking:' || p_business));
  perform release_unpaid_bookings(p_business);
  select * into s from products where id = p_service and business_id = p_business and active and kind = 'service';
  if not found then raise exception 'service not found'; end if;
  if not exists (select 1 from customers where id = p_customer and business_id = p_business) then raise exception 'customer not found'; end if;
  if p_staff is not null and not exists (select 1 from business_users where id = p_staff and business_id = p_business and active and bookable) then
    raise exception 'that person does not take bookings';
  end if;
  if p_staff is null and exists (select 1 from business_users where business_id = p_business and active and bookable) then
    raise exception 'choose who the booking is with';
  end if;
  if p_starts_at < now() - interval '5 minutes' then raise exception 'that time has passed'; end if;
  v_end := p_starts_at + make_interval(mins => s.duration_minutes);
  if not booking_free(p_business, p_staff, p_starts_at, v_end) then raise exception 'slot_taken'; end if;

  insert into bookings (business_id, booking_no, customer_id, service_id, staff_id, starts_at, ends_at, status,
                        price, deposit, hold_until, source, notes, created_by)
  values (p_business, next_doc_no(p_business, 'BK'), p_customer, s.id, p_staff, p_starts_at, v_end,
          case when s.deposit > 0 and p_source = 'whatsapp' then 'pending' else 'confirmed' end::booking_status,
          s.sell_price, case when p_source = 'whatsapp' then s.deposit else 0 end,
          case when s.deposit > 0 and p_source = 'whatsapp' then now() + make_interval(mins => p_hold_minutes) end,
          p_source, nullif(trim(p_notes), ''), p_user)
  returning * into b;
  return b;
end $$;

/** Moves a booking to another time (and optionally another person). */
create function reschedule_booking(p_booking uuid, p_starts_at timestamptz, p_staff uuid default null) returns bookings
language plpgsql as $$
declare b bookings; v_staff uuid; v_end timestamptz;
begin
  select * into b from bookings where id = p_booking;
  if not found then raise exception 'booking not found'; end if;
  perform pg_advisory_xact_lock(hashtext('booking:' || b.business_id));
  perform release_unpaid_bookings(b.business_id);
  select * into b from bookings where id = p_booking;
  if b.status not in ('pending', 'confirmed') then raise exception 'this booking can no longer be changed'; end if;
  if p_starts_at < now() - interval '5 minutes' then raise exception 'that time has passed'; end if;
  v_staff := coalesce(p_staff, b.staff_id);
  if v_staff is not null and not exists (select 1 from business_users where id = v_staff and business_id = b.business_id and active and bookable) then
    raise exception 'that person does not take bookings';
  end if;
  v_end := p_starts_at + (b.ends_at - b.starts_at);
  if not booking_free(b.business_id, v_staff, p_starts_at, v_end, b.id) then raise exception 'slot_taken'; end if;
  update bookings set starts_at = p_starts_at, ends_at = v_end, staff_id = v_staff, reminded_day_at = null, reminded_soon_at = null
  where id = b.id returning * into b;
  return b;
end $$;

create function cancel_booking(p_booking uuid, p_reason text default null, p_no_show boolean default false) returns bookings
language plpgsql as $$
declare b bookings;
begin
  update bookings set status = case when p_no_show then 'no_show' else 'cancelled' end::booking_status,
                      cancel_reason = nullif(trim(p_reason), '')
  where id = p_booking and status in ('pending', 'confirmed')
  returning * into b;
  if not found then raise exception 'this booking can no longer be changed'; end if;
  return b;
end $$;

/**
 * The service was done: records the sale. A deposit already paid sits on the customer's account
 * as credit, so the sale goes on account and the rest is received now with p_method.
 */
create function complete_booking(p_booking uuid, p_user uuid, p_method payment_method) returns sales
language plpgsql as $$
declare b bookings; s sales; v_rest bigint;
begin
  select * into b from bookings where id = p_booking for update;
  if not found then raise exception 'booking not found'; end if;
  if b.status not in ('pending', 'confirmed') then raise exception 'this booking is already %', b.status; end if;
  if b.deposit_paid > 0 then
    s := create_sale(b.business_id, p_user, b.customer_id, 'credit', jsonb_build_array(jsonb_build_object('product_id', b.service_id, 'qty', 1, 'unit_price', b.price)), 'dashboard');
    v_rest := s.total - b.deposit_paid;
    if v_rest > 0 and p_method <> 'credit' then
      perform record_payment(b.business_id, p_user, b.customer_id, v_rest, p_method, 'Booking ' || b.booking_no);
    end if;
  else
    s := create_sale(b.business_id, p_user, b.customer_id, p_method, jsonb_build_array(jsonb_build_object('product_id', b.service_id, 'qty', 1, 'unit_price', b.price)), 'dashboard');
  end if;
  update bookings set status = 'completed', sale_id = s.id where id = b.id;
  return s;
end $$;

revoke execute on function booking_free, create_booking, reschedule_booking, cancel_booking, complete_booking, release_unpaid_bookings
  from public, anon, authenticated;

-- ───────────────────────── Deposits paid online ─────────────────────────
alter table payment_requests drop constraint payment_requests_kind_check;
alter table payment_requests add constraint payment_requests_kind_check check (kind in ('balance', 'order', 'layby', 'subscription', 'booking'));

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
    -- Balances, orders and booking deposits: the money goes on the customer's account.
    perform record_payment(r.business_id, null, r.customer_id, r.amount, p_method, 'Online ' || r.ref);
    if r.kind = 'order' then update orders set paid_online = true where id = r.target_id; end if;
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

-- ───────────────────────── Sign-up: choose the kind of business ─────────────────────────
drop function if exists create_business(text, text);
create function create_business(p_name text, p_owner_name text, p_type text default 'retail') returns uuid
language plpgsql security definer set search_path = public as $$
declare v_id uuid; v_phone text := my_phone();
begin
  if auth.uid() is null or v_phone is null then raise exception 'sign in with a phone number first'; end if;
  if coalesce(trim(p_name), '') = '' then raise exception 'shop name is required'; end if;
  if p_type not in ('retail', 'services', 'both') then raise exception 'unknown kind of business'; end if;

  insert into businesses (name, slug, business_type) values (trim(p_name), unique_slug(p_name), p_type) returning id into v_id;
  -- In a service business the owner usually serves customers too: they take bookings until changed.
  insert into business_users (business_id, auth_user_id, name, phone, role, bookable)
  values (v_id, auth.uid(), coalesce(nullif(trim(p_owner_name), ''), 'Owner'), v_phone, 'owner', p_type <> 'retail');
  return v_id;
end $$;
revoke execute on function create_business from public, anon;
grant execute on function create_business to authenticated;
