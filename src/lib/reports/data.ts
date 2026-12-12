import "server-only";
import { billsDueLines, toOpenBill } from "@/lib/payables";
import { adminClient } from "@/lib/db/server";
import { localDate } from "@/lib/office/flows";
import { BWP, formatMoney } from "@/lib/money";
import type { Currency } from "@/lib/countries";
import { periodRange } from "@/lib/periods";

/**
 * Report figures for one shop. Reads with the service role (profit needs cost data that signed-in
 * users can't read directly), so callers MUST check the user's role and shop first.
 */

export interface PeriodReport {
  /** Net of returns; count is invoices only. */
  sales: { count: number; revenue: number; vat: number; grossProfit: number; credit: number };
  /** Credit notes in the period: how many and how much was given back (positive). */
  returns: { count: number; total: number };
  /** Money taken off normal prices (trade prices count as normal), net of returns. */
  discounts: { lines: number; amount: number };
  paymentsReceived: number;
  byDay: { date: string; revenue: number; count: number }[];
  byMethod: { method: string; revenue: number; count: number }[];
  byStaff: { name: string; revenue: number; count: number }[];
  topProducts: { name: string; qty: number; revenue: number }[];
  cashUps: { date: string; declared: number; expected: number; difference: number; by: string | null }[];
  /** VAT-inclusive; vat = VAT shown on the slips. */
  expenses: { total: number; vat: number };
}

export async function periodReport(businessId: string, from: Date, to: Date, timeZone: string): Promise<PeriodReport> {
  const db = adminClient();
  const [sales, payments, top, cashUps, expenses, discounts] = await Promise.all([
    db
      .from("sales")
      .select("created_at, total, vat_amount, subtotal_excl, cost_total, payment_method, kind, business_users!sales_created_by_fkey(name)")
      .eq("business_id", businessId)
      .eq("status", "completed")
      .gte("created_at", from.toISOString())
      .lt("created_at", to.toISOString())
      .limit(10000),
    db.from("payments").select("amount").eq("business_id", businessId).gte("created_at", from.toISOString()).lt("created_at", to.toISOString()),
    db.rpc("top_products", { p_business: businessId, p_from: from.toISOString(), p_to: to.toISOString(), p_limit: 10 }),
    db
      .from("cash_ups")
      .select("trading_date, declared_cash, declared_card, declared_mobile, expected_cash, expected_card, expected_mobile, difference, business_users(name)")
      .eq("business_id", businessId)
      .gte("trading_date", localDate(from, timeZone))
      .lt("trading_date", localDate(to, timeZone))
      .order("trading_date", { ascending: false }),
    db
      .from("expenses")
      .select("amount, vat")
      .eq("business_id", businessId)
      .is("voided_at", null)
      .gte("spent_on", localDate(from, timeZone))
      .lt("spent_on", localDate(to, timeZone)),
    db.rpc("discounts_given", { p_business: businessId, p_from: from.toISOString(), p_to: to.toISOString() }).single(),
  ]);
  if (sales.error) throw new Error(sales.error.message);

  const rows = sales.data.map((s) => ({
    date: localDate(new Date(s.created_at), timeZone),
    total: Number(s.total),
    vat: Number(s.vat_amount),
    profit: Number(s.subtotal_excl) - Number(s.cost_total),
    method: s.payment_method as string,
    isSale: s.kind !== "credit_note",
    staff: (s.business_users as unknown as { name: string } | null)?.name ?? "—",
  }));

  const group = <K extends string>(key: (r: (typeof rows)[number]) => K) => {
    const m = new Map<K, { revenue: number; count: number }>();
    for (const r of rows) {
      const g = m.get(key(r)) ?? { revenue: 0, count: 0 };
      g.revenue += r.total;
      if (r.isSale) g.count += 1;
      m.set(key(r), g);
    }
    return m;
  };

  // Every day in the period, including days without sales (capped for long ranges)
  const days: string[] = [];
  for (let t = from.getTime(); t < to.getTime() && days.length < 62; t += 86_400_000) days.push(localDate(new Date(t + 3_600_000), timeZone));
  const byDayMap = group((r) => r.date);

  return {
    sales: {
      count: rows.filter((r) => r.isSale).length,
      revenue: rows.reduce((t, r) => t + r.total, 0),
      vat: rows.reduce((t, r) => t + r.vat, 0),
      grossProfit: rows.reduce((t, r) => t + r.profit, 0),
      credit: rows.filter((r) => r.method === "credit").reduce((t, r) => t + r.total, 0),
    },
    returns: { count: rows.filter((r) => !r.isSale).length, total: -rows.filter((r) => !r.isSale).reduce((t, r) => t + r.total, 0) },
    discounts: { lines: Number((discounts.data as { lines: number } | null)?.lines ?? 0), amount: Number((discounts.data as { amount: number } | null)?.amount ?? 0) },
    paymentsReceived: (payments.data ?? []).reduce((t, p) => t + Number(p.amount), 0),
    byDay: [...new Set(days)].map((date) => ({ date, revenue: byDayMap.get(date)?.revenue ?? 0, count: byDayMap.get(date)?.count ?? 0 })),
    byMethod: [...group((r) => r.method).entries()].map(([method, g]) => ({ method, ...g })).sort((a, b) => b.revenue - a.revenue),
    byStaff: [...group((r) => r.staff).entries()].map(([name, g]) => ({ name, ...g })).sort((a, b) => b.revenue - a.revenue),
    topProducts: ((top.data ?? []) as { name: string; qty: number; revenue: number }[]).map((t) => ({ name: t.name, qty: Number(t.qty), revenue: Number(t.revenue) })),
    cashUps: (cashUps.data ?? []).map((c) => ({
      date: c.trading_date,
      declared: Number(c.declared_cash) + Number(c.declared_card) + Number(c.declared_mobile),
      expected: Number(c.expected_cash) + Number(c.expected_card) + Number(c.expected_mobile),
      difference: Number(c.difference),
      by: (c.business_users as unknown as { name: string } | null)?.name ?? null,
    })),
    expenses: {
      total: (expenses.data ?? []).reduce((t, e) => t + Number(e.amount), 0),
      vat: (expenses.data ?? []).reduce((t, e) => t + Number(e.vat), 0),
    },
  };
}

