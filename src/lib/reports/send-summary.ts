import "server-only";
import { adminClient } from "@/lib/db/server";
import { alertMessage } from "@/lib/engine/alerts";
import { localDate } from "@/lib/office/flows";
import { businessContacts } from "@/lib/whatsapp/business-messenger";
import { sendReminders } from "@/lib/crm/messaging";
import { dailySummaryText } from "./data";
import { currencyOf } from "@/lib/countries";

/** Sends the evening summary to every owner of a shop. Returns how many owners got it. */
export async function sendDailySummary(businessId: string, now = new Date()): Promise<number> {
  const db = adminClient();
  const { data: b } = await db.from("businesses").select("name, timezone, country").eq("id", businessId).single();
  if (!b) return 0;
  const text = await dailySummaryText(businessId, b.name, now, b.timezone, currencyOf(b.country));
  const contacts = await businessContacts(businessId);
  const owners = await contacts.repo.staffToAlert(businessId, ["owner"]);
  let sent = 0;
  for (const o of owners) if (await contacts.sendTo(o.waId, alertMessage(o, now, b.name, text))) sent++;
  await db.from("businesses").update({ last_summary_on: localDate(now, b.timezone) }).eq("id", businessId);
  return sent;
}

/** Called by the scheduler (e.g. hourly): sends each shop's summary once, after its chosen time. */
export async function sendDueSummaries(now = new Date()): Promise<{ businessId: string; sent: number }[]> {
  const db = adminClient();
  const { data: shops } = await db.from("businesses").select("id, timezone, daily_report_time, last_summary_on, wa_accounts!inner(active)").eq("wa_accounts.active", true);
  const results: { businessId: string; sent: number }[] = [];
  for (const s of shops ?? []) {
    const today = localDate(now, s.timezone);
    const time = new Intl.DateTimeFormat("en-GB", { timeZone: s.timezone, hour: "2-digit", minute: "2-digit", hour12: false }).format(now);
    if (s.last_summary_on === today || time < String(s.daily_report_time).slice(0, 5)) continue;
    results.push({ businessId: s.id, sent: await sendDailySummary(s.id, now) });
  }
  return results;
}

/** Payment reminders for shops that turned them on: daytime only; each customer at most every N days. */
export async function sendDueReminders(now = new Date()): Promise<{ businessId: string; sent: number; skipped: number; failed: number }[]> {
  const db = adminClient();
  const { data: shops } = await db.from("businesses").select("id, timezone, wa_accounts!inner(active)").eq("reminders_enabled", true).eq("wa_accounts.active", true);
  const results = [];
  for (const s of shops ?? []) {
    const hour = Number(new Intl.DateTimeFormat("en-GB", { timeZone: s.timezone, hour: "2-digit", hour12: false }).format(now));
    if (hour < 9 || hour >= 17) continue;
    results.push({ businessId: s.id, ...(await sendReminders(s.id, now)) });
  }
  return results;
}
