import { describe, expect, it } from "vitest";
import { summariseLender, verificationFigures, type LenderInput, type MonthRow } from "@/lib/reports/lender";

const month = (m: string, revenue: number, extra: Partial<MonthRow> = {}): MonthRow => ({
  month: m, invoices: 10, revenue, vat: 0, netSales: revenue, cost: Math.round(revenue * 0.7), creditSales: 0, traceableSales: Math.round(revenue / 2),
  cashSales: Math.round(revenue / 2), paymentsReceived: 0, expenses: 10000, expensesVat: 0, stockBought: 50000, tradingDays: 24, customers: 5, ...extra,
});

const input = (months: MonthRow[], over: Partial<LenderInput> = {}): LenderInput => ({
  businessName: "Demo Hardware",
  months,
  lastIsPartial: false,
  vatRegistered: false,
  firstSaleAt: months[0]?.month ?? null,
  customers: { active: 40, repeat: 10, walkInRevenue: 100000, top1Revenue: 50000, top5Revenue: 150000, totalRevenue: 1000000 },
  debtors: { total: 30000, buckets: [{ label: "0–30 days", amount: 20000 }, { label: "Over 90 days", amount: 10000 }] },
  stockValue: 500000,
  expensesByCategory: [{ category: "rent", amount: 40000 }, { category: "fuel", amount: 0 }, { category: "airtime", amount: 20000 }],
  ...over,
});

const SIX = ["2026-06-01", "2026-07-01", "2026-08-01", "2026-09-01", "2026-10-01", "2026-11-01"];

describe("lender report figures", () => {
  it("profit, cash in and out, margins and averages per month", () => {
    const s = summariseLender(input(SIX.map((m) => month(m, 100000, { creditSales: 20000, paymentsReceived: 5000 }))));
    expect(s.months[0]).toMatchObject({ grossProfit: 30000, netProfit: 20000, moneyIn: 85000, moneyOut: 60000, recorded: true });
    expect(s.totals).toMatchObject({ revenue: 600000, grossProfit: 180000, netProfit: 120000 });
    expect(s.grossMarginPct).toBe(30);
    expect(s.netMarginPct).toBe(20);
    expect(s.avgMonthlyRevenue).toBe(100000);
    expect(s.avgTradingDays).toBe(24);
    expect(s.traceablePct).toBe(50);
    expect(s.creditPct).toBe(20);
    expect(s.customers).toEqual({ active: 40, repeatPct: 25, top1Pct: 5, top5Pct: 15, walkInPct: 10 });
    expect(s.debtors.over90).toBe(10000);
    expect(s.expensesByCategory.map((e) => e.category)).toEqual(["rent", "airtime"]);
  });

  it("growth compares the last 3 complete months with the 3 before; the running month isn't counted", () => {
    const rows = [...SIX.map((m, i) => month(m, i < 3 ? 100000 : 120000)), month("2026-12-01", 5000)];
    const s = summariseLender(input(rows, { lastIsPartial: true }));
    expect(s.growthPct).toBe(20);
    expect(s.monthsRecorded).toBe(6);
    expect(s.avgMonthlyRevenue).toBe(110000);
    expect(s.worst).toMatchObject({ revenue: 100000, partial: false }); // not the half-finished December
    expect(s.notes[0]).toBe("Sales in the last 3 months were 20% higher than in the 3 months before.");
  });

  it("months before the business started using Morekisi aren't held against it", () => {
    const rows = [month("2026-09-01", 0), month("2026-10-01", 0), month("2026-11-01", 90000), month("2026-12-01", 30000)];
    const s = summariseLender(input(rows, { firstSaleAt: "2026-11-04", lastIsPartial: true }));
    expect(s.months.map((m) => m.recorded)).toEqual([false, false, true, true]);
    expect(s.avgMonthlyRevenue).toBe(90000);
    expect(s.lossMonths).toBe(0);
    expect(s.growthPct).toBeNull();
    expect(s.notes[0]).toBe("Records in Morekisi start on 4 Nov 2026, so this report covers 1 complete month plus the current month so far.");
    expect(verificationFigures(s).months.map((m) => m.month)).toEqual(["2026-11-01", "2026-12-01"]);
  });

  it("notes losses, reliance on one customer, old debts and missing stock purchases; always says it's not audited", () => {
    const rows = SIX.map((m, i) => month(m, 100000, { expenses: i === 2 ? 50000 : 10000, stockBought: 0 }));
    const s = summariseLender(input(rows, { customers: { active: 3, repeat: 3, walkInRevenue: 0, top1Revenue: 400000, top5Revenue: 600000, totalRevenue: 600000 } }));
    expect(s.lossMonths).toBe(1);
    expect(s.notes).toContain("1 month ended with a loss after expenses.");
    expect(s.notes).toContain("One customer accounts for 66.7% of sales.");
    expect(s.notes).toContain("P100.00 owed by customers is more than 90 days old.");
    expect(s.notes).toContain("No stock purchases were recorded, so money out may be understated.");
    expect(s.notes.at(-1)).toMatch(/not audited/);
  });

  it("a VAT-registered business only counts expenses without VAT", () => {
    const s = summariseLender(input([month("2026-11-01", 114000, { vat: 14000, netSales: 100000, cost: 70000, expenses: 11400, expensesVat: 1400 })], { vatRegistered: true }));
    expect(s.months[0].netProfit).toBe(20000);
    expect(s.grossMarginPct).toBe(30);
  });

  it("says what is owed to suppliers and how much is overdue", () => {
    const none = summariseLender(input(SIX.map((m) => month(m, 100000))));
    expect(none.creditors).toEqual({ total: 0, overdue: 0 });
    expect(none.notes.join(" ")).not.toMatch(/suppliers/);
    const s = summariseLender(input(SIX.map((m) => month(m, 100000)), { creditors: { total: 250000, overdue: 40000 } }));
    expect(s.notes).toContain("P2,500.00 is owed to suppliers, of which P400.00 is past its due date.");
    expect(verificationFigures(s).creditors).toBe(250000);
    const onTime = summariseLender(input(SIX.map((m) => month(m, 100000)), { creditors: { total: 250000, overdue: 0 } }));
    expect(onTime.notes).toContain("P2,500.00 is owed to suppliers, none of it overdue.");
  });

  it("with no sales yet, says so", () => {
    const s = summariseLender(input([month("2026-12-01", 0)], { firstSaleAt: null }));
    expect(s.avgMonthlyRevenue).toBeNull();
    expect(s.notes[0]).toBe("No sales have been recorded yet.");
  });
});
