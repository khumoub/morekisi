/**
 * What staff and customers are told about a proof of payment. Pure, so it can be unit-tested.
 */
import { inServiceWindow } from "@/lib/engine/alerts";
import { BWP, formatMoney } from "@/lib/money";
import { methodName, type Country, type Currency } from "@/lib/countries";
import type { ProofInfo } from "@/lib/engine/types";
import type { Button, OutboundMessage } from "@/lib/whatsapp/outbound";

export const POP = {
  confirm: (id: string) => `pop:ok:${id}`,
  reject: (id: string) => `pop:no:${id}`,
} as const;


/** A proof staff can confirm with one tap: we know the amount, how it was paid, and what it's for. */
export const oneTap = (p: Pick<ProofInfo, "amount" | "method" | "kind">) => p.amount !== null && p.method !== null && p.kind !== null;

/** The alert to owners and managers: what was read, what it's for, and anything suspicious. */
export function proofAlert(p: ProofInfo, c?: Country): { text: string; buttons?: Button[] } {
  const cur = c?.currency ?? BWP;
  const lines = [`🧾 *Payment to check* from ${p.customerName}`];
  const what = [p.amount !== null ? formatMoney(p.amount, cur) : "amount not read", p.method ? methodName(p.method, c) : null, p.reference ? `ref ${p.reference}` : null].filter(Boolean).join(", ");
  lines.push(what);
  lines.push(p.targetLabel ? `For: ${p.targetLabel}` : "For: not sure (choose in the dashboard)");
  if (p.warnings.length) lines.push("", ...p.warnings.map((w) => `⚠️ ${w}`));
  lines.push("", "Check that the money is in your account before you confirm. Screenshots can be faked.");
  if (!oneTap(p)) {
    lines.push("Open *Payments to check* in the dashboard to see the picture and enter the details.");
    return { text: lines.join("\n") };
  }
  return { text: lines.join("\n"), buttons: [{ id: POP.confirm(p.id), title: `✅ Received ${formatMoney(p.amount!, cur)}`.slice(0, 20) }, { id: POP.reject(p.id), title: "❌ Not received" }] };
}

/** "ORD-00012", "LN-00003" or "your contributions". */
const forLabel = (p: Pick<ProofInfo, "kind" | "targetLabel">) => (p.kind === "contribution" ? "your contributions" : (p.targetLabel ?? "").split(" ")[0]);

/** What the customer is told straight away. */
export function proofReceivedText(p: Pick<ProofInfo, "amount" | "kind" | "targetLabel">, cur: Currency = BWP): string {
  const amount = p.amount !== null ? ` of *${formatMoney(p.amount, cur)}*` : "";
  const forWhat = p.targetLabel && p.kind !== "balance" ? ` for ${forLabel(p)}` : "";
  return `🧾 Thank you! We've received your proof of payment${amount}${forWhat}. We'll check it and confirm shortly.`;
}

/** What the customer is told once a person has checked it (null outside the 24-hour window). */
export function proofDecisionMessage(p: ProofInfo, shop: string, lastInboundAt: string | null, now: Date, free = false, cur: Currency = BWP): OutboundMessage | null {
  if (!free && !inServiceWindow(lastInboundAt, now)) return null;
  if (p.status === "confirmed") {
    const forWhat = p.targetLabel && p.kind !== "balance" ? ` for ${forLabel(p)}` : "";
    return { type: "text", text: `✅ *${shop}*: your payment of *${formatMoney(p.confirmedAmount ?? p.amount ?? 0, cur)}*${forWhat} has been received. Thank you! 🙏` };
  }
  if (p.status === "rejected") {
    return {
      type: "buttons",
      body: `*${shop}*: we couldn't find your payment${p.amount !== null ? ` of ${formatMoney(p.amount, cur)}` : ""} in our account yet. Please check that it went through, or talk to us.`,
      buttons: [{ id: "store:human", title: "Talk to a person" }],
    };
  }
  return null;
}
