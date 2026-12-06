-- Phase 3: staff clock-in/out and sales commission

-- Commission on the sales a staff member records, in basis points of sales excl. VAT (250 = 2.5%)
alter table business_users add column commission_bp integer not null default 0 check (commission_bp between 0 and 5000);

create table shifts (
  id          uuid primary key default gen_random_uuid(),
  business_id uuid not null references businesses(id) on delete cascade,
  user_id     uuid not null references business_users(id) on delete cascade,
  clock_in    timestamptz not null default now(),
  clock_out   timestamptz,
  closed_by   uuid references business_users(id),   -- someone else clocked them out (forgot)
  check (clock_out is null or clock_out > clock_in)
);
create index shifts_business_in on shifts (business_id, clock_in);
-- One open shift per person
create unique index shifts_one_open on shifts (user_id) where clock_out is null;

/** Returns the open shift, starting one if needed (`started` = false when already clocked in). */
create function clock_in(p_business uuid, p_user uuid)
returns table (shift_id uuid, clock_in timestamptz, started boolean)
language plpgsql as $$
declare s shifts;
begin
  select * into s from shifts where user_id = p_user and clock_out is null;
  if found then return query select s.id, s.clock_in, false; return; end if;
  insert into shifts (business_id, user_id) values (p_business, p_user) returning * into s;
  return query select s.id, s.clock_in, true;
end $$;

/** Closes the open shift. No rows when the person wasn't clocked in. */
create function clock_out(p_user uuid, p_by uuid default null)
returns table (shift_id uuid, clock_in timestamptz, clock_out timestamptz)
language plpgsql as $$
declare s shifts;
begin
  update shifts set clock_out = greatest(now(), shifts.clock_in + interval '1 second'),
                    closed_by = case when p_by is not null and p_by <> p_user then p_by end
  where user_id = p_user and shifts.clock_out is null
  returning * into s;
  if found then return query select s.id, s.clock_in, s.clock_out; end if;
end $$;

alter table shifts enable row level security;
create policy tenant_isolation on shifts using (business_id in (select my_business_ids()));
revoke insert, update, delete on shifts from anon, authenticated;
revoke execute on function clock_in, clock_out from public, anon, authenticated;
