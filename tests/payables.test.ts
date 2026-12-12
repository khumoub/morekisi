import { describe, expect, it } from "vitest";
import { billState, billsDueLines, daysBetween, dueLabel, summarisePayables, type OpenBill } from "@/lib/payables";
import { BWP } from "@/lib/money";
import { currencyByCode } from "@/lib/countries";

const TODAY = "2026-12-12";
const bill = (id: string, dueDate: string, outstanding: number, extra: Partial<OpenBill> = {}): OpenBill => ({
  id,
  supplierId: "s1",
  supplierName: "Cement Co",
  billNo: null,
  billDate: "2026-11-01",
  dueDate,
  amount: outstanding,
  outstanding,
  ...extra,
});

describe("supplier bills", () => {
  it("counts days across months and years", () => {
    expect(daysBetween("2026-12-30", "2027-01-02")).toBe(3);
    expect(daysBetween("2026-03-01", "2026-02-27")).toBe(-2);
  });

  it("knows when a bill is due", () => {
    expect(billState(bill("a", "2026-12-11", 100), TODAY)).toBe("overdue");
    expect(billState(bill("a", TODAY, 100), TODAY)).toBe("due_today");
    expect(billState(bill("a", "2026-12-19", 100), TODAY)).toBe("due_soon");
    expect(billState(bill("a", "2026-12-20", 100), TODAY)).toBe("open");
    expect(billState(bill("a", "2026-12-01", 0), TODAY)).toBe("paid");
  });

  it("says it plainly", () => {
    expect(dueLabel(TODAY, TODAY)).toBe("Due today");
    expect(dueLabel("2026-12-13", TODAY)).toBe("Due tomorrow");
    expect(dueLabel("2026-12-15", TODAY)).toBe("Due in 3 days");
    expect(dueLabel("2026-12-11", TODAY)).toBe("1 day overdue");
    expect(dueLabel("2026-11-12", TODAY)).toBe("30 days overdue");
  });

  it("adds up what is owed, overdue and due this week, by age", () => {
    const s = summarisePayables(
      [bill("a", "2026-12-20", 1000), bill("b", TODAY, 2000), bill("c", "2026-12-01", 3000), bill("d", "2026-08-01", 4000), bill("e", "2026-12-01", 0)],
      TODAY,
    );
    expect(s.owed).toBe(10000);
    expect(s.overdue).toBe(7000);
    expect(s.dueSoon).toBe(2000);
    expect(s.bills).toBe(4);
    expect(s.dueToday.map((b) => b.id)).toEqual(["b"]);
    expect(s.buckets.map((b) => b.amount)).toEqual([3000, 3000, 0, 0, 4000]);
  });

  it("reminds the owner only when something is due within a week", () => {
    expect(billsDueLines([bill("a", "2026-12-25", 1000)], TODAY, BWP)).toEqual([]);
    const lines = billsDueLines([bill("a", "2026-12-13", 150000, { billNo: "CC-881" }), bill("b", "2026-12-01", 5000, { supplierName: "Paint Ltd" })], TODAY, BWP);
    expect(lines[0]).toBe("Bills to pay: ⚠️ P50.00 overdue · P1,500.00 due this week");
    expect(lines[1]).toBe("Due tomorrow: Cement Co P1,500.00 (CC-881)");
  });

  it("uses the shop's currency", () => {
    expect(billsDueLines([bill("a", TODAY, 250000)], TODAY, currencyByCode("KES"))[0]).toMatch(/KSh/);
  });
});
