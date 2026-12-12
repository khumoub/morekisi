-- Savings groups (motshelo) and burial societies.
--
-- A group is a kind of business whose "customers" are its members. Members pay a monthly
-- contribution; the group lends money out at an agreed monthly interest and shares the pool out at
-- the end of the cycle (accumulating motshelo), or pays the whole month's collection to one member in
-- turn (rotating). A burial society pays out when a covered member or one of their dependants dies,
-- after a waiting period and only while the member isn't too far behind.
--
-- Every movement of money is a row in group_entries (never edited, only voided), so the group's cash,
-- each member's statement and the arrears always add up. What a member owes is worked out from the
-- date they joined and the contribution in force each month (group_rates), so raising the
-- contribution doesn't change what was owed before.

alter table businesses drop constraint businesses_business_type_check;
alter table businesses add constraint businesses_business_type_check check (business_type in ('retail', 'services', 'both', 'group'));

alter table businesses
  add column group_kind text check (group_kind in ('savings', 'burial', 'both')),
  add column group_due_day smallint not null default 1 check (group_due_day between 1 and 28),
  add column group_joining_fee bigint not null default 0 check (group_joining_fee >= 0),
  add column group_savings_model text not null default 'accumulating' check (group_savings_model in ('accumulating', 'rotating')),
  add column group_loan_interest_bp integer not null default 2000 check (group_loan_interest_bp between 0 and 10000),  -- per month, flat
  add column group_cover bigint not null default 0 check (group_cover >= 0),              -- paid when a member dies
  add column group_dependent_cover bigint not null default 0 check (group_dependent_cover >= 0),
  add column group_waiting_months smallint not null default 3 check (group_waiting_months between 0 and 24),
  add column group_arrears_allowed smallint not null default 2 check (group_arrears_allowed between 0 and 24),
  add column group_cycle_start date;                                                       -- savings counted from here (last share-out)

-- The monthly contribution, from a month on. The latest row on or before a month applies to it.
create table group_rates (
  business_id uuid not null references businesses(id) on delete cascade,
  from_month  date not null check (extract(day from from_month) = 1),
  amount      bigint not null check (amount >= 0),
  primary key (business_id, from_month)
);

create type group_member_status as enum ('active', 'suspended', 'left');

create table group_members (
  id             uuid primary key default gen_random_uuid(),
  business_id    uuid not null references businesses(id) on delete cascade,
  customer_id    uuid not null references customers(id),
  member_no      text not null,
  joined_on      date not null,
  status         group_member_status not null default 'active',
  left_on        date,
  rotation_order integer,                       -- rotating groups: their turn to receive the payout
  reminded_month date,                          -- the month we last reminded them (before the due day)
  overdue_reminded_month date,                  -- the month we last told them they're behind
  created_at     timestamptz not null default now(),
  unique (business_id, customer_id),
  unique (business_id, member_no),
  check (status <> 'left' or left_on is not null)
);

create table group_dependents (
  id           uuid primary key default gen_random_uuid(),
  business_id  uuid not null references businesses(id) on delete cascade,
  member_id    uuid not null references group_members(id) on delete cascade,
  name         text not null check (length(trim(name)) between 1 and 120),
  relationship text not null check (length(trim(relationship)) between 1 and 40),
  born_on      date,
  added_on     date not null,                   -- the waiting period runs from here
  removed_on   date,
  created_at   timestamptz not null default now()
);
create index group_dependents_member on group_dependents (member_id);

create type group_loan_status as enum ('open', 'repaid', 'written_off');

create table group_loans (
  id           uuid primary key default gen_random_uuid(),
  business_id  uuid not null references businesses(id) on delete cascade,
  member_id    uuid not null references group_members(id),
  loan_no      text not null,
  principal    bigint not null check (principal > 0),
  interest_bp  integer not null check (interest_bp between 0 and 10000),
  months       smallint not null check (months between 1 and 24),
  total_due    bigint not null,
  issued_on    date not null,
  due_on       date not null,
  status       group_loan_status not null default 'open',
  closed_at    timestamptz,
  note         text,
  created_by   uuid references business_users(id),
  created_at   timestamptz not null default now(),
  unique (business_id, loan_no)
);
create index group_loans_member on group_loans (member_id, status);

