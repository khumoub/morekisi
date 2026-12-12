/**
 * Supplier accounts (payables): when bills are due, how overdue they are, and the owner's reminder.
 * Pure, so it can be unit-tested; the data comes from the supplier_bill_balances view.
 */
import { formatMoney } from "@/lib/money";
import type { Currency } from "@/lib/countries";

export interface OpenBill {
  id: string;
  supplierId: string;
  supplierName: string;
  billNo: string | null;
  billDate: string; // YYYY-MM-DD
  dueDate: string; // YYYY-MM-DD
  amount: number;
  outstanding: number;
}

export type BillState = "paid" | "overdue" | "due_today" | "due_soon" | "open";

/** Whole days from a to b (dates as YYYY-MM-DD). */
export function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
}

export const DUE_SOON_DAYS = 7;

export function billState(bill: Pick<OpenBill, "dueDate" | "outstanding">, today: string): BillState {
  if (bill.outstanding <= 0) return "paid";
  const d = daysBetween(today, bill.dueDate);
  if (d < 0) return "overdue";
  if (d === 0) return "due_today";
  if (d <= DUE_SOON_DAYS) return "due_soon";
  return "open";
}

/** "Due today", "Due in 3 days", "5 days overdue". */
export function dueLabel(dueDate: string, today: string): string {
  const d = daysBetween(today, dueDate);
  if (d === 0) return "Due today";
  if (d === 1) return "Due tomorrow";
  if (d > 1) return `Due in ${d} days`;
  return `${-d} day${d === -1 ? "" : "s"} overdue`;
}

export const AGE_BUCKETS = [
  { label: "Not yet due", min: -Infinity, max: 0 },
  { label: "1–30 days overdue", min: 1, max: 30 },
  { label: "31–60 days overdue", min: 31, max: 60 },
  { label: "61–90 days overdue", min: 61, max: 90 },
  { label: "Over 90 days overdue", min: 91, max: Infinity },
] as const;

export interface PayablesSummary {
  owed: number;
  overdue: number;
  dueSoon: number; // today to 7 days ahead
  dueToday: OpenBill[];
  buckets: { label: string; amount: number }[];
  bills: number;
}

export function summarisePayables(bills: OpenBill[], today: string): PayablesSummary {
  const open = bills.filter((b) => b.outstanding > 0);
  const buckets = AGE_BUCKETS.map((b) => ({ label: b.label, amount: 0 }));
  let overdue = 0;
  let dueSoon = 0;
  for (const b of open) {
    const late = daysBetween(b.dueDate, today);
    buckets[AGE_BUCKETS.findIndex((x) => late >= x.min && late <= x.max)].amount += b.outstanding;
    const s = billState(b, today);
    if (s === "overdue") overdue += b.outstanding;
    if (s === "due_today" || s === "due_soon") dueSoon += b.outstanding;
  }
  return {
    owed: open.reduce((t, b) => t + b.outstanding, 0),
    overdue,
    dueSoon,
    dueToday: open.filter((b) => b.dueDate === today),
    buckets,
    bills: open.length,
  };
}

/** Lines for the owner's evening summary; empty when nothing is due within a week. */
export function billsDueLines(bills: OpenBill[], today: string, cur: Currency): string[] {
  const s = summarisePayables(bills, today);
  if (!s.overdue && !s.dueSoon) return [];
  const tomorrow = bills.filter((b) => b.outstanding > 0 && daysBetween(today, b.dueDate) === 1);
  const name = (b: OpenBill) => `${b.supplierName} ${formatMoney(b.outstanding, cur)}${b.billNo ? ` (${b.billNo})` : ""}`;
  return [
    `Bills to pay: ${[s.overdue ? `⚠️ ${formatMoney(s.overdue, cur)} overdue` : "", s.dueSoon ? `${formatMoney(s.dueSoon, cur)} due this week` : ""].filter(Boolean).join(" · ")}`,
    ...(tomorrow.length ? [`Due tomorrow: ${tomorrow.slice(0, 3).map(name).join(", ")}${tomorrow.length > 3 ? ` and ${tomorrow.length - 3} more` : ""}`] : []),
  ];
}

/** A row of supplier_bill_balances as an OpenBill. */
export function toOpenBill(r: {
  id: string;
  supplier_id: string;
  supplier_name: string;
  bill_no: string | null;
  bill_date: string;
  due_date: string;
  amount: number | string;
  outstanding: number | string;
}): OpenBill {
  return {
    id: r.id,
    supplierId: r.supplier_id,
    supplierName: r.supplier_name,
    billNo: r.bill_no,
    billDate: r.bill_date,
    dueDate: r.due_date,
    amount: Number(r.amount),
    outstanding: Number(r.outstanding),
  };
}
