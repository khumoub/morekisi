import "server-only";
import { adminClient } from "@/lib/db/server";
import { CATEGORY_LABEL, isCategory } from "@/lib/expenses";
import { pula, toCsv } from "@/lib/csv/write";
import { methodName } from "@/lib/countries";

/**
 * Accounting export: the shop's books for a date range as CSV files an accountant (or Sage,
 * QuickBooks, Pastel, Excel) can import. Reads with the service role, so callers MUST check
 * that the user is an owner or manager of `businessId` first.
 */

export const EXPORTS = {
  sales: "Sales (one row per invoice; credit notes for returns are negative)",
  sale_lines: "Sales lines (one row per product sold)",
  payments: "Money received from customers (payments and lay-bye instalments)",
  expenses: "Expenses",
  supplier_bills: "Supplier bills (what you were billed, paid and still owe)",
  supplier_payments: "Payments to suppliers",
} as const;
export type ExportKind = keyof typeof EXPORTS;


/** [from, to) as local dates → timestamps in the shop's time zone. */
function bounds(fromDate: string, toDate: string, timeZone: string) {
  const at = (d: string) => {
    // midnight in the shop's zone: Gaborone has no DST, but compute the offset generally
    const guess = new Date(`${d}T00:00:00Z`);
    const local = new Date(guess.toLocaleString("en-US", { timeZone }));
    const utc = new Date(guess.toLocaleString("en-US", { timeZone: "UTC" }));
    return new Date(guess.getTime() - (local.getTime() - utc.getTime())).toISOString();
  };
  return { from: at(fromDate), to: at(toDate) };
}

const localDate = (iso: string, timeZone: string) => new Intl.DateTimeFormat("en-CA", { timeZone }).format(new Date(iso));
const localTime = (iso: string, timeZone: string) =>
  new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(iso));
const nameOf = (rel: unknown) => (rel as { name: string } | null)?.name ?? "";

