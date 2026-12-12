"use server";
import { after } from "next/server";
import { revalidatePath } from "next/cache";
import { getSession, hasRole, requireRole } from "@/lib/auth/session";
import { adminClient } from "@/lib/db/server";
import { userClient } from "@/lib/db/user";
import { counterSaleProblem, discountLimitProblem, normalPrice, type CounterSaleInput } from "@/lib/counter";
import { inServiceWindow } from "@/lib/engine/alerts";
import { formatMoney } from "@/lib/money";
import { renderInvoicePdf, type InvoiceData } from "@/lib/pdf/invoice";
import { toE164, toWaId } from "@/lib/phone";
import { businessContacts } from "@/lib/whatsapp/business-messenger";
import { dispatchWebhooks } from "@/lib/webhooks/dispatch";

export interface CounterSaleResult {
  error?: string;
  sale?: { id: string; invoiceNo: string; total: number };
  customer?: { id: string; name: string } | null;
  /** What happened to the WhatsApp invoice, when one was asked for. */
  invoice?: "sending" | "outside_window" | "no_whatsapp" | null;
  warning?: string;
  /** The sale had already been recorded (sent twice). */
  already?: boolean;
  /** The queued sale belongs to another business than the one open now: keep it for later. */
  otherBusiness?: boolean;
}