export interface Ageing {
  buckets: { label: string; amount: number }[];
  total: number;
  customers: { id: string; name: string; owed: number; oldestDays: number }[];
}

/**
 * Who owes what, and for how long. Payments settle a customer's oldest credit invoices first;
 * whatever is left unpaid is aged by its invoice date.
 */
export async function debtorAgeing(businessId: string, now: Date): Promise<Ageing> {
  const db = adminClient();
  const [credit, payments, customers] = await Promise.all([
    db.from("sales").select("customer_id, created_at, total, kind").eq("business_id", businessId).eq("status", "completed").eq("payment_method", "credit").order("created_at"),
    db.from("payments").select("customer_id, amount").eq("business_id", businessId),
    db.from("customers").select("id, name").eq("business_id", businessId),
  ]);
  const paid = new Map<string, number>();
  for (const p of payments.data ?? []) paid.set(p.customer_id, (paid.get(p.customer_id) ?? 0) + Number(p.amount));
  // goods returned to the account settle it like a payment
  for (const s of credit.data ?? []) if (s.kind === "credit_note") paid.set(s.customer_id, (paid.get(s.customer_id) ?? 0) - Number(s.total));
  const names = new Map((customers.data ?? []).map((c) => [c.id, c.name]));

  const buckets = [
    { label: "0–30 days", max: 30, amount: 0 },
    { label: "31–60 days", max: 60, amount: 0 },
    { label: "61–90 days", max: 90, amount: 0 },
    { label: "Over 90 days", max: Infinity, amount: 0 },
  ];
  const perCustomer = new Map<string, { owed: number; oldestDays: number }>();
  const remainingPaid = new Map(paid);
  for (const s of credit.data ?? []) {
    if (s.kind === "credit_note") continue;
    let open = Number(s.total);
    const credit = remainingPaid.get(s.customer_id) ?? 0;
    const used = Math.min(credit, open);
    remainingPaid.set(s.customer_id, credit - used);
    open -= used;
    if (open <= 0) continue;
    const days = Math.floor((now.getTime() - new Date(s.created_at).getTime()) / 86_400_000);
    buckets.find((b) => days <= b.max)!.amount += open;
    const c = perCustomer.get(s.customer_id) ?? { owed: 0, oldestDays: 0 };
    c.owed += open;
    c.oldestDays = Math.max(c.oldestDays, days);
    perCustomer.set(s.customer_id, c);
  }
  return {
    buckets: buckets.map(({ label, amount }) => ({ label, amount })),
    total: buckets.reduce((t, b) => t + b.amount, 0),
    customers: [...perCustomer.entries()]
      .map(([id, c]) => ({ id, name: names.get(id) ?? "Customer", ...c }))
      .sort((a, b) => b.owed - a.owed)
      .slice(0, 15),
  };
}

