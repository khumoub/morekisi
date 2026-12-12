import "server-only";
import { summarisePayables, toOpenBill } from "@/lib/payables";
import { randomBytes } from "node:crypto";
import { adminClient } from "@/lib/db/server";
import { localDate } from "@/lib/office/flows";
import { debtorAgeing } from "./data";
import { country, currencyOf, type Country } from "@/lib/countries";
import { summariseLender, verificationFigures, type LenderSummary, type MonthRow } from "./lender";

/**
 * Loads everything for the lender report. Uses the service role (profit needs cost data), so
 * callers MUST check that the user is an owner of the business first.
 */

export interface LenderBusiness {
  name: string;
  tradingName: string | null;
  address: string | null;
  phone: string | null;
  email: string | null;
  vatNumber: string | null;
  businessType: string;
  staff: number;
  usingMorekisiSince: string;
  country: Country;
}

export interface LenderReport {
  business: LenderBusiness;
  summary: LenderSummary;
  from: string; // YYYY-MM-DD, local, inclusive
  to: string; // YYYY-MM-DD, local, exclusive
  generatedAt: string;
}

function addMonths(month: string, n: number): string {
  const [y, m] = month.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 10);
}

export async function lenderReport(businessId: string, monthsBack: number, now = new Date()): Promise<LenderReport> {
  const db = adminClient();
  const { data: b, error } = await db
    .from("businesses")
    .select("name, trading_name, address, phone, email, vat_registered, vat_number, timezone, business_type, created_at, country")
    .eq("id", businessId)
    .single();
  if (error) throw new Error(error.message);
  const tz = b.timezone as string;
  const today = localDate(now, tz);
  const thisMonth = `${today.slice(0, 7)}-01`;
  const from = addMonths(thisMonth, -monthsBack);
  const to = new Date(Date.parse(`${today}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10); // the current month so far

  const [monthly, customers, stock, expenses, firstSale, staff, debtors, bills] = await Promise.all([
    db.rpc("lender_monthly", { p_business: businessId, p_from: from, p_to: to }),
    db.rpc("lender_customers", { p_business: businessId, p_from: from, p_to: to }).single(),
    db.rpc("stock_value", { p_business: businessId }),
    db.from("expenses").select("category, amount").eq("business_id", businessId).is("voided_at", null).gte("spent_on", from).lt("spent_on", to),
    db.from("sales").select("created_at").eq("business_id", businessId).eq("status", "completed").order("created_at").limit(1).maybeSingle(),
    db.from("business_users").select("id", { count: "exact", head: true }).eq("business_id", businessId).eq("active", true),
    debtorAgeing(businessId, now),
    db.from("supplier_bill_balances").select("id, supplier_id, supplier_name, bill_no, bill_date, due_date, amount, outstanding").eq("business_id", businessId).gt("outstanding", 0).limit(5000),
  ]);
  const payables = summarisePayables((bills.data ?? []).map(toOpenBill), today);
  if (monthly.error) throw new Error(monthly.error.message);
  if (customers.error) throw new Error(customers.error.message);

  const n = (v: unknown) => Number(v ?? 0);
  const months: MonthRow[] = (monthly.data as Record<string, unknown>[]).map((r) => ({
    month: String(r.month),
    invoices: n(r.invoices),
    revenue: n(r.revenue),
    vat: n(r.vat),
    netSales: n(r.net_sales),
    cost: n(r.cost),
    creditSales: n(r.credit_sales),
    traceableSales: n(r.traceable_sales),
    cashSales: n(r.cash_sales),
    paymentsReceived: n(r.payments_received),
    expenses: n(r.expenses),
    expensesVat: n(r.expenses_vat),
    stockBought: n(r.stock_bought),
    tradingDays: n(r.trading_days),
    customers: n(r.customers),
  }));
  const byCategory = new Map<string, number>();
  for (const e of expenses.data ?? []) byCategory.set(e.category, (byCategory.get(e.category) ?? 0) + Number(e.amount));
  const c = customers.data as Record<string, unknown>;

  const summary = summariseLender({
    businessName: b.name,
    currency: currencyOf(b.country),
    months,
    lastIsPartial: true,
    vatRegistered: b.vat_registered,
    firstSaleAt: firstSale.data ? localDate(new Date(firstSale.data.created_at), tz) : null,
    customers: {
      active: n(c.active),
      repeat: n(c.repeat),
      walkInRevenue: n(c.walk_in_revenue),
      top1Revenue: n(c.top1_revenue),
      top5Revenue: n(c.top5_revenue),
      totalRevenue: n(c.total_revenue),
    },
    debtors: { total: debtors.total, buckets: debtors.buckets },
    creditors: { total: payables.owed, overdue: payables.overdue },
    stockValue: n(stock.data),
    expensesByCategory: [...byCategory.entries()].map(([category, amount]) => ({ category, amount })),
  });

  return {
    business: {
      name: b.name,
      tradingName: b.trading_name,
      address: b.address,
      phone: b.phone,
      email: b.email,
      vatNumber: b.vat_registered ? b.vat_number : null,
      businessType: b.business_type,
      staff: staff.count ?? 0,
      usingMorekisiSince: localDate(new Date(b.created_at), tz),
      country: country(b.country),
    },
    summary,
    from,
    to,
    generatedAt: now.toISOString(),
  };
}

// No 0/O, 1/I/L: the code is read off paper and typed in
const ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
export function newReportCode(): string {
  const bytes = randomBytes(10);
  return `MK-${[...bytes].map((x) => ALPHABET[x % ALPHABET.length]).join("")}`;
}

/** Saves the headline figures under a new verification code (printed on the PDF). */
export async function recordLenderReport(businessId: string, userId: string, report: LenderReport): Promise<string> {
  const db = adminClient();
  for (let attempt = 0; attempt < 3; attempt++) {
    const code = newReportCode();
    const { error } = await db.from("business_reports").insert({
      business_id: businessId,
      code,
      kind: "lender",
      period_from: report.from,
      period_to: report.to,
      figures: { business: report.business.name, generatedAt: report.generatedAt, currency: report.business.country.currency.code, ...verificationFigures(report.summary) },
      created_by: userId,
    });
    if (!error) return code;
    if (!/duplicate key/.test(error.message)) throw new Error(error.message);
  }
  throw new Error("couldn't create a report code");
}

export function verifyUrl(code: string): string {
  return `${(process.env.APP_URL ?? "http://localhost:3000").replace(/\/$/, "")}/verify/${code}`;
}
