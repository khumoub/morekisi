"use server";
import { ALL_MONEY_METHODS } from "@/lib/countries";
import { redirect } from "next/navigation";
import { getSession, requireRole } from "@/lib/auth/session";
import { adminClient } from "@/lib/db/server";
import { formatMoney, parseMoney } from "@/lib/money";
import { businessContacts } from "@/lib/whatsapp/business-messenger";
import type { ActionResult } from "@/components/action-form";

const back = (msg: string) => redirect(`/app/laybys?done=${encodeURIComponent(msg)}`);
const METHODS: readonly string[] = ALL_MONEY_METHODS;

async function own(id: string, businessId: string) {
  const { data } = await adminClient().from("laybys").select("id, layby_no, status, total, paid, customers(name, wa_id)").eq("id", id).eq("business_id", businessId).maybeSingle();
  return data;
}

export async function payLayby(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  const { current } = await getSession();
  const cur = current.currency;
  const l = await own(String(form.get("id")), current.businessId);
  if (!l) return { error: "Lay-bye not found." };
  const amount = parseMoney(String(form.get("amount") ?? ""), cur);
  const method = String(form.get("method") ?? "");
  if (!amount || amount <= 0) return { error: "Enter the amount paid." };
  if (!METHODS.includes(method)) return { error: "Choose how it was paid." };
  const { data, error } = await adminClient().rpc("layby_pay", { p_layby: l.id, p_user: current.userId, p_amount: amount, p_method: method });
  if (error) return { error: error.message.includes("still owed") ? `Only ${formatMoney(Number(l.total) - Number(l.paid), cur)} is still owed.` : error.message };
  const remaining = Number(l.total) - Number(l.paid) - amount;
  const c = l.customers as unknown as { name: string; wa_id: string | null };
  if (c.wa_id) {
    const contacts = await businessContacts(current.businessId);
    await contacts.sendTo(c.wa_id, {
      type: "text",
      text: remaining <= 0
        ? `🎉 Your lay-bye *${l.layby_no}* is fully paid (${formatMoney(Number(l.total), cur)}). Your goods are ready to collect at *${current.businessName}*!`
        : `🙏 Thank you! ${formatMoney(amount, cur)} received for lay-bye *${l.layby_no}* (receipt ${(data as { receipt_no: string }).receipt_no}). Balance: ${formatMoney(remaining, cur)}.`,
    });
  }
  back(`${l.layby_no}: ${formatMoney(amount, cur)} recorded. ${remaining <= 0 ? "Fully paid: ready to collect." : `Still owed ${formatMoney(remaining, cur)}.`}`);
  return {};
}

export async function collectLayby(form: FormData): Promise<void> {
  const { current } = await getSession();
  const l = await own(String(form.get("id")), current.businessId);
  if (!l || l.status !== "paid") return back("That lay-bye isn't ready to collect.");
  const { data, error } = await adminClient().rpc("collect_layby", { p_layby: l.id, p_user: current.userId });
  if (error) return back(error.message);
  back(`${l.layby_no} collected: invoice ${(data as { invoice_no: string }).invoice_no}.`);
}

export async function cancelLayby(form: FormData): Promise<void> {
  const { current } = await requireRole("manager");
  const cur = current.currency;
  const l = await own(String(form.get("id")), current.businessId);
  if (!l) return back("Lay-bye not found.");
  const { error } = await adminClient().rpc("cancel_layby", { p_layby: l.id });
  if (error) return back(error.message);
  back(`${l.layby_no} cancelled. The goods are back in stock.${Number(l.paid) > 0 ? ` ⚠️ ${formatMoney(Number(l.paid), cur)} was paid: arrange the refund with the customer.` : ""}`);
}
