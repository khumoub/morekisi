"use server";
import { stockAlertsAfterResponse } from "@/lib/crm/stock-alerts";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireRole } from "@/lib/auth/session";
import { adminClient } from "@/lib/db/server";
import { formatMoney, parseMoney } from "@/lib/money";
import { renderInvoicePdf, type InvoiceData } from "@/lib/pdf/invoice";
import { toE164, toWaId } from "@/lib/phone";
import { businessContacts } from "@/lib/whatsapp/business-messenger";
import type { ActionResult } from "@/components/action-form";

/** Purchasing carries cost prices: owners and managers only, written through the server. */

const str = (f: FormData, k: string) => String(f.get(k) ?? "").trim();
const back = (msg: string, path = "/app/purchases") => redirect(`${path}?done=${encodeURIComponent(msg)}`);

async function ownPO(id: string, businessId: string) {
  const { data } = await adminClient().from("purchase_orders").select("id, po_no, status, supplier_id, total").eq("id", id).eq("business_id", businessId).maybeSingle();
  return data;
}

export async function saveSupplier(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  const { current } = await requireRole("manager");
  const name = str(form, "name");
  if (name.length < 2) return { error: "Enter the supplier's name." };
  const raw = str(form, "phone");
  const phone = raw ? toE164(raw, current.country) : null;
  if (raw && !phone) return { error: "Enter a valid phone number." };
  const { error } = await adminClient()
    .from("suppliers")
    .insert({ business_id: current.businessId, name, phone, wa_id: phone ? toWaId(phone) : null, email: str(form, "email") || null, notes: str(form, "notes") || null });
  if (error) return { error: error.message.includes("suppliers_business_id_name_key") ? "You already have a supplier with that name." : error.message };
  revalidatePath("/app/purchases");
  return { success: `${name} added.` };
}

export async function createPO(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  const { current } = await requireRole("manager");
  const cur = current.currency;
  const supplier = str(form, "supplier_id");
  if (!supplier) return { error: "Choose a supplier (add one first if needed)." };
  const items: { product_id: string; qty: number; unit_cost: number }[] = [];
  for (const id of form.getAll("product_id").map(String)) {
    if (form.get(`use_${id}`) !== "on") continue;
    const qty = Number(str(form, `qty_${id}`));
    const cost = parseMoney(str(form, `cost_${id}`) || "0", cur);
    if (!Number.isFinite(qty) || qty <= 0) return { error: "Quantities must be more than 0." };
    if (cost === null) return { error: "Cost prices must be amounts." };
    items.push({ product_id: id, qty, unit_cost: cost });
  }
  if (items.length === 0) return { error: "Tick at least one product." };
  const { data, error } = await adminClient().rpc("create_purchase_order", {
    p_business: current.businessId,
    p_user: current.userId,
    p_supplier: supplier,
    p_items: items,
    p_notes: str(form, "notes") || null,
  });
  if (error) return { error: error.message };
  back(`${(data as { po_no: string }).po_no} created. Check it, then send it to the supplier.`, `/app/purchases/${(data as { id: string }).id}`);
  return {};
}

export async function sendPO(form: FormData): Promise<void> {
  const { current } = await requireRole("manager");
  const cur = current.currency;
  const po = await ownPO(str(form, "id"), current.businessId);
  if (!po || !["draft", "sent"].includes(po.status)) return back("That purchase order can't be sent.");
  const db = adminClient();
  const { data: supplier } = await db.from("suppliers").select("name, wa_id").eq("id", po.supplier_id).single();
  if (!supplier?.wa_id) return back(`Add a WhatsApp number for ${supplier?.name ?? "the supplier"} first, or download the PDF and send it yourself.`, `/app/purchases/${po.id}`);
  const { data: pdfData } = await db.rpc("purchase_order_data", { p_po: po.id });
  const pdf = await renderInvoicePdf(pdfData as InvoiceData);
  const contacts = await businessContacts(current.businessId);
  await contacts.sendTo(supplier.wa_id, {
    type: "text",
    text: `${current.country.greeting} ${supplier.name} 👋 Please find our purchase order *${po.po_no}* (${formatMoney(Number(po.total), cur)}) from *${current.businessName}*. Kindly confirm availability and delivery date. Thank you!`,
  });
  const ok = await contacts.sendFileTo(supplier.wa_id, { data: pdf, filename: `${po.po_no}.pdf`, mimeType: "application/pdf" }, po.po_no);
  if (ok) await db.from("purchase_orders").update({ status: "sent", sent_at: new Date().toISOString() }).eq("id", po.id);
  back(ok ? `${po.po_no} sent to ${supplier.name} on WhatsApp.` : `WhatsApp didn't accept the message. ${supplier.name} may need to message your shop first (24-hour rule), or download the PDF and send it yourself.`, `/app/purchases/${po.id}`);
}

export async function receivePO(form: FormData): Promise<void> {
  const { current } = await requireRole("manager");
  const po = await ownPO(str(form, "id"), current.businessId);
  if (!po) return back("Purchase order not found.");
  const received: Record<string, number> = {};
  for (const [k, v] of form.entries()) {
    if (!k.startsWith("recv_")) continue;
    const n = Number(String(v));
    if (Number.isFinite(n) && n >= 0) received[k.slice(5)] = n;
  }
  const { error } = await adminClient().rpc("receive_purchase_order", { p_po: po.id, p_user: current.userId, p_received: received });
  if (!error) stockAlertsAfterResponse(current.businessId);
  if (error) return back(error.message, `/app/purchases/${po.id}`);
  revalidatePath("/app/products");
  back(`${po.po_no} received. Stock and cost prices are updated.`, `/app/purchases/${po.id}`);
}

export async function cancelPO(form: FormData): Promise<void> {
  const { current } = await requireRole("manager");
  const po = await ownPO(str(form, "id"), current.businessId);
  if (!po || !["draft", "sent"].includes(po.status)) return back("That purchase order can't be cancelled.");
  await adminClient().from("purchase_orders").update({ status: "cancelled" }).eq("id", po.id);
  back(`${po.po_no} cancelled.`);
}