/** toDate is exclusive. */
export async function exportCsv(kind: ExportKind, businessId: string, fromDate: string, toDate: string, timeZone: string): Promise<string> {
  const db = adminClient();
  const { from, to } = bounds(fromDate, toDate, timeZone);

  if (kind === "sales") {
    const { data, error } = await db
      .from("sales")
      .select("invoice_no, created_at, payment_method, status, subtotal_excl, vat_amount, total, cost_total, void_reason, kind, credit_for, return_reason, customers(name), business_users!sales_created_by_fkey(name)")
      .eq("business_id", businessId)
      .gte("created_at", from)
      .lt("created_at", to)
      .order("created_at")
      .limit(50000);
    if (error) throw new Error(error.message);
    // credit notes name the invoice they are for (which may be outside the range)
    const originals = [...new Set(data.map((s) => s.credit_for).filter(Boolean))] as string[];
    const { data: orig } = originals.length ? await db.from("sales").select("id, invoice_no").in("id", originals) : { data: [] };
    const invoiceNo = new Map((orig ?? []).map((o) => [o.id, o.invoice_no]));
    return toCsv(
      ["Invoice", "Date", "Time", "Customer", "Payment", "Status", "Excl. VAT", "VAT", "Total", "Cost of goods", "Gross profit", "Recorded by", "Void reason", "Type", "Credit note for", "Return reason"],
      data.map((s) => [
        s.invoice_no, localDate(s.created_at, timeZone), localTime(s.created_at, timeZone), nameOf(s.customers) || "Cash customer",
        s.kind === "credit_note" && s.payment_method === "credit" ? "Credited to account" : methodName(s.payment_method), s.status, pula(Number(s.subtotal_excl)), pula(Number(s.vat_amount)), pula(Number(s.total)),
        pula(Number(s.cost_total)), pula(Number(s.subtotal_excl) - Number(s.cost_total)), nameOf(s.business_users), s.void_reason,
        s.kind === "credit_note" ? "Credit note" : "Invoice", s.credit_for ? (invoiceNo.get(s.credit_for) ?? "") : "", s.return_reason,
      ]),
    );
  }

  if (kind === "sale_lines") {
    const { data, error } = await db
      .from("sale_items")
      .select("description, qty, unit_price, unit_cost, line_total, sales!inner(invoice_no, created_at, status, business_id)")
      .eq("sales.business_id", businessId)
      .gte("sales.created_at", from)
      .lt("sales.created_at", to)
      .limit(100000);
    if (error) throw new Error(error.message);
    const rows = data
      .map((i) => ({ ...i, sale: i.sales as unknown as { invoice_no: string; created_at: string; status: string } }))
      .sort((a, b) => a.sale.created_at.localeCompare(b.sale.created_at) || a.sale.invoice_no.localeCompare(b.sale.invoice_no));
    return toCsv(
      ["Invoice", "Date", "Status", "Product", "Qty", "Unit price", "Line total", "Unit cost"],
      rows.map((i) => [i.sale.invoice_no, localDate(i.sale.created_at, timeZone), i.sale.status, i.description, Number(i.qty), pula(Number(i.unit_price)), pula(Number(i.line_total)), pula(i.unit_cost === null ? null : Number(i.unit_cost))]),
    );
  }

  if (kind === "payments") {
    const [p, l] = await Promise.all([
      db.from("payments").select("receipt_no, created_at, amount, method, reference, customers(name)").eq("business_id", businessId).gte("created_at", from).lt("created_at", to).limit(50000),
      db.from("layby_payments").select("receipt_no, created_at, amount, method, laybys(layby_no, customers(name))").eq("business_id", businessId).gte("created_at", from).lt("created_at", to).limit(50000),
    ]);
    if (p.error) throw new Error(p.error.message);
    if (l.error) throw new Error(l.error.message);
    const rows = [
      ...p.data.map((x) => ({ at: x.created_at, row: [x.receipt_no, localDate(x.created_at, timeZone), nameOf(x.customers), "Account payment", methodName(x.method), pula(Number(x.amount)), x.reference] })),
      ...l.data.map((x) => {
        const lb = x.laybys as unknown as { layby_no: string; customers: { name: string } | null } | null;
        return { at: x.created_at, row: [x.receipt_no, localDate(x.created_at, timeZone), lb?.customers?.name ?? "", `Lay-bye ${lb?.layby_no ?? ""}`.trim(), methodName(x.method), pula(Number(x.amount)), null] };
      }),
    ].sort((a, b) => a.at.localeCompare(b.at));
    return toCsv(["Receipt", "Date", "Customer", "For", "Method", "Amount", "Reference"], rows.map((r) => r.row));
  }

  if (kind === "supplier_bills") {
    const { data, error } = await db
      .from("supplier_bill_balances")
      .select("bill_no, bill_date, due_date, supplier_name, amount, paid, outstanding, notes, po_id")
      .eq("business_id", businessId)
      .gte("bill_date", fromDate)
      .lt("bill_date", toDate)
      .order("bill_date")
      .limit(50000);
    if (error) throw new Error(error.message);
    const poIds = [...new Set(data.map((b) => b.po_id).filter(Boolean))] as string[];
    const { data: pos } = poIds.length ? await db.from("purchase_orders").select("id, po_no").in("id", poIds) : { data: [] };
    const poNo = new Map((pos ?? []).map((p) => [p.id, p.po_no]));
    return toCsv(
      ["Supplier", "Their invoice", "Bill date", "Due date", "Amount", "Paid", "Still owed", "Purchase order", "Note"],
      data.map((b) => [b.supplier_name, b.bill_no, b.bill_date, b.due_date, pula(Number(b.amount)), pula(Number(b.paid)), pula(Number(b.outstanding)), b.po_id ? (poNo.get(b.po_id) ?? "") : "", b.notes]),
    );
  }

  if (kind === "supplier_payments") {
    const { data, error } = await db
      .from("supplier_payments")
      .select("paid_on, amount, method, reference, voided_at, suppliers(name), supplier_bills(bill_no)")
      .eq("business_id", businessId)
      .gte("paid_on", fromDate)
      .lt("paid_on", toDate)
      .order("paid_on")
      .limit(50000);
    if (error) throw new Error(error.message);
    return toCsv(
      ["Date", "Supplier", "For bill", "Method", "Amount", "Reference", "Status"],
      data.map((p) => {
        const bill = p.supplier_bills as unknown as { bill_no: string | null } | null;
        return [p.paid_on, nameOf(p.suppliers), bill ? (bill.bill_no ?? "") : "credit with supplier", methodName(p.method), pula(Number(p.amount)), p.reference, p.voided_at ? "cancelled" : "ok"];
      }),
    );
  }

  const { data, error } = await db
    .from("expenses")
    .select("expense_no, spent_on, category, description, payee, method, amount, vat, voided_at, receipt_id, business_users!expenses_created_by_fkey(name)")
    .eq("business_id", businessId)
    .gte("spent_on", fromDate)
    .lt("spent_on", toDate)
    .order("spent_on")
    .limit(50000);
  if (error) throw new Error(error.message);
  return toCsv(
    ["Expense", "Date", "Category", "Description", "Paid to", "Method", "Excl. VAT", "VAT", "Total", "Status", "Receipt", "Recorded by"],
    data.map((e) => [
      e.expense_no, e.spent_on, isCategory(e.category) ? CATEGORY_LABEL[e.category] : e.category, e.description, e.payee, methodName(e.method),
      pula(Number(e.amount) - Number(e.vat)), pula(Number(e.vat)), pula(Number(e.amount)), e.voided_at ? "voided" : "ok", e.receipt_id ? "yes" : "no", nameOf(e.business_users),
    ]),
  );
}

/** VAT for a period: output VAT on sales, input VAT on expenses (as shown on their slips). */
export async function vatSummary(businessId: string, fromDate: string, toDate: string, timeZone: string) {
  const db = adminClient();
  const { from, to } = bounds(fromDate, toDate, timeZone);
  const [s, e] = await Promise.all([
    db.from("sales").select("subtotal_excl, vat_amount").eq("business_id", businessId).eq("status", "completed").gte("created_at", from).lt("created_at", to).limit(50000),
    db.from("expenses").select("amount, vat").eq("business_id", businessId).is("voided_at", null).gte("spent_on", fromDate).lt("spent_on", toDate).limit(50000),
  ]);
  if (s.error) throw new Error(s.error.message);
  if (e.error) throw new Error(e.error.message);
  const salesExcl = s.data.reduce((t, r) => t + Number(r.subtotal_excl), 0);
  const outputVat = s.data.reduce((t, r) => t + Number(r.vat_amount), 0);
  const expensesExcl = e.data.reduce((t, r) => t + Number(r.amount) - Number(r.vat), 0);
  const inputVat = e.data.reduce((t, r) => t + Number(r.vat), 0);
  return { salesExcl, outputVat, expensesExcl, inputVat, payable: outputVat - inputVat };
}
