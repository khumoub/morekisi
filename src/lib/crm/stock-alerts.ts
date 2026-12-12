import "server-only";
import { after } from "next/server";
import { adminClient } from "@/lib/db/server";
import { accessFor, type SubscriptionStatus } from "@/lib/billing/access";
import { supabaseRepo } from "@/lib/db/supabase-repo";
import { notifyBackInStock, type StockAlertResult } from "@/lib/store/back-in-stock";
import { country } from "@/lib/countries";
import { businessContacts } from "@/lib/whatsapp/business-messenger";

const simulator = () => process.env.MOREKISI_SIMULATOR === "true";

/** Sends a shop's due back-in-stock messages (no-op when it has no WhatsApp number). */
export async function sendStockAlerts(businessId: string, now = new Date()): Promise<StockAlertResult> {
  const db = adminClient();
  const { data: b } = await db.from("businesses").select("id, name, plan, status, trial_ends_at, paid_until, country").eq("id", businessId).single();
  const empty = { sent: 0, waiting: 0, failed: 0, products: [] };
  if (!b) return empty;
  // a paused shop (trial over, unpaid, suspended) sends nothing
  if (accessFor({ plan: b.plan, status: b.status as SubscriptionStatus, trialEndsAt: b.trial_ends_at, paidUntil: b.paid_until }, now).blocked) return empty;
  const contacts = await businessContacts(businessId).catch(() => null);
  if (!contacts) return empty;
  return notifyBackInStock(supabaseRepo(db), (to, msg) => contacts.sendTo(to, msg), { id: b.id, name: b.name, country: country(b.country) }, now, {
    template: process.env.WHATSAPP_STOCK_TEMPLATE,
    free: simulator(), // the local simulator has no 24-hour window
  });
}

/** After a dashboard action that adds stock: send alerts once the page has responded. */
export function stockAlertsAfterResponse(businessId: string) {
  after(() => sendStockAlerts(businessId).catch((err) => console.error("back-in-stock alerts failed", err)));
}

/** Hourly (cron): every shop with waiting customers, in the daytime only. */
export async function sendDueStockAlerts(now = new Date()) {
  const db = adminClient();
  const { data: open } = await db.from("stock_alerts").select("business_id").is("notified_at", null).is("cancelled_at", null);
  const ids = [...new Set((open ?? []).map((r) => r.business_id))];
  if (!ids.length) return [];
  const { data: shops } = await db.from("businesses").select("id, timezone").in("id", ids);
  const results = [];
  for (const s of shops ?? []) {
    const hour = Number(new Intl.DateTimeFormat("en-GB", { timeZone: s.timezone, hour: "2-digit", hour12: false }).format(now));
    if (hour < 8 || hour >= 19) continue;
    results.push({ businessId: s.id, ...(await sendStockAlerts(s.id, now)) });
  }
  return results;
}
