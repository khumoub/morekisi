import "server-only";
import { adminClient } from "@/lib/db/server";
import { alertMessage } from "@/lib/engine/alerts";
import { businessContacts } from "@/lib/whatsapp/business-messenger";
import { allowanceState, allowanceWarningDue, allowanceWarningText, type AllowanceState } from "./messages";
import { usageMonth } from "./usage";

/** WhatsApp messages a shop has sent this month against its plan's allowance. */
export async function messageAllowanceFor(businessId: string): Promise<AllowanceState> {
  const { data, error } = await adminClient().rpc("message_allowance", { p_business: businessId });
  if (error) throw new Error(`message_allowance: ${error.message}`);
  const row = (data as { used: number; allowance: number | null }[])[0];
  return allowanceState(row?.used ?? 0, row?.allowance ?? null);
}

/**
 * Tells owners on WhatsApp when their shop has used 80% and 100% of this month's messages (once each).
 * Called by the scheduler; daytime only.
 */
export async function sendAllowanceWarnings(now = new Date()): Promise<{ businessId: string; warning: "80" | "100"; sent: number }[]> {
  const db = adminClient();
  const month = usageMonth(now);
  const { data: rows } = await db
    .from("usage_monthly")
    .select("business_id, wa_service, wa_marketing, wa_utility, wa_authentication, warned_80_at, warned_100_at, businesses!inner(name, timezone, plans!inner(message_allowance))")
    .eq("month", month);
  const results = [];
  for (const r of rows ?? []) {
    const b = r.businesses as unknown as { name: string; timezone: string; plans: { message_allowance: number | null } };
    const state = allowanceState(r.wa_service + r.wa_marketing + r.wa_utility + r.wa_authentication, b.plans.message_allowance);
    const due = allowanceWarningDue(state, { at80: !!r.warned_80_at, at100: !!r.warned_100_at });
    if (!due) continue;
    const hour = Number(new Intl.DateTimeFormat("en-GB", { timeZone: b.timezone, hour: "2-digit", hour12: false }).format(now));
    if (hour < 8 || hour >= 19) continue;
    // mark first, so a slow send can't make the next run warn twice
    const patch = due === "100" ? { warned_100_at: now.toISOString(), warned_80_at: r.warned_80_at ?? now.toISOString() } : { warned_80_at: now.toISOString() };
    await db.from("usage_monthly").update(patch).eq("business_id", r.business_id).eq("month", month);
    let sent = 0;
    try {
      const contacts = await businessContacts(r.business_id);
      const owners = await contacts.repo.staffToAlert(r.business_id, ["owner"]);
      const text = allowanceWarningText(due, state, b.name);
      for (const o of owners) if (await contacts.sendTo(o.waId, alertMessage(o, now, b.name, text))) sent++;
    } catch (err) {
      console.error("allowance warning failed", r.business_id, err);
    }
    results.push({ businessId: r.business_id, warning: due, sent });
  }
  return results;
}
