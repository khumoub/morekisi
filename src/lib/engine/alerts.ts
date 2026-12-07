import type { Button, OutboundMessage } from "@/lib/whatsapp/outbound";
import type { Context, Role, StaffContact } from "./types";

/**
 * Alerts to staff (new orders, approvals, cash-up shortfalls, handovers).
 *
 * WhatsApp only allows free-form messages within 24 hours of the person's last message to the
 * shop. Outside that window we must use a Meta-approved template. Configure one with:
 *   WHATSAPP_ALERT_TEMPLATE=morekisi_alert      (body: "Morekisi update for {{1}}: {{2}}")
 *   WHATSAPP_ALERT_TEMPLATE_LANG=en
 * Buttons can't go in that generic template, so staff then reply in words ("accept ORD-00045").
 */

const DAY_MS = 24 * 60 * 60 * 1000;

export function inServiceWindow(lastInboundAt: string | null, now: Date): boolean {
  return !!lastInboundAt && now.getTime() - new Date(lastInboundAt).getTime() < DAY_MS;
}

/** Template params can't contain newlines, tabs or 4+ spaces (Meta rule). */
export function templateSafe(text: string, max = 900): string {
  const flat = text.replace(/\s*\n+\s*/g, " · ").replace(/\t/g, " ").replace(/ {4,}/g, "   ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

export function alertMessage(contact: Pick<StaffContact, "lastInboundAt">, now: Date, shopName: string, text: string, buttons?: Button[]): OutboundMessage {
  if (inServiceWindow(contact.lastInboundAt, now)) {
    return buttons?.length ? { type: "buttons", body: text, buttons } : { type: "text", text };
  }
  const template = process.env.WHATSAPP_ALERT_TEMPLATE;
  if (!template) return { type: "text", text }; // best effort: Meta may refuse it outside the window
  return {
    type: "template",
    name: template,
    language: process.env.WHATSAPP_ALERT_TEMPLATE_LANG ?? "en",
    category: "utility",
    components: [{ type: "body", parameters: [{ type: "text", text: shopName }, { type: "text", text: templateSafe(text) }] }],
  };
}

/** Sends an alert to every active staff member with one of the roles. Returns how many were sent. */
export async function alertStaff(
  ctx: Context,
  opts: { roles: Role[]; text: string; buttons?: Button[]; exceptUserId?: string },
): Promise<number> {
  const staff = await ctx.repo.staffToAlert(ctx.business.id, opts.roles);
  let sent = 0;
  for (const s of staff) {
    if (s.userId === opts.exceptUserId) continue;
    const ok = await ctx.sendTo(s.waId, alertMessage(s, ctx.now, ctx.business.name, opts.text, opts.buttons));
    if (ok) sent++;
  }
  return sent;
}