/** A walk-in sale from the counter screen: stock, cash-up and reports treat it like any other sale. */
export async function counterSale(input: CounterSaleInput): Promise<CounterSaleResult> {
  const { current } = await getSession();
  const cur = current.currency;
  const problem = counterSaleProblem(input);
  if (problem) return { error: problem };
  if (input.businessId && input.businessId !== current.businessId) return { otherBusiness: true, error: "This sale was made in another business." };
  const db = await userClient();
  const admin = adminClient();
  const biz = current.businessId;

  // Sent before (the answer was lost on a weak signal): hand back the sale already recorded.
  const { data: earlier } = await admin.from("sales").select("id, invoice_no, total").eq("business_id", biz).eq("client_ref", input.clientRef).maybeSingle();
  if (earlier) return { sale: { id: earlier.id, invoiceNo: earlier.invoice_no, total: Number(earlier.total) }, customer: null, invoice: null, already: true };

  // The products must be this shop's (checked as the signed-in user, through RLS).
  const ids = input.items.map((i) => i.productId);
  const { data: products } = await db.from("products").select("id, name, active, sell_price, trade_price").eq("business_id", biz).in("id", ids);
  if ((products ?? []).length !== ids.length) return { error: "Some products were not found. Reload the page and try again." };
  if (products!.some((p) => !p.active)) return { error: "A product in the sale has been switched off." };

  // Customer: an existing one, a new one typed at the counter, or none (walk-in).
  let customer: { id: string; name: string; wa_id: string | null; trade?: boolean } | null = null;
  if (input.customerId) {
    const { data } = await db.from("customers").select("id, name, wa_id, trade").eq("business_id", biz).eq("id", input.customerId).maybeSingle();
    if (!data) return { error: "That customer was not found." };
    customer = data;
  } else if (input.newCustomer?.name.trim()) {
    const name = input.newCustomer.name.trim().slice(0, 120);
    const rawPhone = input.newCustomer.phone.trim();
    const phone = rawPhone ? toE164(rawPhone, current.country) : null;
    if (rawPhone && !phone) return { error: `"${rawPhone}" is not a phone number. Use e.g. ${current.country.examplePhone}.` };
    if (phone) {
      const { data: existing } = await db.from("customers").select("id, name, wa_id, trade").eq("business_id", biz).eq("wa_id", toWaId(phone)).maybeSingle();
      customer = existing;
    }
    if (!customer) {
      const { data, error } = await db
        .from("customers")
        .insert({ business_id: biz, name, phone, wa_id: phone ? toWaId(phone) : null, source: "manual" })
        .select("id, name, wa_id")
        .single();
      if (error) return { error: error.message };
      customer = data;
    }
  }

  // Prices changed at the till: staff may only go as far below the normal price as the shop allows.
  if (input.items.some((i) => i.unitPrice != null) && !hasRole(current.role, "manager")) {
    const { data: shop } = await db.from("businesses").select("max_discount_bp").eq("id", biz).single();
    const trade = !!customer?.trade;
    const normal = new Map(products!.map((p) => [p.id, { name: p.name, price: normalPrice({ price: Number(p.sell_price), tradePrice: p.trade_price == null ? null : Number(p.trade_price) }, trade) }]));
    const tooMuch = discountLimitProblem(input.items, normal, Number(shop?.max_discount_bp ?? 0), (m) => formatMoney(m, cur));
    if (tooMuch) return { error: tooMuch };
  }

  const { data, error } = await admin
    .rpc("create_sale_once", {
      p_business: biz,
      p_user: current.userId,
      p_customer: customer?.id ?? null,
      p_method: input.method,
      p_items: input.items.map((i) => (i.unitPrice == null ? { product_id: i.productId, qty: i.qty } : { product_id: i.productId, qty: i.qty, unit_price: i.unitPrice })),
      p_client_ref: input.clientRef,
      p_sold_at: input.soldAt ?? null,
    })
    .single();
  if (error) return { error: error.message };
  const { sale: row, already } = data as { sale: { id: string; invoice_no: string; total: number }; already: boolean };
  const sale = row;
  const result: CounterSaleResult = { sale: { id: sale.id, invoiceNo: sale.invoice_no, total: Number(sale.total) }, customer: customer && { id: customer.id, name: customer.name }, invoice: null, already };
  if (already) return result;
  after(() => dispatchWebhooks({ budgetMs: 10_000 }).catch((err) => console.error("webhook dispatch failed", err)));
  if (typeof input.shownTotal === "number" && input.shownTotal !== result.sale!.total) {
    result.warning = `Prices changed before this sale was sent: the till showed ${formatMoney(input.shownTotal, cur)}, the invoice is ${formatMoney(result.sale!.total, cur)}.`;
  }

  if (input.method === "credit" && customer) {
    const { data: bal } = await db.from("customer_balances").select("balance, credit_limit").eq("customer_id", customer.id).maybeSingle();
    const balance = Number(bal?.balance ?? 0);
    const limit = Number(bal?.credit_limit ?? 0);
    if (limit > 0 && balance > limit) result.warning = `⚠️ ${customer.name} now owes ${formatMoney(balance, cur)}, over their ${formatMoney(limit, cur)} limit.`;
  }

  if (input.sendInvoice && customer) {
    if (!customer.wa_id) result.invoice = "no_whatsapp";
    else {
      // WhatsApp only lets a shop send a document within 24 hours of the customer's last message.
      const { data: conv } = await admin
        .from("conversations")
        .select("last_inbound_at")
        .eq("business_id", biz)
        .eq("customer_id", customer.id)
        .order("last_inbound_at", { ascending: false, nullsFirst: false })
        .limit(1)
        .maybeSingle();
      if (!inServiceWindow(conv?.last_inbound_at ?? null, new Date())) result.invoice = "outside_window";
      else {
        result.invoice = "sending";
        const waId = customer.wa_id;
        const shop = current.businessName;
        after(async () => {
          try {
            const { data: inv, error: invErr } = await admin.rpc("invoice_data", { p_sale: sale.id });
            if (invErr) throw invErr;
            const pdf = await renderInvoicePdf(inv as InvoiceData);
            const contacts = await businessContacts(biz);
            await contacts.sendTo(waId, { type: "text", text: `🙏 Thank you for shopping at *${shop}*! Here is your invoice ${sale.invoice_no} (${formatMoney(Number(sale.total), cur)}).` });
            await contacts.sendFileTo(waId, { data: pdf, filename: `${sale.invoice_no}.pdf`, mimeType: "application/pdf" }, `${sale.invoice_no} · ${formatMoney(Number(sale.total), cur)}`);
          } catch (err) {
            console.error("counter invoice send failed", sale.id, err);
          }
        });
      }
    }
  }

  revalidatePath("/app/sales");
  revalidatePath("/app");
  return result;
}

/** Teach the shop a new barcode: scanned at the counter, then picked from the product list. */
export async function linkBarcode(productId: string, barcode: string): Promise<{ error?: string; ok?: boolean }> {
  const { current } = await requireRole("manager");
  const code = barcode.replace(/\s+/g, "");
  if (!/^[0-9A-Za-z-]{4,40}$/.test(code)) return { error: "That doesn't look like a barcode." };
  const db = await userClient();
  const { data, error } = await db.from("products").update({ barcode: code }).eq("business_id", current.businessId).eq("id", productId).select("id");
  if (error) return { error: error.message.includes("products_barcode") ? "Another product already has that barcode." : error.message };
  if (!data?.length) return { error: "Product not found." };
  revalidatePath("/app/counter");
  return { ok: true };
}
