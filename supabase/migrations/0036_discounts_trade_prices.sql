-- Discounts and trade prices. Products can have a trade (wholesale) price, given to customers
-- marked as trade customers. Each sale line records its normal price for that customer
-- (list_price) next to the price charged, so discounts given can be reported. Who may discount
-- how much is checked by the server (staff: up to the business's max_discount_bp; more needs an
-- owner or manager), as it already is for WhatsApp sales.
-- Also: a credit note's amount is its share of the sale's total, so shops whose prices exclude
-- VAT get the VAT back too.

alter table products add column trade_price bigint check (trade_price is null or trade_price >= 0);
alter table customers add column trade boolean not null default false;
alter table sale_items add column list_price bigint;

/** The normal price of a product for a customer: the trade price for trade customers, if it has one. */
create function normal_price(p_product uuid, p_customer uuid) returns bigint
language sql stable as $$
  select case when c.trade and p.trade_price is not null then p.trade_price else p.sell_price end
  from products p left join customers c on c.id = p_customer
  where p.id = p_product;
$$;

create or replace function create_sale(
  p_business uuid, p_user uuid, p_customer uuid, p_method payment_method,
  p_items jsonb, p_channel channel default 'whatsapp', p_quotation uuid default null
) returns sales
language plpgsql as $$
declare
  b        businesses;
  s        sales;
  it       jsonb;
  pr       products;
  v_qty    numeric;
  v_list   bigint;
  v_price  bigint;
  v_line   bigint;
  v_total  bigint := 0;
  v_cost   bigint := 0;
  v_vat    bigint;
begin
  select * into b from businesses where id = p_business;
  if not found then raise exception 'business not found'; end if;
  if jsonb_array_length(p_items) = 0 then raise exception 'sale has no items'; end if;

  insert into sales (business_id, invoice_no, customer_id, payment_method,
                     subtotal_excl, vat_amount, total, cost_total, quotation_id, channel, created_by)
  values (p_business, next_doc_no(p_business, 'INV'), p_customer, p_method,
          0, 0, 0, 0, p_quotation, p_channel, p_user)
  returning * into s;

  for it in select * from jsonb_array_elements(p_items) loop
    select * into pr from products where id = (it->>'product_id')::uuid and business_id = p_business;
    if not found then raise exception 'product % not found', it->>'product_id'; end if;
    v_qty   := (it->>'qty')::numeric;
    v_list  := normal_price(pr.id, p_customer);
    v_price := coalesce((it->>'unit_price')::bigint, v_list);
    if v_price < 0 then raise exception 'a price can''t be below 0'; end if;
    v_line  := round(v_qty * v_price);

    insert into sale_items (sale_id, product_id, description, qty, unit_price, unit_cost, line_total, list_price)
    values (s.id, pr.id, coalesce(it->>'description', pr.name), v_qty, v_price, pr.cost_price, v_line, v_list);

    if pr.track_stock then
      insert into stock_movements (business_id, product_id, qty, type, sale_id, created_by)
      values (p_business, pr.id, -v_qty, 'sale', s.id, p_user);
    end if;

    v_total := v_total + v_line;
    v_cost  := v_cost + round(v_qty * pr.cost_price);
  end loop;

  if not b.vat_registered then
    v_vat := 0;
  elsif b.prices_include_vat then
    v_vat := round(v_total * b.vat_rate_bp / (10000.0 + b.vat_rate_bp));
  else
    v_vat := round(v_total * b.vat_rate_bp / 10000.0);
    v_total := v_total + v_vat;
  end if;

  update sales set
    total = v_total, vat_amount = v_vat, subtotal_excl = v_total - v_vat, cost_total = v_cost
  where id = s.id returning * into s;

  if p_quotation is not null then
    update quotations set status = 'accepted' where id = p_quotation and business_id = p_business;
  end if;
  return s;
end $$;