/** The owner's evening WhatsApp summary. */
export async function dailySummaryText(businessId: string, shopName: string, now: Date, timeZone: string, cur: Currency = BWP): Promise<string> {
  const db = adminClient();
  const { from, to } = periodRange("today", now, timeZone);
  const today = localDate(now, timeZone);
  const [r, orders, low, bills] = await Promise.all([
    periodReport(businessId, from, to, timeZone),
    db.from("orders").select("id", { count: "exact", head: true }).eq("business_id", businessId).eq("status", "pending_approval"),
    db.from("product_stock").select("product_id", { count: "exact", head: true }).eq("business_id", businessId).eq("low_stock", true).eq("track_stock", true),
    db.from("supplier_bill_balances").select("id, supplier_id, supplier_name, bill_no, bill_date, due_date, amount, outstanding").eq("business_id", businessId).gt("outstanding", 0).limit(500),
  ]);
  const cash = r.cashUps.find((c) => c.date === today);
  const top = r.topProducts[0];
  return [
    `🌙 *Today at ${shopName}* (${today})`,
    "",
    `Sales: *${formatMoney(r.sales.revenue, cur)}* from ${r.sales.count} invoice${r.sales.count === 1 ? "" : "s"}`,
    `Gross profit: *${formatMoney(r.sales.grossProfit, cur)}*`,
    ...(r.expenses.total ? [`Expenses: ${formatMoney(r.expenses.total, cur)}`] : []),
    ...(r.returns.count ? [`Returns: ${formatMoney(r.returns.total, cur)} (${r.returns.count} credit note${r.returns.count === 1 ? "" : "s"})`] : []),
    ...(r.discounts.amount > 0 ? [`Discounts given: ${formatMoney(r.discounts.amount, cur)}`] : []),
    ...(r.sales.credit ? [`On credit: ${formatMoney(r.sales.credit, cur)}`] : []),
    ...(r.paymentsReceived ? [`Payments received: ${formatMoney(r.paymentsReceived, cur)}`] : []),
    `Cash-up: ${!cash ? "not done yet" : cash.difference === 0 ? "✅ balanced" : cash.difference < 0 ? `⚠️ ${formatMoney(-cash.difference, cur)} short` : `⬆️ ${formatMoney(cash.difference, cur)} over`}`,
    ...(top ? [`Best seller: ${top.name} (${top.qty})`] : []),
    `Orders waiting: ${orders.count ?? 0} · Low stock: ${low.count ?? 0} item${low.count === 1 ? "" : "s"}`,
    ...billsDueLines((bills.data ?? []).map(toOpenBill), today, cur),
  ].join("\n");
}
