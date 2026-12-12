/**
 * Messages to customers about their job cards: we've received your item, here's the quote (approve
 * or decline), it's ready for collection (with a pay link), it was cancelled.
 *
 * Inside WhatsApp's 24-hour window these are normal messages (the quote has Approve/Decline
 * buttons). Outside it they need the Meta-approved utility template WHATSAPP_JOB_TEMPLATE, body e.g.
 *   "Hello {{1}}, an update on your job at {{2}}: {{3}}"
 * and the customer answers a quote by replying YES or NO. Without a template, a customer outside
 * the window isn't messaged (WhatsApp would refuse it). Pure, so it can be unit-tested.
 */
import { inServiceWindow, templateSafe } from "@/lib/engine/alerts";
import { BWP, formatMoney } from "@/lib/money";
import type { Currency } from "@/lib/countries";
import type { JobInfo, JobStatus } from "@/lib/engine/types";
import type { OutboundMessage } from "@/lib/whatsapp/outbound";

export type JobNotice = "received" | "quote" | "ready" | "cancelled";

export const JOB = {
  mine: "job:mine",
  approve: (id: string) => `job:ok:${id}`,
  decline: (id: string) => `job:no:${id}`,
  view: (id: string) => `job:view:${id}`,
} as const;

export const JOB_STATUS_LABEL: Record<JobStatus, string> = {
  received: "📥 Received, being checked",
  quoted: "💬 Quote sent, waiting for your answer",
  approved: "👍 Approved, waiting to start",
  in_progress: "🔧 Being worked on",
  ready: "✅ Ready for collection",
  collected: "Collected",
  declined: "Quote declined",
  cancelled: "Cancelled",
};

const qty = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(2).replace(/0+$/, ""));

/** What still has to be paid. */
export const jobToPay = (j: Pick<JobInfo, "total" | "paid">) => Math.max(0, j.total - j.paid);

export function jobTitle(j: Pick<JobInfo, "item" | "itemRef" | "jobNo">): string {
  return `${j.item}${j.itemRef ? ` (${j.itemRef})` : ""} · ${j.jobNo}`;
}

/** The quote: one line per part or labour item, then the total. */
export function jobQuoteText(j: JobInfo, cur: Currency = BWP): string {
  const lines = j.lines.map((l) => `• ${l.description}${l.qty !== 1 ? ` × ${qty(l.qty)}` : ""}: ${formatMoney(Math.round(l.qty * l.unitPrice), cur)}`);
  return [...lines, `*Total: ${formatMoney(j.total, cur)}*${j.paid > 0 ? ` (paid ${formatMoney(j.paid, cur)})` : ""}`].join("\n");
}

/** One job as text, for the customer. */
export function jobSummary(j: JobInfo, cur: Currency = BWP): string {
  const parts = [`🔧 *${jobTitle(j)}*`, JOB_STATUS_LABEL[j.status]];
  if (j.status === "quoted" || j.status === "ready") parts.push(jobQuoteText(j, cur));
  return parts.join("\n");
}

/** The sentence about the job, also used as the template's {{3}}. */
export function jobNoticeText(kind: JobNotice, j: JobInfo, payUrl?: string | null, cur: Currency = BWP): string {
  const what = `${j.item}${j.itemRef ? ` (${j.itemRef})` : ""}, job ${j.jobNo}`;
  switch (kind) {
    case "received":
      return `we've received your ${what}. We'll let you know what it needs and what it will cost.`;
    case "quote":
      return `the quote for your ${what} is ${formatMoney(j.total, cur)}. Reply YES to go ahead or NO if you don't want the work done.`;
    case "ready": {
      const due = jobToPay(j);
      return `your ${what} is ready for collection. ${due > 0 ? `To pay: ${formatMoney(due, cur)}.${payUrl ? ` Pay online: ${payUrl}` : ""}` : "It's paid."}`;
    }
    case "cancelled":
      return `your ${what} has been cancelled. Please come and collect your item.`;
  }
}

export function jobNotice(
  kind: JobNotice,
  j: JobInfo,
  shop: string,
  lastInboundAt: string | null,
  now: Date,
  opts: { template?: string; free?: boolean; payUrl?: string | null; currency?: Currency } = {},
): OutboundMessage | null {
  const cur = opts.currency ?? BWP;
  const first = j.customerName.split(" ")[0] || "there";
  if (opts.free || inServiceWindow(lastInboundAt, now)) {
    const head = `🔧 *${shop}*\nHello ${first}, `;
    if (kind === "quote") {
      return {
        type: "buttons",
        body: `${head}here's the quote for your ${j.item}${j.itemRef ? ` (${j.itemRef})` : ""}, job ${j.jobNo}:\n\n${jobQuoteText(j, cur)}\n\nShall we go ahead?`,
        buttons: [
          { id: JOB.approve(j.id), title: "✅ Approve" },
          { id: JOB.decline(j.id), title: "❌ Decline" },
        ],
      };
    }
    if (kind === "ready") {
      const due = jobToPay(j);
      const pay = due > 0 ? `\n\n${jobQuoteText(j, cur)}\n\nTo pay: *${formatMoney(due, cur)}*${opts.payUrl ? `\nPay online now: ${opts.payUrl}` : ""}` : "\n\nIt's all paid.";
      return { type: "text", text: `${head}your ${j.item}${j.itemRef ? ` (${j.itemRef})` : ""} is ready for collection ✅ (job ${j.jobNo}).${pay}` };
    }
    return { type: "buttons", body: `${head}${jobNoticeText(kind, j, null, cur)}`, buttons: [{ id: JOB.mine, title: "🔧 My jobs" }] };
  }
  if (!opts.template) return null;
  return {
    type: "template",
    name: opts.template,
    language: process.env.WHATSAPP_TEMPLATE_LANG ?? "en",
    category: "utility",
    components: [{ type: "body", parameters: [first, shop, jobNoticeText(kind, j, opts.payUrl, cur)].map((p) => ({ type: "text" as const, text: templateSafe(p) })) }],
  };
}