create or replace function create_quote(
  p_business uuid, p_user uuid, p_customer uuid, p_customer_name text, p_items jsonb, p_valid_days int default 14
) returns quotations
language plpgsql as $$
declare
  b       businesses;
  q       quotations;
  it      jsonb;
  pr      products;
  v_qty   numeric;
  v_price bigint;
  v_line  bigint;
  v_total bigint := 0;
  v_vat   bigint;
begin
  select * into b from businesses where id = p_business;
  if not found then raise exception 'business not found'; end if;
  if jsonb_array_length(p_items) = 0 then raise exception 'quotation has no items'; end if;

  insert into quotations (business_id, quote_no, customer_id, customer_name, total, valid_until, created_by)
  values (p_business, next_doc_no(p_business, 'QT'), p_customer, nullif(trim(p_customer_name), ''), 0,
          current_date + greatest(p_valid_days, 1), p_user)
  returning * into q;

  for it in select * from jsonb_array_elements(p_items) loop
    select * into pr from products where id = (it->>'product_id')::uuid and business_id = p_business;
    if not found then raise exception 'product % not found', it->>'product_id'; end if;
    v_qty   := (it->>'qty')::numeric;
    v_price := coalesce((it->>'unit_price')::bigint, normal_price(pr.id, p_customer));
    v_line  := round(v_qty * v_price);
    insert into quotation_items (quotation_id, product_id, description, qty, unit_price, line_total)
    values (q.id, pr.id, pr.name, v_qty, v_price, v_line);
    v_total := v_total + v_line;
  end loop;

  if not b.vat_registered then
    v_vat := 0;
  elsif b.prices_include_vat then
    v_vat := round(v_total * b.vat_rate_bp / (10000.0 + b.vat_rate_bp));
  else
    v_vat := round(v_total * b.vat_rate_bp / 10000.0);
    v_total := v_total + v_vat;
  end if;

  update quotations set total = v_total, vat_amount = v_vat, subtotal_excl = v_total - v_vat
  where id = q.id returning * into q;
  return q;
end $$;

/** Discounts given in a period: below each line's normal price, net of returns. */
create function discounts_given(p_business uuid, p_from timestamptz, p_to timestamptz)
returns table (lines bigint, amount bigint)
language sql stable as $$
  select count(*) filter (where s.kind = 'sale'),
         coalesce(sum(round(i.qty * (i.list_price - i.unit_price))), 0)::bigint
  from sale_items i join sales s on s.id = i.sale_id
  left join sale_items o on o.id = i.returned_item
  where s.business_id = p_business and s.status = 'completed'
    and s.created_at >= p_from and s.created_at < p_to
    and coalesce(i.list_price, o.list_price) is not null
    and coalesce(i.list_price, o.list_price) > i.unit_price;
$$;

-- Credit notes: list_price follows the original line; the amount is the note's share of the
-- sale's total (VAT included whether or not prices include it)
create or replace function create_credit_note(p_sale uuid, p_user uuid, p_items jsonb, p_method payment_method, p_reason text)
returns sales
language plpgsql as $$
declare
  s sales; cn sales; it jsonb; r record; v_qty numeric; v_line bigint; v_cost bigint;
  v_lines_total bigint := 0; v_cost_total bigint := 0; v_sale_lines bigint; v_total bigint; v_vat bigint;
  v_prev_vat bigint; v_prev_total bigint; v_lines jsonb := '[]'::jsonb; v_all_back boolean;