create type group_claim_status as enum ('pending', 'approved', 'paid', 'declined');

create table group_claims (
  id            uuid primary key default gen_random_uuid(),
  business_id   uuid not null references businesses(id) on delete cascade,
  member_id     uuid not null references group_members(id),
  claim_no      text not null,
  deceased      text not null check (length(trim(deceased)) between 1 and 120),
  dependent_id  uuid references group_dependents(id),          -- null: the member themself
  died_on       date not null,
  amount        bigint not null check (amount > 0),
  status        group_claim_status not null default 'pending',
  warnings      text[] not null default '{}',
  decline_reason text,
  decided_by    uuid references business_users(id),
  decided_at    timestamptz,
  note          text,
  created_by    uuid references business_users(id),
  created_at    timestamptz not null default now(),
  unique (business_id, claim_no)
);
create index group_claims_queue on group_claims (business_id, status, created_at desc);

-- Money in: contribution, joining_fee, fine, loan_repayment, other_in.
-- Money out: loan_out, payout (rotating), claim, share_out, other_out.
create table group_entries (
  id          uuid primary key default gen_random_uuid(),
  business_id uuid not null references businesses(id) on delete cascade,
  member_id   uuid references group_members(id),                -- null for the group's own income / costs
  kind        text not null check (kind in ('contribution', 'joining_fee', 'fine', 'loan_repayment', 'other_in',
                                             'loan_out', 'payout', 'claim', 'share_out', 'other_out')),
  amount      bigint not null check (amount > 0),
  method      payment_method,
  reference   text check (length(reference) <= 120),
  entry_date  date not null,
  loan_id     uuid references group_loans(id),
  claim_id    uuid references group_claims(id),
  note        text check (length(note) <= 300),
  payment_ref text,                                              -- payment_requests.ref when paid online / by proof
  created_by  uuid references business_users(id),
  created_at  timestamptz not null default now(),
  voided_at   timestamptz,
  voided_by   uuid references business_users(id),
  void_reason text,
  check (kind in ('other_in', 'other_out') or member_id is not null),
  check (kind not in ('loan_out', 'loan_repayment') or loan_id is not null),
  check (kind <> 'claim' or claim_id is not null)
);
create index group_entries_member on group_entries (member_id, entry_date) where voided_at is null;
create index group_entries_business on group_entries (business_id, entry_date desc);

alter table group_rates enable row level security;
alter table group_members enable row level security;
alter table group_dependents enable row level security;
alter table group_loans enable row level security;
alter table group_claims enable row level security;
alter table group_entries enable row level security;
create policy tenant_isolation on group_rates using (business_id in (select my_business_ids()));
create policy tenant_isolation on group_members using (business_id in (select my_business_ids()));
create policy tenant_isolation on group_dependents using (business_id in (select my_business_ids()));
create policy tenant_isolation on group_loans using (business_id in (select my_business_ids()));
create policy tenant_isolation on group_claims using (business_id in (select my_business_ids()));
create policy tenant_isolation on group_entries using (business_id in (select my_business_ids()));
revoke insert, update, delete on group_rates, group_members, group_dependents, group_loans, group_claims, group_entries from anon, authenticated;

-- ───────────────────────── Creating a group ─────────────────────────
create or replace function create_business(p_name text, p_owner_name text, p_type text default 'retail') returns uuid
language plpgsql security definer set search_path = public as $$
declare v_id uuid; v_phone text := my_phone();
begin
  if auth.uid() is null or v_phone is null then raise exception 'sign in with a phone number first'; end if;
  if coalesce(trim(p_name), '') = '' then raise exception 'shop name is required'; end if;
  if p_type not in ('retail', 'services', 'both', 'group') then raise exception 'unknown kind of business'; end if;

  insert into businesses (name, slug, business_type, group_kind)
  values (trim(p_name), unique_slug(p_name), p_type, case when p_type = 'group' then 'savings' end) returning id into v_id;
  -- In a service business the owner usually serves customers too: they take bookings until changed.
  insert into business_users (business_id, auth_user_id, name, phone, role, bookable)
  values (v_id, auth.uid(), coalesce(nullif(trim(p_owner_name), ''), 'Owner'), v_phone, 'owner', p_type in ('services', 'both'));
  return v_id;
