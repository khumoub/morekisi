"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireRole } from "@/lib/auth/session";
import { adminClient } from "@/lib/db/server";
import { formatMoney, parseMoney } from "@/lib/money";
import { moneyMethods } from "@/lib/countries";
import { localDate } from "@/lib/office/flows";
import type { ActionResult } from "@/components/action-form";

/** Supplier bills and payments carry cost information: owners and managers only, written through the server. */

const str = (f: FormData, k: string) => String(f.get(k) ?? "").trim();
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const back = (msg: string, path = "/app/payables") => redirect(`${path}?done=${encodeURIComponent(msg)}`);

function friendly(message: string, billNo?: string): string {
  if (message.includes("supplier_bills_no")) return `You've already entered bill ${billNo ?? ""} from this supplier.`.replace("  ", " ");
  if (message.includes("supplier_bills_po")) return "There is already a bill for this purchase order.";
  return message.charAt(0).toUpperCase() + message.slice(1) + (/[.!?]$/.test(message) ? "" : ".");
}

async function ownSupplier(id: string, businessId: string) {
  const { data } = await adminClient().from("suppliers").select("id, name").eq("id", id).eq("business_id", businessId).maybeSingle();
  return data;
}

export async function recordBill(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  const { current } = await requireRole("manager");
  const cur = current.currency;
  const db = adminClient();
  let supplierId = str(form, "supplier_id");
  const newName = str(form, "new_supplier");
  if (!supplierId && newName.length >= 2) {
    const { data: existing } = await db.from("suppliers").select("id").eq("business_id", current.businessId).ilike("name", newName).maybeSingle();
    if (existing) supplierId = existing.id;
    else {
      const { data, error } = await db
        .from("suppliers")
        .insert({
          business_id: current.businessId,
          name: newName.slice(0, 120),
        })
        .select("id")
        .single();
      if (error) return { error: error.message };
      supplierId = data.id;
    }
  }
  if (!supplierId) return { error: "Choose the supplier, or type a new supplier's name." };
  const supplier = await ownSupplier(supplierId, current.businessId);
  if (!supplier) return { error: "That supplier was not found." };
  const amount = parseMoney(str(form, "amount"), cur);
  if (!amount || amount <= 0) return { error: "Enter the amount on the bill." };
  const billDate = str(form, "bill_date");
  const dueDate = str(form, "due_date");
  if (!DATE.test(billDate)) return { error: "Enter the date on the bill." };
  if (dueDate && !DATE.test(dueDate)) return { error: "The due date is not a date." };
  const billNo = str(form, "bill_no").slice(0, 60);
  const { data, error } = await db.rpc("record_supplier_bill", {
    p_business: current.businessId,
    p_user: current.userId,
    p_supplier: supplierId,
    p_amount: amount,
    p_bill_date: billDate,
    p_due_date: dueDate || null,
    p_bill_no: billNo || null,
    p_notes: str(form, "notes").slice(0, 500) || null,
  });
  if (error) return { error: friendly(error.message, billNo) };
  const bill = data as { due_date: string };
  revalidatePath("/app/payables");
  return {
    success: `Bill from ${supplier.name} for ${formatMoney(amount, cur)} saved, due ${bill.due_date}.`,
  };
}

export async function paySupplier(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  const { current } = await requireRole("manager");
  const cur = current.currency;
  const supplier = await ownSupplier(str(form, "supplier_id"), current.businessId);
  if (!supplier) return { error: "That supplier was not found." };
  const amount = parseMoney(str(form, "amount"), cur);
  if (!amount || amount <= 0) return { error: "Enter the amount paid." };
  const method = str(form, "method");
  if (!(moneyMethods(current.country) as string[]).includes(method)) return { error: "Choose how the supplier was paid." };
  const paidOn = str(form, "paid_on");
  if (!DATE.test(paidOn)) return { error: "Enter the date paid." };
  const { error } = await adminClient().rpc("pay_supplier", {
    p_business: current.businessId,
    p_user: current.userId,
    p_supplier: supplier.id,
    p_amount: amount,
    p_method: method,
    p_paid_on: paidOn,
    p_reference: str(form, "reference").slice(0, 80) || null,
    p_bill: str(form, "bill_id") || null,
  });
  if (error) {
    const over = /more than the (\d+) still owed/.exec(error.message);
    return {
      error: over ? `That's more than the ${formatMoney(Number(over[1]), cur)} still owed on this bill.` : friendly(error.message),
    };
  }
  revalidatePath("/app/payables");
  return { success: `Paid ${supplier.name} ${formatMoney(amount, cur)}.` };
}

export async function setPaymentTerms(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  const { current } = await requireRole("manager");
  const days = Number(str(form, "days"));
  if (!Number.isInteger(days) || days < 0 || days > 365) return { error: "Payment terms are a number of days, 0 to 365." };
  const { error, count } = await adminClient()
    .from("suppliers")
    .update({ payment_terms_days: days }, { count: "exact" })
    .eq("id", str(form, "supplier_id"))
    .eq("business_id", current.businessId);
  if (error || !count) return { error: error?.message ?? "That supplier was not found." };
  revalidatePath("/app/payables");
  return { success: days === 0 ? "Pay on delivery." : `${days} days to pay.` };
}

export async function voidBill(form: FormData): Promise<void> {
  const { current } = await requireRole("manager");
  const { error } = await adminClient().rpc("void_supplier_bill", {
    p_business: current.businessId,
    p_user: current.userId,
    p_bill: str(form, "id"),
  });
  back(error ? friendly(error.message) : "Bill cancelled.");
}

export async function voidPayment(form: FormData): Promise<void> {
  const { current } = await requireRole("manager");
  const { error } = await adminClient().rpc("void_supplier_payment", {
    p_business: current.businessId,
    p_user: current.userId,
    p_batch: str(form, "batch"),
  });
  back(error ? friendly(error.message) : "Payment cancelled.");
}

/** From a purchase order's page: the supplier's bill for what was received, due by their terms. */
export async function billFromPO(form: FormData): Promise<void> {
  const { current } = await requireRole("manager");
  const db = adminClient();
  const { data: po } = await db.from("purchase_orders").select("id, po_no, supplier_id").eq("id", str(form, "id")).eq("business_id", current.businessId).maybeSingle();
  if (!po) return back("That purchase order was not found.");
  const billDate = DATE.test(str(form, "bill_date")) ? str(form, "bill_date") : null;
  const { error } = await db.rpc("record_supplier_bill", {
    p_business: current.businessId,
    p_user: current.userId,
    p_supplier: po.supplier_id,
    p_amount: null,
    p_bill_date: billDate ?? localDate(new Date(), current.timezone),
    p_bill_no: str(form, "bill_no").slice(0, 60) || null,
    p_po: po.id,
  });
  if (error) return back(friendly(error.message), `/app/purchases/${po.id}`);
  back(`Bill for ${po.po_no} saved.`);
}