begin
  select * into s from sales where id = p_sale for update;
  if not found or s.kind <> 'sale' then raise exception 'sale not found'; end if;
  if s.status <> 'completed' then raise exception 'sale % is void', s.invoice_no; end if;
  if p_method::text in ('layby', 'loyalty') then raise exception 'choose how the money was given back'; end if;
  if p_method = 'credit' and s.customer_id is null then raise exception 'a refund to an account needs a customer on the sale'; end if;
  if coalesce(trim(p_reason), '') = '' then raise exception 'give a reason for the return'; end if;
  if p_items is null or jsonb_array_length(p_items) = 0 then raise exception 'choose what is being returned'; end if;

  for it in select * from jsonb_array_elements(p_items) loop
    v_qty := (it->>'qty')::numeric;
    if v_qty is null or v_qty <= 0 then raise exception 'return quantities must be more than 0'; end if;
    select * into r from sale_item_returnable where id = (it->>'item_id')::bigint and sale_id = s.id;
    if not found then raise exception 'that item is not on %', s.invoice_no; end if;
    if v_lines @> jsonb_build_array(jsonb_build_object('item_id', r.id)) then raise exception '% is listed twice', r.description; end if;
    if v_qty > r.returnable_qty then
      raise exception 'only % of % can still be returned', r.returnable_qty, r.description;
    end if;
    v_line := case when v_qty = r.returnable_qty then r.line_total - r.returned_amount else round(v_qty * r.line_total / r.qty) end;
    select round(v_qty * unit_cost) into v_cost from sale_items where id = r.id;
    v_lines_total := v_lines_total + v_line;
    v_cost_total := v_cost_total + v_cost;
    v_lines := v_lines || jsonb_build_object('item_id', r.id, 'product_id', r.product_id, 'description', r.description, 'qty', v_qty,
      'unit_price', r.unit_price, 'line', v_line, 'cost', v_cost, 'restock', coalesce((it->>'restock')::boolean, true));
  end loop;

  select coalesce(-sum(total), 0), coalesce(-sum(vat_amount), 0) into v_prev_total, v_prev_vat
    from sales where credit_for = s.id and status = 'completed';
  select bool_and(returnable_qty = coalesce((select (l->>'qty')::numeric from jsonb_array_elements(v_lines) l where (l->>'item_id')::bigint = x.id), 0))
    into v_all_back from sale_item_returnable x where x.sale_id = s.id;
  select coalesce(sum(line_total), 0) into v_sale_lines from sale_items where sale_id = s.id;
  if v_all_back then
    v_total := s.total - v_prev_total;
    v_vat := s.vat_amount - v_prev_vat;
  else
    v_total := case when v_sale_lines > 0 then round(v_lines_total::numeric * s.total / v_sale_lines) else 0 end;
    v_vat := case when s.total > 0 then round(v_total::numeric * s.vat_amount / s.total) else 0 end;
  end if;

  insert into sales (business_id, branch_id, invoice_no, customer_id, payment_method, kind, credit_for, return_reason,
                     subtotal_excl, vat_amount, total, cost_total, channel, created_by, issued_by)
  values (s.business_id, s.branch_id, next_doc_no(s.business_id, 'CN'), s.customer_id, p_method, 'credit_note', s.id, trim(p_reason),
          -(v_total - v_vat), -v_vat, -v_total, -v_cost_total, 'dashboard', s.created_by, p_user)
  returning * into cn;

  for it in select * from jsonb_array_elements(v_lines) loop
    insert into sale_items (sale_id, product_id, description, qty, unit_price, unit_cost, line_total, returned_item, list_price)
    select cn.id, (it->>'product_id')::uuid, it->>'description', -(it->>'qty')::numeric, (it->>'unit_price')::bigint,
           round((it->>'cost')::numeric / (it->>'qty')::numeric), -(it->>'line')::bigint, (it->>'item_id')::bigint, o.list_price
    from sale_items o where o.id = (it->>'item_id')::bigint;
    if (it->>'restock')::boolean then
      insert into stock_movements (business_id, branch_id, product_id, qty, type, sale_id, reason, created_by)
      values (s.business_id, s.branch_id, (it->>'product_id')::uuid, (it->>'qty')::numeric, 'return', cn.id, 'Returned: ' || cn.invoice_no, p_user);
    end if;
  end loop;
  return cn;
end $$;

-- staff ring up trade customers, so they can see trade prices (cost prices stay hidden)
grant select (trade_price) on products to authenticated;
revoke execute on function normal_price, discounts_given from public, anon, authenticated;