end $$;
revoke execute on function create_business from public, anon;
grant execute on function create_business to authenticated;

/** "P1,250.00", for messages people read. */
create function group_pula(p_thebe bigint) returns text
language sql immutable as $$
  select case when p_thebe < 0 then '-' else '' end || 'P' || to_char(abs(p_thebe) / 100.0, 'FM999,999,999,990.00');
$$;

-- ───────────────────────── Dates ─────────────────────────
create function group_today(p_business uuid) returns date
language sql stable as $$
  select (now() at time zone timezone)::date from businesses where id = p_business;
$$;

/** The first month a member owes: the month they joined if they joined by the due day, otherwise the next. */
create function group_first_month(p_joined date, p_due_day int) returns date
language sql immutable as $$
  select (date_trunc('month', p_joined) + case when extract(day from p_joined) <= p_due_day then interval '0' else interval '1 month' end)::date;
$$;

/** The last month that has fallen due by p_day (its due day has been reached). */
create function group_last_due_month(p_day date, p_due_day int) returns date
language sql immutable as $$
  select (date_trunc('month', p_day) - case when extract(day from p_day) >= p_due_day then interval '0' else interval '1 month' end)::date;
$$;

create function group_rate(p_business uuid, p_month date) returns bigint
language sql stable as $$
  select coalesce((select amount from group_rates where business_id = p_business and from_month <= p_month order by from_month desc limit 1), 0);
$$;

/** What a member has had to pay in contributions up to p_day (by month, at the rate in force each month). */
create function group_dues(p_member uuid, p_day date) returns table (months int, amount bigint)
language sql stable as $$
  with m as (select gm.*, b.group_due_day from group_members gm join businesses b on b.id = gm.business_id where gm.id = p_member),
  span as (
    select m.business_id, group_first_month(m.joined_on, m.group_due_day) as first_month,
           group_last_due_month(least(p_day, coalesce(m.left_on, p_day)), m.group_due_day) as last_month
    from m
  )
  select count(*)::int, coalesce(sum(group_rate(span.business_id, mon::date)), 0)::bigint
  from span, generate_series(span.first_month, span.last_month, interval '1 month') mon
  where span.last_month >= span.first_month;
$$;

-- ───────────────────────── Where every member stands ─────────────────────────
create function group_positions(p_business uuid) returns table (
  member_id uuid, customer_id uuid, name text, phone text, wa_id text, member_no text, status group_member_status,
  joined_on date, rotation_order integer, months_due int, dues bigint, contributed bigint, arrears bigint,
  months_behind int, monthly bigint, cycle_saved bigint, loan_owed bigint, covered_from date, covered boolean
)
language sql stable as $$
  with b as (select *, (now() at time zone timezone)::date as today from businesses where id = p_business),
  paid as (
    select e.member_id,
           sum(e.amount) filter (where e.kind = 'contribution') as contributed,
           sum(e.amount) filter (where e.kind = 'contribution' and e.entry_date >= coalesce(b.group_cycle_start, '1900-01-01')) as cycle_saved
    from group_entries e, b where e.business_id = p_business and e.voided_at is null group by e.member_id
  ),
  loans as (
    select l.member_id, sum(l.total_due - coalesce(r.repaid, 0)) as owed
    from group_loans l
    left join (select loan_id, sum(amount) as repaid from group_entries where kind = 'loan_repayment' and voided_at is null group by loan_id) r on r.loan_id = l.id
    where l.business_id = p_business and l.status = 'open' group by l.member_id
  )
  select gm.id, c.id, c.name, c.phone, c.wa_id, gm.member_no, gm.status, gm.joined_on, gm.rotation_order,
         d.months, d.amount, coalesce(p.contributed, 0)::bigint,
         (d.amount - coalesce(p.contributed, 0))::bigint,
         case when d.amount - coalesce(p.contributed, 0) <= 0 then 0
              when group_rate(p_business, date_trunc('month', b.today)::date) = 0 then 0
              else ceil((d.amount - coalesce(p.contributed, 0))::numeric / group_rate(p_business, date_trunc('month', b.today)::date))::int end,
         group_rate(p_business, date_trunc('month', b.today)::date),
         coalesce(p.cycle_saved, 0)::bigint,
         coalesce(l.owed, 0)::bigint,
         (gm.joined_on + make_interval(months => b.group_waiting_months))::date,
         gm.status = 'active'
           and gm.joined_on + make_interval(months => b.group_waiting_months) <= b.today
           and (d.amount - coalesce(p.contributed, 0)) <= b.group_arrears_allowed * group_rate(p_business, date_trunc('month', b.today)::date)
  from group_members gm
  join b on true
  join customers c on c.id = gm.customer_id
  cross join lateral group_dues(gm.id, b.today) d
  left join paid p on p.member_id = gm.id
  left join loans l on l.member_id = gm.id
  where gm.business_id = p_business;
