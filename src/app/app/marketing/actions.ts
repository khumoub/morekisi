"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireRole } from "@/lib/auth/session";
import { segmentRecipients, sendCampaign, sendReminders, type Segment } from "@/lib/crm/messaging";
import { messageAllowanceFor } from "@/lib/billing/allowance";
import { promotionBlocked } from "@/lib/billing/messages";
import { adminClient } from "@/lib/db/server";
import { userClient } from "@/lib/db/user";
import { parseMoney } from "@/lib/money";
import type { ActionResult } from "@/components/action-form";

const str = (f: FormData, k: string) => String(f.get(k) ?? "").trim();

export async function saveReminderSettings(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  const { current } = await requireRole("owner");
  const cur = current.currency;
  const every = Number(str(form, "every"));
  const min = parseMoney(str(form, "min") || "0", cur);
  if (!Number.isInteger(every) || every < 1 || every > 90) return { error: "Remind every 1–90 days." };
  if (min === null) return { error: "Minimum balance must be an amount." };
  const db = await userClient();
  const { error } = await db
    .from("businesses")
    .update({ reminders_enabled: form.get("enabled") === "on", reminder_every_days: every, reminder_min_balance: min })
    .eq("id", current.businessId);
  if (error) return { error: error.message };
  revalidatePath("/app/marketing");
  return { success: "Saved." };
}

export async function sendRemindersNow(): Promise<void> {
  const { current } = await requireRole("manager");
  const r = await sendReminders(current.businessId);
  redirect(`/app/marketing?done=${encodeURIComponent(`Reminders: ${r.sent} sent, ${r.skipped} skipped (outside WhatsApp's 24-hour window, no template set), ${r.failed} failed.`)}`);
}

function parseSegment(form: FormData): Segment | null {
  const kind = str(form, "segment");
  if (kind === "all" || kind === "owing") return { kind };
  if (kind === "tag") return str(form, "tag") ? { kind, tag: str(form, "tag") } : null;
  if (kind === "recent") return { kind, days: 30 };
  if (kind === "lapsed") return { kind, days: 60 };
  return null;
}

export async function sendBroadcast(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  const { current } = await requireRole("manager");
  const name = str(form, "name");
  const message = str(form, "message");
  const segment = parseSegment(form);
  if (name.length < 2) return { error: "Give the promotion a name (only you see it)." };
  if (message.length < 5) return { error: "Write the message." };
  if (message.length > 700) return { error: "Keep it under 700 characters." };
  if (!segment) return { error: "Choose who gets it (and the tag, if by tag)." };
  const [allowance, recipients] = await Promise.all([messageAllowanceFor(current.businessId), segmentRecipients(current.businessId, segment)]);
  const blocked = promotionBlocked(allowance, recipients.length);
  if (blocked) return { error: blocked };
  const { data, error } = await adminClient()
    .from("campaigns")
    .insert({ business_id: current.businessId, name, message, segment, created_by: current.userId })
    .select("id")
    .single();
  if (error) return { error: error.message };
  const r = await sendCampaign(data.id);
  revalidatePath("/app/marketing");
  redirect(`/app/marketing?done=${encodeURIComponent(`“${name}”: ${r.sent} sent, ${r.skipped} skipped, ${r.failed} failed.`)}`);
}
