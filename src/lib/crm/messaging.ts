import "server-only";
import { adminClient } from "@/lib/db/server";
import { supabaseRepo } from "@/lib/db/supabase-repo";
import { inServiceWindow, templateSafe } from "@/lib/engine/alerts";
import { country, currencyOf } from "@/lib/countries";
import { formatMoney } from "@/lib/money";
import { businessContacts } from "@/lib/whatsapp/business-messenger";
import type { OutboundMessage } from "@/lib/whatsapp/outbound";

/**
 * Payment reminders and broadcasts (promotions).
 *
 * WhatsApp rules: free-form messages only within 24 hours of the customer's last message;
 * otherwise a Meta-approved template. Templates (optional):
 *   WHATSAPP_REMINDER_TEMPLATE  body e.g. "Hello {{1}}, a friendly reminder from {{2}}: your balance is {{3}}. {{4}}"
 *   WHATSAPP_PROMO_TEMPLATE     body e.g. "News from {{1}}: {{2}} Reply STOP to opt out."
 * Without a template, customers outside the window are skipped (and counted), never spammed.
 * Customers who replied STOP (customers.opted_out_at) get neither.
 */

export type Segment =
  | { kind: "all" }
  | { kind: "tag"; tag: string }
  | { kind: "owing" }
  | { kind: "recent"; days: number } // bought in the last N days
  | { kind: "lapsed"; days: number }; // bought before, but not in the last N days

export const SEGMENT_LABEL = (s: Segment) =>
  s.kind === "all" ? "All customers on WhatsApp" : s.kind === "tag" ? `Tagged “${s.tag}”` : s.kind === "owing" ? "Customers who owe money" : s.kind === "recent" ? `Bought in the last ${s.days} days` : `No purchase in the last ${s.days} days`;

interface Recipient {
  id: string;
  name: string;
  waId: string;
  lastInboundAt: string | null;
}

async function withConversations(businessId: string, customers: { id: string; name: string; wa_id: string }[]): Promise<Recipient[]> {
  if (customers.length === 0) return [];
  const db = adminClient();
  const { data: convs } = await db.from("conversations").select("wa_id, last_inbound_at").eq("business_id", businessId).in("wa_id", customers.map((c) => c.wa_id));
  const last = new Map((convs ?? []).map((c) => [c.wa_id, c.last_inbound_at as string | null]));
  return customers.map((c) => ({ id: c.id, name: c.name, waId: c.wa_id, lastInboundAt: last.get(c.wa_id) ?? null }));
}

/** Customers in a segment who can be messaged (have WhatsApp, haven't opted out). */
export async function segmentRecipients(businessId: string, segment: Segment, now = new Date()): Promise<Recipient[]> {
  const db = adminClient();
  const { data: customers } = await db
    .from("customers")
    .select("id, name, wa_id, tags")
    .eq("business_id", businessId)
    .not("wa_id", "is", null)
    .is("opted_out_at", null);
  let list = (customers ?? []) as { id: string; name: string; wa_id: string; tags: string[] }[];

  if (segment.kind === "tag") list = list.filter((c) => c.tags.map((t) => t.toLowerCase()).includes(segment.tag.toLowerCase()));
  if (segment.kind === "owing") {
    const { data: bal } = await db.from("customer_balances").select("customer_id").eq("business_id", businessId).gt("balance", 0);
    const owing = new Set((bal ?? []).map((b) => b.customer_id));
    list = list.filter((c) => owing.has(c.id));
  }
  if (segment.kind === "recent" || segment.kind === "lapsed") {
    const since = new Date(now.getTime() - segment.days * 86_400_000).toISOString();
    const { data: sales } = await db.from("sales").select("customer_id, created_at").eq("business_id", businessId).eq("status", "completed").eq("kind", "sale").not("customer_id", "is", null);
    const recent = new Set((sales ?? []).filter((s) => s.created_at >= since).map((s) => s.customer_id));
    const ever = new Set((sales ?? []).map((s) => s.customer_id));
    list = list.filter((c) => (segment.kind === "recent" ? recent.has(c.id) : ever.has(c.id) && !recent.has(c.id)));
  }
  return withConversations(businessId, list);
}