$$;

/** The group's money: in, out and in hand. */
create function group_cash(p_business uuid) returns table (kind text, total bigint)
language sql stable as $$
  select kind, sum(amount)::bigint from group_entries where business_id = p_business and voided_at is null group by kind;
$$;

-- ───────────────────────── Settings ─────────────────────────
create function set_group_settings(
  p_business uuid, p_kind text, p_contribution bigint, p_due_day int, p_joining_fee bigint, p_model text,
  p_interest_bp int, p_cover bigint, p_dependent_cover bigint, p_waiting int, p_arrears int
) returns void
language plpgsql as $$
declare v_today date := group_today(p_business); v_due int; v_from date;
begin
  if p_contribution is null or p_contribution < 0 then raise exception 'enter the monthly contribution'; end if;
  select group_due_day into v_due from businesses where id = p_business;
  update businesses set group_kind = p_kind, group_due_day = p_due_day, group_joining_fee = coalesce(p_joining_fee, 0),
    group_savings_model = p_model, group_loan_interest_bp = p_interest_bp, group_cover = coalesce(p_cover, 0),
    group_dependent_cover = coalesce(p_dependent_cover, 0), group_waiting_months = p_waiting, group_arrears_allowed = p_arrears
  where id = p_business and business_type = 'group';
  if not found then raise exception 'this business is not a group'; end if;
  if not exists (select 1 from group_entries where business_id = p_business and kind = 'contribution') then
    -- nothing paid yet (setting up, or fixing a typo): the amount applies from the start
    v_from := '1900-01-01';
  else
    -- a change applies from the first month that hasn't fallen due yet (under the old due day)
    v_from := (group_last_due_month(v_today, v_due) + interval '1 month')::date;
  end if;
  if p_contribution <> group_rate(p_business, v_from) or exists (select 1 from group_rates where business_id = p_business and from_month > v_from) then
    insert into group_rates (business_id, from_month, amount) values (p_business, v_from, p_contribution)
    on conflict (business_id, from_month) do update set amount = excluded.amount;
    -- a change made earlier for a later month is replaced by this one
    delete from group_rates where business_id = p_business and from_month > v_from;
  end if;
end $$;

-- ───────────────────────── Members ─────────────────────────
create function add_group_member(p_business uuid, p_customer uuid, p_joined date, p_user uuid) returns group_members
language plpgsql as $$
declare m group_members;
begin
  if not exists (select 1 from businesses where id = p_business and business_type = 'group') then raise exception 'this business is not a group'; end if;
  if not exists (select 1 from customers where id = p_customer and business_id = p_business) then raise exception 'customer not found'; end if;
  if exists (select 1 from group_members where business_id = p_business and customer_id = p_customer) then raise exception 'already a member'; end if;
  insert into group_members (business_id, customer_id, member_no, joined_on, rotation_order)
  values (p_business, p_customer, next_doc_no(p_business, 'MB'), coalesce(p_joined, group_today(p_business)),
          (select coalesce(max(rotation_order), 0) + 1 from group_members where business_id = p_business))
  returning * into m;
  return m;
