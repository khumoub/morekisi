/**
 * The business health pack for banks and microlenders: month-by-month figures plus the things a
 * lender looks at (average sales and growth, steady trading, money in vs out, how much is paid in
 * traceable ways, reliance on a few customers, old debts). Pure, so it can be unit-tested; the data
 * comes from lender-data.ts.
 *
 * Months before the business started recording sales in Morekisi are shown as "no records" and
 * left out of averages, so a new user isn't made to look like a failing business.
 */
import { BWP, formatMoney } from "@/lib/money";
import type { Currency } from "@/lib/countries";
import { netProfit } from "@/lib/expenses";

export interface MonthRow {
  month: string; // YYYY-MM-01
  invoices: number;
  revenue: number;
  vat: number;
  netSales: number;
  cost: number;
  creditSales: number;
  traceableSales: number;
  cashSales: number;
  paymentsReceived: number;
  expenses: number;
  expensesVat: number;
  stockBought: number;
  tradingDays: number;
  customers: number;
}

export interface LenderInput {
  businessName: string;
  /** Pula when not given. */
  currency?: Currency;
  months: MonthRow[];
  /** The last month is the current one, still running. */
  lastIsPartial: boolean;
  vatRegistered: boolean;
  firstSaleAt: string | null; // YYYY-MM-DD, local
  customers: { active: number; repeat: number; walkInRevenue: number; top1Revenue: number; top5Revenue: number; totalRevenue: number };
  debtors: { total: number; buckets: { label: string; amount: number }[] };
  /** Owed to suppliers today (unpaid supplier bills). */
  creditors?: { total: number; overdue: number };
  stockValue: number;
  expensesByCategory: { category: string; amount: number }[];
}

export interface LenderMonth extends MonthRow {
  grossProfit: number;
  netProfit: number;
  /** Cash actually received: sales not on credit + payments on account. */
  moneyIn: number;
  /** Expenses + stock bought. */
  moneyOut: number;
  recorded: boolean;
  partial: boolean;
}

export interface LenderSummary {
  months: LenderMonth[];
  /** Over the months with records. */
  totals: { revenue: number; grossProfit: number; expenses: number; netProfit: number; moneyIn: number; moneyOut: number; stockBought: number };
  grossMarginPct: number | null;
  netMarginPct: number | null;
  avgMonthlyRevenue: number | null;
  avgMonthlyNetProfit: number | null;
  /** Last 3 complete months vs the 3 before (needs 6 complete months of records). */
  growthPct: number | null;
  avgTradingDays: number | null;
  lossMonths: number;
  best: LenderMonth | null;
  worst: LenderMonth | null;
  traceablePct: number | null;
  creditPct: number | null;
  customers: { active: number; repeatPct: number | null; top1Pct: number | null; top5Pct: number | null; walkInPct: number | null };
  debtors: { total: number; over90: number; buckets: { label: string; amount: number }[] };
  creditors: { total: number; overdue: number };
  stockValue: number;
  expensesByCategory: { category: string; amount: number }[];
  monthsRecorded: number;
  /** Plain statements for the lender: what the figures are and what stands out. */
  notes: string[];
}

const pct = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 1000) / 10 : null);
const avg = (xs: number[]) => (xs.length ? Math.round(xs.reduce((t, x) => t + x, 0) / xs.length) : null);
const sum = <T,>(xs: T[], f: (x: T) => number) => xs.reduce((t, x) => t + f(x), 0);