function messageFor(
  r: Recipient,
  now: Date,
  text: string,
  template: { name: string | undefined; params: string[]; category: "marketing" | "utility" },
): OutboundMessage | null {
  if (inServiceWindow(r.lastInboundAt, now)) return { type: "text", text };
  if (!template.name) return null;
  return {
    type: "template",
    name: template.name,
    language: process.env.WHATSAPP_TEMPLATE_LANG ?? "en",
    category: template.category,
    components: [{ type: "body", parameters: template.params.map((p) => ({ type: "text" as const, text: templateSafe(p) })) }],
  };
}

const simulator = () => process.env.MOREKISI_SIMULATOR === "true";

// ───────────────────────── Payment reminders ─────────────────────────

export interface ReminderCandidate extends Recipient {
  balance: number;
  oldestUnpaid: string | null;
}

export async function dueReminders(businessId: string, now = new Date()): Promise<ReminderCandidate[]> {
  const db = adminClient();
  const { data: b } = await db.from("businesses").select("reminder_every_days, reminder_min_balance").eq("id", businessId).single();
  if (!b) return [];
  // customer_balances is a view (no foreign keys for the API to join on), so load customers separately
  const { data: rows, error } = await db
    .from("customer_balances")
    .select("customer_id, balance, oldest_unpaid")
    .eq("business_id", businessId)
    .gte("balance", b.reminder_min_balance);
  if (error) throw new Error(`dueReminders: ${error.message}`);
  const ids = (rows ?? []).map((r) => r.customer_id);
  const { data: custs, error: cErr } = ids.length
    ? await db.from("customers").select("id, name, wa_id, opted_out_at, last_reminded_at").in("id", ids)
    : { data: [], error: null };
  if (cErr) throw new Error(`dueReminders: ${cErr.message}`);
  const byId = new Map((custs ?? []).map((c) => [c.id, c]));
  const cutoff = now.getTime() - b.reminder_every_days * 86_400_000;
  const due = (rows ?? [])
    .map((r) => ({ ...r, c: byId.get(r.customer_id)! }))
    .filter((r) => r.c && r.c.wa_id && !r.c.opted_out_at && (!r.c.last_reminded_at || new Date(r.c.last_reminded_at).getTime() < cutoff));
  const recipients = await withConversations(businessId, due.map((r) => ({ id: r.customer_id, name: r.c.name, wa_id: r.c.wa_id! })));
  return recipients.map((rec) => {
    const r = due.find((d) => d.customer_id === rec.id)!;
    return { ...rec, balance: Number(r.balance), oldestUnpaid: r.oldest_unpaid };
  });
}

export async function sendReminders(businessId: string, now = new Date()): Promise<{ sent: number; skipped: number; failed: number }> {
  const db = adminClient();
  const { data: b } = await db.from("businesses").select("name, invoice_footer, country").eq("id", businessId).single();
  if (!b) return { sent: 0, skipped: 0, failed: 0 };
  const cur = currencyOf(b.country);
  const hello = country(b.country).greeting;
  const contacts = await businessContacts(businessId);
  const result = { sent: 0, skipped: 0, failed: 0 };
  for (const r of await dueReminders(businessId, now)) {
    const since = r.oldestUnpaid ? new Date(r.oldestUnpaid).toLocaleDateString("en-GB", { day: "numeric", month: "short" }) : null;
    const payUrl = await supabaseRepo(db).createPaymentLink({ businessId, customerId: r.id, kind: "balance", targetId: null, amount: r.balance, description: "your account balance" }).catch(() => null);
    const howToPay = payUrl ? `Pay online: ${payUrl}` : b.invoice_footer ? `You can pay by: ${b.invoice_footer}` : "You can pay at the shop.";
    const text = `${hello} ${r.name.split(" ")[0]} 👋\nA friendly reminder from *${b.name}*: your account balance is *${formatMoney(r.balance, cur)}*${since ? ` (since ${since})` : ""}.\n${howToPay}\n\nReply here if you have any questions, or *STOP* to stop reminders.`;
    const msg = simulator()
      ? { type: "text" as const, text }
      : messageFor(r, now, text, { name: process.env.WHATSAPP_REMINDER_TEMPLATE, params: [r.name.split(" ")[0], b.name, formatMoney(r.balance, cur), howToPay], category: "utility" });
    if (!msg) {
      result.skipped++;
      continue;
    }
    if (await contacts.sendTo(r.waId, msg)) {
      result.sent++;
      await db.from("customers").update({ last_reminded_at: now.toISOString() }).eq("id", r.id);
    } else result.failed++;
  }
  return result;
}

