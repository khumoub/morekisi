-- Proof of payment: customers send a screenshot of an Orange Money / MyZaka / Smega message or a
-- bank transfer, and we read it, match it to what they owe and ask a person to confirm.
--
-- A screenshot is never recorded as money by itself (they're easy to fake): an owner or manager
-- confirms it, after checking their account, and only then is the payment recorded. Confirming goes
-- through apply_online_payment, so the money lands on the order / deposit / job / lay-bye / account
-- exactly as an online payment would.

-- How customers pay the business, e.g. "Orange Money 71 234 567 (Neo Molefe) · FNB 62012345678".
-- Used to warn when a screenshot shows money sent to someone else.
alter table businesses add column payment_details text check (length(payment_details) <= 500);

create type proof_status as enum ('pending', 'confirmed', 'rejected');

create table payment_proofs (
  id            uuid primary key default gen_random_uuid(),
  business_id   uuid not null references businesses(id) on delete cascade,
  customer_id   uuid not null references customers(id),
  receipt_id    uuid not null references receipts(id),   -- the photo
  image_sha256  text not null,
  caption       text,
  status        proof_status not null default 'pending',
  -- What the photo says (null without AI or when it couldn't be read)
  amount        bigint check (amount > 0),
  method        payment_method check (method is null or method in ('orange_money', 'myzaka', 'smega', 'eft', 'card')),
  reference     text,
  paid_on       date,
  paid_to       text,
  payer         text,
  -- What we think it pays for (staff can change it when confirming)
  kind          text check (kind in ('balance', 'order', 'layby', 'booking', 'job')),
  target_id     uuid,
  target_label  text,
  warnings      text[] not null default '{}',
  -- The decision
  confirmed_amount bigint,
  confirmed_method payment_method,
  payment_ref   text,                                      -- payment_requests.ref of the recorded payment
  reject_reason text,
  decided_by    uuid references business_users(id),
  decided_at    timestamptz,
  created_at    timestamptz not null default now(),
  check (kind is null or kind = 'balance' or target_id is not null)
);
create index payment_proofs_queue on payment_proofs (business_id, status, created_at desc);
create index payment_proofs_reference on payment_proofs (business_id, lower(reference)) where reference is not null;
create index payment_proofs_image on payment_proofs (business_id, image_sha256);

alter table payment_proofs enable row level security;
create policy tenant_isolation on payment_proofs using (business_id in (select my_business_ids()));
revoke insert, update, delete on payment_proofs from anon, authenticated;

alter table payment_requests drop constraint payment_requests_kind_check;
alter table payment_requests add constraint payment_requests_kind_check check (kind in ('balance', 'order', 'layby', 'subscription', 'booking', 'job'));

/** What a customer could be paying for right now, with what's still due on each. */
create function payment_targets(p_customer uuid) returns table (kind text, target_id uuid, label text, due bigint)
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
  select 'balance', null, 'account balance', c.balance::bigint
    from customer_balances c where c.customer_id = p_customer and c.balance > 0;
$$;

/** An owner or manager checked their account and the money is there: record it. */
create function confirm_payment_proof(p_proof uuid, p_user uuid, p_amount bigint, p_method payment_method, p_kind text, p_target uuid) returns payment_proofs
language plpgsql as $$
declare p payment_proofs; v_ref text; v_label text;
begin
  select * into p from payment_proofs where id = p_proof for update;
  if not found then raise exception 'proof not found'; end if;
  if p.status <> 'pending' then raise exception 'this payment has already been %', p.status; end if;
  if p_amount is null or p_amount <= 0 then raise exception 'enter the amount received'; end if;
  if p_method not in ('orange_money', 'myzaka', 'smega', 'eft', 'card', 'cash') then raise exception 'choose how the money was paid'; end if;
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

create function reject_payment_proof(p_proof uuid, p_user uuid, p_reason text) returns payment_proofs
language plpgsql as $$
declare p payment_proofs;
begin
  update payment_proofs set status = 'rejected', reject_reason = nullif(trim(p_reason), ''), decided_by = p_user, decided_at = now()
  where id = p_proof and status = 'pending' returning * into p;
  if not found then raise exception 'this payment has already been checked'; end if;
  return p;
end $$;

revoke execute on function payment_targets, confirm_payment_proof, reject_payment_proof from public, anon, authenticated;