end $$;

create function set_group_member_status(p_member uuid, p_status group_member_status) returns group_members
language plpgsql as $$
declare m group_members;
begin
  update group_members set status = p_status,
    left_on = case when p_status = 'left' then coalesce(left_on, group_today(business_id)) else null end
  where id = p_member returning * into m;
  if not found then raise exception 'member not found'; end if;
  return m;
end $$;

-- ───────────────────────── Money ─────────────────────────
create function record_group_entry(
  p_business uuid, p_member uuid, p_kind text, p_amount bigint, p_method payment_method, p_reference text,
  p_date date, p_user uuid, p_note text default null, p_loan uuid default null, p_payment_ref text default null
) returns group_entries
language plpgsql as $$
declare e group_entries; v_owed bigint; v_cash bigint;
begin
  if p_amount is null or p_amount <= 0 then raise exception 'enter the amount'; end if;
  if p_kind not in ('contribution', 'joining_fee', 'fine', 'loan_repayment', 'other_in', 'payout', 'other_out') then
    raise exception 'that kind of entry is recorded elsewhere';
  end if;
  if p_member is not null and not exists (select 1 from group_members where id = p_member and business_id = p_business) then
    raise exception 'member not found';
  end if;
  if p_kind = 'loan_repayment' then
    select l.total_due - coalesce((select sum(amount) from group_entries where loan_id = l.id and kind = 'loan_repayment' and voided_at is null), 0)
      into v_owed from group_loans l where l.id = p_loan and l.member_id = p_member and l.status = 'open' for update;
    if v_owed is null then raise exception 'that loan is not open'; end if;
    if p_amount > v_owed then raise exception 'that is more than the % still owed on the loan', group_pula(v_owed); end if;
  end if;
  if p_kind in ('payout', 'other_out') then
    select coalesce(sum(case when kind in ('contribution', 'joining_fee', 'fine', 'loan_repayment', 'other_in') then amount else -amount end), 0)
      into v_cash from group_entries where business_id = p_business and voided_at is null;
    if p_amount > v_cash then raise exception 'the group only has % in hand', group_pula(v_cash); end if;
  end if;

  insert into group_entries (business_id, member_id, kind, amount, method, reference, entry_date, loan_id, note, payment_ref, created_by)
  values (p_business, p_member, p_kind, p_amount, p_method, nullif(trim(p_reference), ''), coalesce(p_date, group_today(p_business)),
          case when p_kind = 'loan_repayment' then p_loan end, nullif(trim(p_note), ''), p_payment_ref, p_user)
  returning * into e;
  if p_kind = 'loan_repayment' and p_amount = v_owed then
    update group_loans set status = 'repaid', closed_at = now() where id = p_loan;
  end if;
  return e;
end $$;

create function void_group_entry(p_entry uuid, p_user uuid, p_reason text) returns group_entries
language plpgsql as $$
declare e group_entries;
begin
  if coalesce(trim(p_reason), '') = '' then raise exception 'say why it is being cancelled'; end if;
  update group_entries set voided_at = now(), voided_by = p_user, void_reason = trim(p_reason)
  where id = p_entry and voided_at is null returning * into e;
  if not found then raise exception 'entry not found or already cancelled'; end if;
  if e.kind = 'loan_repayment' then update group_loans set status = 'open', closed_at = null where id = e.loan_id and status = 'repaid'; end if;
  if e.kind = 'loan_out' then update group_loans set status = 'written_off', closed_at = now(), note = coalesce(note || ' · ', '') || 'cancelled: ' || trim(p_reason) where id = e.loan_id; end if;
  if e.kind = 'claim' then update group_claims set status = 'approved' where id = e.claim_id and status = 'paid'; end if;
  return e;