// ───────────────────────── Broadcasts ─────────────────────────

export async function sendCampaign(campaignId: string, now = new Date()): Promise<{ sent: number; skipped: number; failed: number }> {
  const db = adminClient();
  const { data: c } = await db.from("campaigns").select("id, business_id, message, segment, status, businesses(name)").eq("id", campaignId).single();
  if (!c || c.status !== "draft") return { sent: 0, skipped: 0, failed: 0 };
  // Claim it first, so a double click can't send twice
  const { data: claimed } = await db.from("campaigns").update({ status: "sent", sent_at: now.toISOString() }).eq("id", c.id).eq("status", "draft").select("id");
  if (!claimed?.length) return { sent: 0, skipped: 0, failed: 0 };

  const shop = (c.businesses as unknown as { name: string }).name;
  const contacts = await businessContacts(c.business_id);
  const recipients = await segmentRecipients(c.business_id, c.segment as Segment, now);
  const result = { sent: 0, skipped: 0, failed: 0 };
  const rows: { campaign_id: string; customer_id: string; status: string }[] = [];
  for (const r of recipients) {
    const text = `📣 *${shop}*\n${c.message}\n\n_Reply STOP to stop these messages._`;
    const msg = simulator() ? { type: "text" as const, text } : messageFor(r, now, text, { name: process.env.WHATSAPP_PROMO_TEMPLATE, params: [shop, c.message], category: "marketing" });
    if (!msg) {
      result.skipped++;
      rows.push({ campaign_id: c.id, customer_id: r.id, status: "skipped" });
      continue;
    }
    const ok = await contacts.sendTo(r.waId, msg);
    if (ok) result.sent++;
    else result.failed++;
    rows.push({ campaign_id: c.id, customer_id: r.id, status: ok ? "sent" : "failed" });
  }
  if (rows.length) await db.from("campaign_recipients").insert(rows);
  await db.from("campaigns").update({ sent_count: result.sent, skipped_count: result.skipped }).eq("id", c.id);
  return result;
}

/** Recipients who bought something after the campaign went out (simple effect measure). */
export async function campaignBuyers(campaignId: string): Promise<{ buyers: number; revenue: number }> {
  const db = adminClient();
  const { data: c } = await db.from("campaigns").select("business_id, sent_at").eq("id", campaignId).single();
  if (!c?.sent_at) return { buyers: 0, revenue: 0 };
  const { data: rec } = await db.from("campaign_recipients").select("customer_id").eq("campaign_id", campaignId).eq("status", "sent");
  const ids = (rec ?? []).map((r) => r.customer_id);
  if (!ids.length) return { buyers: 0, revenue: 0 };
  const { data: sales } = await db.from("sales").select("customer_id, total").eq("business_id", c.business_id).eq("status", "completed").gte("created_at", c.sent_at).in("customer_id", ids);
  return { buyers: new Set((sales ?? []).map((s) => s.customer_id)).size, revenue: (sales ?? []).reduce((t, s) => t + Number(s.total), 0) };
}