const longDate = (iso: string) => new Date(`${iso.slice(0, 10)}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });

export function monthLabel(month: string, long = false): string {
  return new Date(`${month.slice(0, 7)}-15T12:00:00Z`).toLocaleDateString("en-GB", { month: long ? "long" : "short", year: "numeric" });
}

export function summariseLender(input: LenderInput): LenderSummary {
  const startMonth = input.firstSaleAt ? `${input.firstSaleAt.slice(0, 7)}-01` : null;
  const months: LenderMonth[] = input.months.map((m, i) => {
    const grossProfit = m.netSales - m.cost;
    return {
      ...m,
      grossProfit,
      netProfit: netProfit(grossProfit, { total: m.expenses, vat: m.expensesVat }, input.vatRegistered),
      moneyIn: m.revenue - m.creditSales + m.paymentsReceived,
      moneyOut: m.expenses + m.stockBought,
      recorded: startMonth !== null && m.month >= startMonth,
      partial: input.lastIsPartial && i === input.months.length - 1,
    };
  });
  const recorded = months.filter((m) => m.recorded);
  const complete = recorded.filter((m) => !m.partial);
  const basis = complete.length ? complete : recorded; // a brand-new business: use what there is

  const totals = {
    revenue: sum(recorded, (m) => m.revenue),
    grossProfit: sum(recorded, (m) => m.grossProfit),
    expenses: sum(recorded, (m) => m.expenses),
    netProfit: sum(recorded, (m) => m.netProfit),
    moneyIn: sum(recorded, (m) => m.moneyIn),
    moneyOut: sum(recorded, (m) => m.moneyOut),
    stockBought: sum(recorded, (m) => m.stockBought),
  };
  const netSales = sum(recorded, (m) => m.netSales);
  const last6 = complete.slice(-6);
  const growthPct =
    last6.length === 6 && sum(last6.slice(0, 3), (m) => m.revenue) > 0
      ? Math.round((sum(last6.slice(3), (m) => m.revenue) / sum(last6.slice(0, 3), (m) => m.revenue) - 1) * 1000) / 10
      : null;
  const byRevenue = [...basis].sort((a, b) => b.revenue - a.revenue);
  const c = input.customers;
  const over90 = input.debtors.buckets.filter((b) => /over 90/i.test(b.label)).reduce((t, b) => t + b.amount, 0);

  const s: LenderSummary = {
    months,
    totals,
    grossMarginPct: pct(totals.grossProfit, netSales),
    netMarginPct: pct(totals.netProfit, netSales),
    avgMonthlyRevenue: avg(basis.map((m) => m.revenue)),
    avgMonthlyNetProfit: avg(basis.map((m) => m.netProfit)),
    growthPct,
    avgTradingDays: avg(basis.map((m) => m.tradingDays)),
    lossMonths: complete.filter((m) => m.netProfit < 0).length,
    best: byRevenue[0] ?? null,
    worst: byRevenue.length > 1 ? byRevenue[byRevenue.length - 1] : null,
    traceablePct: pct(sum(recorded, (m) => m.traceableSales), totals.revenue),
    creditPct: pct(sum(recorded, (m) => m.creditSales), totals.revenue),
    customers: {
      active: c.active,
      repeatPct: pct(c.repeat, c.active),
      top1Pct: pct(c.top1Revenue, c.totalRevenue),
      top5Pct: pct(c.top5Revenue, c.totalRevenue),
      walkInPct: pct(c.walkInRevenue, c.totalRevenue),
    },
    debtors: { total: input.debtors.total, over90, buckets: input.debtors.buckets },
    creditors: input.creditors ?? { total: 0, overdue: 0 },
    stockValue: input.stockValue,
    expensesByCategory: [...input.expensesByCategory].filter((e) => e.amount > 0).sort((a, b) => b.amount - a.amount),
    monthsRecorded: complete.length,
    notes: [],
  };
  s.notes = lenderNotes(s, input);
  return s;
}

function lenderNotes(s: LenderSummary, input: LenderInput): string[] {
  const cur = input.currency ?? BWP;
  const notes: string[] = [];
  if (!input.firstSaleAt) notes.push("No sales have been recorded yet.");
  else if (s.monthsRecorded < input.months.length - (input.lastIsPartial ? 1 : 0)) {
    notes.push(`Records in Morekisi start on ${longDate(input.firstSaleAt)}, so this report covers ${s.monthsRecorded} complete month${s.monthsRecorded === 1 ? "" : "s"}${input.lastIsPartial ? " plus the current month so far" : ""}.`);
  }
  if (s.growthPct !== null) notes.push(`Sales in the last 3 months were ${Math.abs(s.growthPct)}% ${s.growthPct >= 0 ? "higher" : "lower"} than in the 3 months before.`);
  if (s.lossMonths > 0) notes.push(`${s.lossMonths} month${s.lossMonths === 1 ? "" : "s"} ended with a loss after expenses.`);
  if (s.traceablePct !== null) notes.push(`${s.traceablePct}% of sales were paid by card, mobile money or bank transfer, which can be checked against bank and mobile money statements.`);
  if (s.customers.top1Pct !== null && s.customers.top1Pct >= 30) notes.push(`One customer accounts for ${s.customers.top1Pct}% of sales.`);
  if (s.debtors.over90 > 0) notes.push(`${formatMoney(s.debtors.over90, cur)} owed by customers is more than 90 days old.`);
  if (s.creditors.total > 0) {
    notes.push(`${formatMoney(s.creditors.total, cur)} is owed to suppliers${s.creditors.overdue > 0 ? `, of which ${formatMoney(s.creditors.overdue, cur)} is past its due date` : ", none of it overdue"}.`);
  }
  if (s.totals.stockBought === 0 && s.totals.revenue > 0) notes.push("No stock purchases were recorded, so money out may be understated.");
  notes.push("These are the business's own records kept in Morekisi (sales, expenses, stock and payments as entered). They are not audited.");
  return notes;
}

/** The figures stored with the verification code, shown on /verify/<code>. */
export function verificationFigures(s: LenderSummary) {
  return {
    revenue: s.totals.revenue,
    grossProfit: s.totals.grossProfit,
    expenses: s.totals.expenses,
    netProfit: s.totals.netProfit,
    avgMonthlyRevenue: s.avgMonthlyRevenue,
    monthsRecorded: s.monthsRecorded,
    debtors: s.debtors.total,
    creditors: s.creditors.total,
    stockValue: s.stockValue,
    months: s.months.filter((m) => m.recorded).map((m) => ({ month: m.month, revenue: m.revenue, netProfit: m.netProfit, partial: m.partial })),
  };
}
export type VerificationFigures = ReturnType<typeof verificationFigures>;