end $$;

/** Lend a member money from the group's cash: flat interest per month over the agreed months. */
create function issue_group_loan(p_business uuid, p_member uuid, p_principal bigint, p_months int, p_method payment_method, p_user uuid, p_note text default null) returns group_loans
language plpgsql as $$
declare l group_loans; v_bp int; v_cash bigint; v_today date := group_today(p_business);
begin
  if p_principal is null or p_principal <= 0 then raise exception 'enter the amount to lend'; end if;
  if p_months is null or p_months not between 1 and 24 then raise exception 'choose 1 to 24 months'; end if;
  if not exists (select 1 from group_members where id = p_member and business_id = p_business and status = 'active') then raise exception 'only active members can borrow'; end if;
  select group_loan_interest_bp into v_bp from businesses where id = p_business and business_type = 'group' for update;
  if v_bp is null then raise exception 'this business is not a group'; end if;
  select coalesce(sum(case when kind in ('contribution', 'joining_fee', 'fine', 'loan_repayment', 'other_in') then amount else -amount end), 0)
    into v_cash from group_entries where business_id = p_business and voided_at is null;
  if p_principal > v_cash then raise exception 'the group only has % in hand', group_pula(v_cash); end if;

  insert into group_loans (business_id, member_id, loan_no, principal, interest_bp, months, total_due, issued_on, due_on, note, created_by)
  values (p_business, p_member, next_doc_no(p_business, 'LN'), p_principal, v_bp, p_months,
          p_principal + round(p_principal::numeric * v_bp * p_months / 10000)::bigint,
          v_today, (v_today + make_interval(months => p_months))::date, nullif(trim(p_note), ''), p_user)
  returning * into l;
  insert into group_entries (business_id, member_id, kind, amount, method, entry_date, loan_id, created_by)
  values (p_business, p_member, 'loan_out', p_principal, p_method, v_today, l.id, p_user);
  return l;
end $$;

-- ───────────────────────── Burial claims ─────────────────────────
create function create_group_claim(
  p_business uuid, p_member uuid, p_dependent uuid, p_died_on date, p_amount bigint, p_warnings text[], p_user uuid, p_note text default null
) returns group_claims
language plpgsql as $$
declare c group_claims; v_name text;
begin
  if p_died_on is null or p_died_on > group_today(p_business) then raise exception 'enter the date they passed away'; end if;
  if p_amount is null or p_amount <= 0 then raise exception 'enter the amount to pay'; end if;
  if p_dependent is null then
    select cu.name into v_name from group_members m join customers cu on cu.id = m.customer_id where m.id = p_member and m.business_id = p_business;
  else
    select d.name into v_name from group_dependents d where d.id = p_dependent and d.member_id = p_member and d.business_id = p_business;
  end if;
  if v_name is null then raise exception 'member or dependant not found'; end if;
  if exists (select 1 from group_claims where member_id = p_member and dependent_id is not distinct from p_dependent and status <> 'declined') then
    raise exception 'there is already a claim for %', v_name;
  end if;
  insert into group_claims (business_id, member_id, claim_no, deceased, dependent_id, died_on, amount, warnings, note, created_by)
  values (p_business, p_member, next_doc_no(p_business, 'CL'), v_name, p_dependent, p_died_on, p_amount, coalesce(p_warnings, '{}'), nullif(trim(p_note), ''), p_user)
  returning * into c;
  return c;
end $$;

create function decide_group_claim(p_claim uuid, p_user uuid, p_approve boolean, p_reason text default null) returns group_claims
language plpgsql as $$
declare c group_claims;
begin
  if not p_approve and coalesce(trim(p_reason), '') = '' then raise exception 'say why the claim is declined'; end if;
  update group_claims set status = case when p_approve then 'approved' else 'declined' end::group_claim_status,
    decline_reason = case when p_approve then null else trim(p_reason) end, decided_by = p_user, decided_at = now()
  where id = p_claim and status = 'pending' returning * into c;
  if not found then raise exception 'this claim has already been decided'; end if;
  return c;
