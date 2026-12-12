/**
 * Contribution reminders to members. Inside WhatsApp's 24-hour window they're normal messages with
 * "Pay" and "My balance" buttons; outside it they need the Meta-approved utility template
 * WHATSAPP_GROUP_TEMPLATE, body e.g. "Hello {{1}}, a reminder from {{2}}: {{3}}".
 * Without a template, a member outside the window isn't messaged (WhatsApp would refuse it).
 */
import { inServiceWindow, templateSafe } from "@/lib/engine/alerts";
import type { OutboundMessage } from "@/lib/whatsapp/outbound";
import { reminderText } from "./ledger";
import type { Currency } from "@/lib/countries";

export function groupReminder(
  r: { kind: "before" | "overdue"; dueOn: string; amount: number },
  member: { name: string },
  group: string,
  lastInboundAt: string | null,
  now: Date,
  opts: { template?: string; free?: boolean; currency?: Currency } = {},
): OutboundMessage | null {
  const first = member.name.split(" ")[0] || "there";
  const text = reminderText(r, opts.currency);
  if (opts.free || inServiceWindow(lastInboundAt, now)) {
    return {
      type: "buttons",
      body: `👥 *${group}*\nHello ${first}, ${text}\n\nPay below, or send a screenshot of your payment here. Reply *STOP* to stop reminders.`,
      buttons: [
        { id: "grp:pay", title: "💳 Pay" },
        { id: "grp:balance", title: "💰 My balance" },
      ],
    };
  }
  if (!opts.template) return null;
  return {
    type: "template",
    name: opts.template,
    language: process.env.WHATSAPP_TEMPLATE_LANG ?? "en",
    category: "utility",
    components: [{ type: "body", parameters: [first, group, text].map((p) => ({ type: "text" as const, text: templateSafe(p) })) }],
  };
}
