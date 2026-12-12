import "server-only";
import { adminClient } from "@/lib/db/server";
import { accessFor, type SubscriptionStatus } from "@/lib/billing/access";
import { businessContacts } from "@/lib/whatsapp/business-messenger";
import { simulatorEnabled } from "@/lib/simulator";
import { localDate } from "@/lib/bookings/slots";
import { reminderDue } from "./ledger";
import { groupReminder } from "./notify";
import { currencyOf } from "@/lib/countries";
import { toPosition } from "./rows";

/**
 * Daytime (cron): reminds members two days before contributions are due, and once a month when
 * they're behind. Each reminder is marked as done even when it couldn't be sent (no template), so
 * it isn't retried every hour.
 */
export async function sendGroupReminders(now = new Date()) {
  const db = adminClient();
  const result = { reminded: 0, overdue: 0, skipped: 0 };
  const { data: groups } = await db
    .from("businesses")
    .select("id, name, timezone, country, group_due_day, plan, status, trial_ends_at, paid_until")
    .eq("business_type", "group");
  for (const g of groups ?? []) {
    if (accessFor({ plan: g.plan, status: g.status as SubscriptionStatus, trialEndsAt: g.trial_ends_at, paidUntil: g.paid_until }, now).blocked) continue;
    const hour = Number(new Intl.DateTimeFormat("en-GB", { timeZone: g.timezone, hour: "2-digit", hour12: false }).format(now));
    if (hour < 9 || hour >= 17) continue;
    const today = localDate(now, g.timezone);

    const [{ data: positions }, { data: marks }, { data: optedOut }] = await Promise.all([
      db.rpc("group_positions", { p_business: g.id }),
      db.from("group_members").select("id, reminded_month, overdue_reminded_month").eq("business_id", g.id).eq("status", "active"),
      db.from("customers").select("id").eq("business_id", g.id).not("opted_out_at", "is", null),
    ]);
    const markById = new Map((marks ?? []).map((m) => [m.id as string, m]));
    const quiet = new Set((optedOut ?? []).map((c) => c.id as string));
    let contacts: Awaited<ReturnType<typeof businessContacts>> | null = null;

    for (const row of (positions ?? []) as Record<string, unknown>[]) {
      const p = toPosition(row);
      const mark = markById.get(p.memberId);
      if (!mark || !p.waId || quiet.has(p.customerId)) continue;
      const due = reminderDue({ ...p, remindedMonth: mark.reminded_month, overdueRemindedMonth: mark.overdue_reminded_month }, today, g.group_due_day);
      if (!due) continue;
      const { data: conv } = await db.from("conversations").select("last_inbound_at").eq("business_id", g.id).eq("wa_id", p.waId).maybeSingle();
      const msg = groupReminder(due, p, g.name, (conv?.last_inbound_at as string | null) ?? null, now, { template: process.env.WHATSAPP_GROUP_TEMPLATE, free: simulatorEnabled(), currency: currencyOf(g.country) });
      let sent = false;
      if (msg) {
        contacts ??= await businessContacts(g.id);
        sent = await contacts.sendTo(p.waId, msg);
      }
      await db
        .from("group_members")
        .update(due.kind === "before" ? { reminded_month: due.month } : { overdue_reminded_month: due.month })
        .eq("id", p.memberId);
      if (!sent) result.skipped++;
      else if (due.kind === "before") result.reminded++;
      else result.overdue++;
    }
  }
  return result;
}