end $$;

create function pay_group_claim(p_claim uuid, p_user uuid, p_method payment_method, p_reference text) returns group_entries
language plpgsql as $$
declare c group_claims; e group_entries; v_cash bigint;
begin
  select * into c from group_claims where id = p_claim for update;
  if not found or c.status <> 'approved' then raise exception 'only approved claims can be paid'; end if;
  select coalesce(sum(case when kind in ('contribution', 'joining_fee', 'fine', 'loan_repayment', 'other_in') then amount else -amount end), 0)
    into v_cash from group_entries where business_id = c.business_id and voided_at is null;
  if c.amount > v_cash then raise exception 'the group only has % in hand', group_pula(v_cash); end if;
  insert into group_entries (business_id, member_id, kind, amount, method, reference, entry_date, claim_id, created_by)
  values (c.business_id, c.member_id, 'claim', c.amount, p_method, nullif(trim(p_reference), ''), group_today(c.business_id), c.id, p_user)
  returning * into e;
  update group_claims set status = 'paid' where id = p_claim;
  return e;
end $$;

-- ───────────────────────── Share-out (end of the savings cycle) ─────────────────────────
/** p_shares: [{"member": uuid, "amount": thebe}, ...]. Starts a new cycle the day after. */
create function record_share_out(p_business uuid, p_shares jsonb, p_method payment_method, p_user uuid) returns integer
language plpgsql as $$
declare v_total bigint; v_cash bigint; v_count int; v_today date := group_today(p_business);
begin
  select coalesce(sum((s->>'amount')::bigint), 0), count(*) into v_total, v_count from jsonb_array_elements(p_shares) s where (s->>'amount')::bigint > 0;
  if v_count = 0 then raise exception 'nothing to share out'; end if;
  if exists (select 1 from jsonb_array_elements(p_shares) s
             where not exists (select 1 from group_members m where m.id = (s->>'member')::uuid and m.business_id = p_business)) then
    raise exception 'member not found';
  end if;
  perform 1 from businesses where id = p_business for update;
  select coalesce(sum(case when kind in ('contribution', 'joining_fee', 'fine', 'loan_repayment', 'other_in') then amount else -amount end), 0)
    into v_cash from group_entries where business_id = p_business and voided_at is null;
  if v_total > v_cash then raise exception 'the group only has % in hand', group_pula(v_cash); end if;
  insert into group_entries (business_id, member_id, kind, amount, method, entry_date, note, created_by)
  select p_business, (s->>'member')::uuid, 'share_out', (s->>'amount')::bigint, p_method, v_today, 'Share-out', p_user
  from jsonb_array_elements(p_shares) s where (s->>'amount')::bigint > 0;
  update businesses set group_cycle_start = v_today + 1 where id = p_business;
  return v_count;
end $$;

-- ───────────────────────── Paying by link or proof of payment ─────────────────────────
alter table payment_requests drop constraint payment_requests_kind_check;
alter table payment_requests add constraint payment_requests_kind_check
  check (kind in ('balance', 'order', 'layby', 'subscription', 'booking', 'job', 'contribution', 'group_loan'));
alter table payment_proofs drop constraint payment_proofs_kind_check;
alter table payment_proofs add constraint payment_proofs_kind_check
  check (kind in ('balance', 'order', 'layby', 'booking', 'job', 'contribution', 'group_loan'));

