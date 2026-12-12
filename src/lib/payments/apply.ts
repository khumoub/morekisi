import "server-only";
import { adminClient } from "@/lib/db/server";
import { BWP, formatBwp, formatMoney } from "@/lib/money";
import { currencyOf } from "@/lib/countries";
import { businessContacts } from "@/lib/whatsapp/business-messenger";

/** A gateway confirmed a payment: record it once, then thank the customer and tell the shop. */
export async function applyOnlinePayment(ref: string, method: string, providerRef: string | null): Promise<{ ok: boolean; already?: boolean }> {
  const db = adminClient();
  const { data: before } = await db.from("payment_requests").select("status").eq("ref", ref).maybeSingle();
  if (!before) return { ok: false };
  if (before.status === "paid") return { ok: true, already: true };

  const { data: r, error } = await db.rpc("apply_online_payment", { p_ref: ref, p_method: method, p_provider_ref: providerRef });
  if (error || !r) {
    console.error("apply_online_payment failed", ref, error);
    return { ok: false };
  }
  const req = r as { business_id: string; customer_id: string | null; amount: number; description: string; kind: string; months: number | null };
  if (req.kind === "subscription") {
    const { data: b } = await db.from("businesses").select("name, paid_until").eq("id", req.business_id).single();
    const contacts = await businessContacts(req.business_id).catch(() => null);
    const owners = contacts ? await contacts.repo.staffToAlert(req.business_id, ["owner"]) : [];
    const until = b?.paid_until ? new Date(b.paid_until).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "Africa/Gaborone" }) : "";
    for (const o of owners) {
      await contacts!.sendTo(o.waId, { type: "text", text: `✅ Thank you! Morekisi received *${formatBwp(Number(req.amount))}* for ${b?.name}. Your subscription is paid until ${until}.` });
    }
    return { ok: true };
  }
  const [{ data: shop }, { data: customer }] = await Promise.all([
    db.from("businesses").select("name, country").eq("id", req.business_id).single(),
    db.from("customers").select("name, wa_id").eq("id", req.customer_id!).single(),
  ]);
  const cur = shop ? currencyOf(shop.country) : BWP;
  const contacts = await businessContacts(req.business_id);
  if (customer?.wa_id) {
    await contacts.sendTo(customer.wa_id, { type: "text", text: `✅ Payment received: *${formatMoney(Number(req.amount), cur)}* for ${req.description}. Thank you! 🙏 *${shop?.name}*` });
  }
  const owners = await contacts.repo.staffToAlert(req.business_id, ["owner", "manager"]);
  for (const o of owners) {
    await contacts.sendTo(o.waId, { type: "text", text: `💳 Online payment: ${customer?.name ?? "A customer"} paid *${formatMoney(Number(req.amount), cur)}* for ${req.description}.${req.kind === "order" ? " It's recorded as paid; no need to collect money on delivery." : ""}` });
  }
  return { ok: true };
}
