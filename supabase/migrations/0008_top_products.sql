-- Best sellers should list goods, not the internal "Delivery" fee line.
create or replace function top_products(p_business uuid, p_from timestamptz, p_to timestamptz, p_limit int default 10)
returns table (product_id uuid, name text, qty numeric, revenue bigint)
language sql stable as $$
  select i.product_id, i.description, sum(i.qty), sum(i.line_total)::bigint
  from sale_items i
  join sales s on s.id = i.sale_id
  join products p on p.id = i.product_id
  where s.business_id = p_business and s.status = 'completed'
    and s.created_at >= p_from and s.created_at < p_to
    and p.sku is distinct from 'DELIVERY'
  group by i.product_id, i.description
  order by sum(i.line_total) desc
  limit p_limit;
$$;
