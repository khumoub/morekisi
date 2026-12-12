"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireRole } from "@/lib/auth/session";
import { adminClient } from "@/lib/db/server";
import { formatMoney } from "@/lib/money";
import { refundMethods, returnLines } from "@/lib/returns";
import type { ActionResult } from "@/components/action-form";

/** Goods came back: issue a credit note (owners and managers). */
export async function issueCreditNote(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  const { current } = await requireRole("manager");
  const cur = current.currency;
  const db = adminClient();
  const saleId = String(form.get("sale_id") ?? "");
  const { data: sale } = await db.from("sales").select("id, invoice_no, customer_id, kind, status").eq("id", saleId).eq("business_id", current.businessId).maybeSingle();
  if (!sale || sale.kind !== "sale") return { error: "Sale not found." };
  if (sale.status !== "completed") return { error: `${sale.invoice_no} is void.` };

  const { data: items } = await db.from("sale_item_returnable").select("id, description, qty, returnable_qty").eq("sale_id", sale.id);
  const parsed = returnLines(
    (items ?? []).map((i) => ({ id: Number(i.id), description: i.description, qty: Number(i.qty), returnableQty: Number(i.returnable_qty) })),
    (k) => (form.get(k) as string | null) ?? null,
  );
  if ("error" in parsed) return { error: parsed.error };
  const method = String(form.get("method") ?? "");
  if (!refundMethods(current.country, !!sale.customer_id).includes(method)) return { error: "Choose how the money is given back." };
  const reason = String(form.get("reason") ?? "").trim().slice(0, 300);
  if (reason.length < 3) return { error: "Say why the goods came back (it's printed on the credit note)." };

  const { data, error } = await db.rpc("create_credit_note", { p_sale: sale.id, p_user: current.userId, p_items: parsed.lines, p_method: method, p_reason: reason });
  if (error) return { error: error.message.charAt(0).toUpperCase() + error.message.slice(1) + "." };
  const cn = data as { id: string; invoice_no: string; total: number };
  revalidatePath("/app/sales");
  redirect(
    `/app/sales?done=${encodeURIComponent(`${cn.invoice_no} issued for ${sale.invoice_no}: ${formatMoney(-Number(cn.total), cur)} ${method === "credit" ? "credited to the account" : "refunded"}.`)}&cn=${cn.id}`,
  );
}