/** What a customer could be paying for right now, with what's still due on each. */
create or replace function payment_targets(p_customer uuid) returns table (kind text, target_id uuid, label text, due bigint)
language sql stable as $$
  select 'order', o.id, o.order_no, o.total
    from orders o where o.customer_id = p_customer and not o.paid_online
     and o.status in ('pending_approval', 'confirmed', 'ready', 'out_for_delivery')
  union all
  select 'job', j.id, j.job_no || ' ' || j.item, t.total - j.paid
    from job_cards j join job_card_totals t on t.job_id = j.id
   where j.customer_id = p_customer and j.status in ('quoted', 'approved', 'in_progress', 'ready') and t.total > j.paid
  union all
  select 'booking', b.id, b.booking_no || ' deposit', b.deposit - b.deposit_paid
    from bookings b where b.customer_id = p_customer and b.status = 'pending' and b.deposit > b.deposit_paid
  union all
  select 'layby', l.id, l.layby_no, l.total - l.paid
    from laybys l where l.customer_id = p_customer and l.status = 'open' and l.total > l.paid
  union all
  -- a group member: what they're behind on, or else next month's contribution (paying ahead)
  select 'contribution', p.member_id,
         case when p.arrears > 0 then 'contributions owed' else 'next contribution' end,
         case when p.arrears > 0 then p.arrears else p.monthly end
    from group_members gm cross join lateral group_positions(gm.business_id) p
   where gm.customer_id = p_customer and p.member_id = gm.id and gm.status <> 'left' and (p.arrears > 0 or p.monthly > 0)
  union all
  select 'group_loan', l.id, l.loan_no || ' loan',
         l.total_due - coalesce((select sum(amount) from group_entries e where e.loan_id = l.id and e.kind = 'loan_repayment' and e.voided_at is null), 0)
    from group_loans l join group_members gm on gm.id = l.member_id
   where gm.customer_id = p_customer and l.status = 'open'
  union all
  select 'balance', null, 'account balance', c.balance::bigint
    from customer_balances c where c.customer_id = p_customer and c.balance > 0;
$$;

create or replace function apply_online_payment(p_ref text, p_method payment_method, p_provider_ref text default null) returns payment_requests
language plpgsql as $$
declare r payment_requests; l laybys; v_apply bigint; v_member uuid; v_owed bigint; v_day date;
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
  elsif r.kind in ('contribution', 'group_loan')
        or (r.kind = 'balance' and exists (select 1 from businesses where id = r.business_id and business_type = 'group')) then
    -- A group's money is the members' money, not sales: it goes in the group's book, never on a
    -- customer account. Paying more than a loan's balance keeps the rest as contributions.
    v_day := group_today(r.business_id);
    select id into v_member from group_members where business_id = r.business_id and customer_id = r.customer_id;
    v_apply := 0;
    if r.kind = 'group_loan' then
      select gl.total_due - coalesce((select sum(amount) from group_entries e where e.loan_id = gl.id and e.kind = 'loan_repayment' and e.voided_at is null), 0)
        into v_owed from group_loans gl where gl.id = r.target_id and gl.status = 'open' for update;
      v_apply := least(r.amount, greatest(coalesce(v_owed, 0), 0));
      if v_apply > 0 then
        insert into group_entries (business_id, member_id, kind, amount, method, reference, entry_date, loan_id, payment_ref)
        values (r.business_id, v_member, 'loan_repayment', v_apply, p_method, p_provider_ref, v_day, r.target_id, r.ref);
        if v_apply = v_owed then update group_loans set status = 'repaid', closed_at = now() where id = r.target_id; end if;
      end if;
    end if;
    if r.amount > v_apply then
      -- from someone who isn't (or is no longer) on the member list: kept as the group's money for the committee to sort out
      insert into group_entries (business_id, member_id, kind, amount, method, reference, entry_date, payment_ref, note)
      values (r.business_id, v_member, case when v_member is null then 'other_in' else 'contribution' end, r.amount - v_apply, p_method, p_provider_ref, v_day, r.ref,
              case when v_member is null then 'From ' || coalesce((select name from customers where id = r.customer_id), 'someone') || ', not a member'
                   when r.kind = 'group_loan' then 'More than the loan balance' end);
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

revoke execute on function group_pula, group_today, group_first_month, group_last_due_month, group_rate, group_dues, group_positions, group_cash,
  set_group_settings, add_group_member, set_group_member_status, record_group_entry, void_group_entry, issue_group_loan,
  create_group_claim, decide_group_claim, pay_group_claim, record_share_out, payment_targets
  from public, anon, authenticated;
