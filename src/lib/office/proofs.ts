/**
 * The ✅ Received / ❌ Not received buttons on a "Payment to check" alert. Only owners and managers
 * can confirm money; the customer is told either way.
 */
import { countryOf, curOf } from "@/lib/engine/currency";
import { methodName } from "@/lib/countries";
import { formatMoney } from "@/lib/money";
import { oneTap, proofDecisionMessage } from "@/lib/payments/proof-messages";
import { simulatorEnabled } from "@/lib/simulator";
import type { Context, ProofInfo } from "@/lib/engine/types";

async function tellCustomer(ctx: Context, p: ProofInfo) {
  if (!p.customerWaId) return;
  const convo = await ctx.repo.conversationFor(ctx.business.id, p.customerWaId);
  const msg = proofDecisionMessage(p, ctx.business.name, convo.lastInboundAt, ctx.now, simulatorEnabled(), curOf(ctx));
  if (msg) await ctx.sendTo(p.customerWaId, msg);
}

export async function handleProofButton(ctx: Context, id: string): Promise<boolean> {
  if (!id.startsWith("pop:") || ctx.party.kind !== "staff") return false;
  const [, action, proofId] = id.split(":");
  const user = ctx.party.user;
  if (user.role !== "owner" && user.role !== "manager") {
    await ctx.reply({ type: "text", text: "Only an owner or manager can confirm payments." });
    return true;
  }
  const p = await ctx.repo.paymentProofById(ctx.business.id, proofId);
  if (!p) {
    await ctx.reply({ type: "text", text: "That payment can't be found any more." });
    return true;
  }
  if (p.status !== "pending") {
    await ctx.reply({ type: "text", text: `That payment from ${p.customerName} has already been ${p.status}.` });
    return true;
  }
  if (action === "ok") {
    if (!oneTap(p)) {
      await ctx.reply({ type: "text", text: "Open *Payments to check* in the dashboard to enter the amount and what it's for." });
      return true;
    }
    let done: ProofInfo;
    try {
      done = await ctx.repo.confirmPaymentProof(p.id, user.id, { amount: p.amount!, method: p.method!, kind: p.kind!, targetId: p.targetId });
    } catch (err) {
      await ctx.reply({ type: "text", text: `⚠️ Couldn't record it: ${err instanceof Error ? err.message : "error"}. Use *Payments to check* in the dashboard.` });
      return true;
    }
    await ctx.reply({ type: "text", text: `✅ Recorded ${formatMoney(done.confirmedAmount!, curOf(ctx))} ${methodName(p.method!, countryOf(ctx))} from ${p.customerName}${done.targetLabel ? ` for ${done.targetLabel}` : ""}. ${p.customerName.split(" ")[0]} has been told.` });
    await tellCustomer(ctx, done);
  } else if (action === "no") {
    const done = await ctx.repo.rejectPaymentProof(p.id, user.id, "not received");
    await ctx.reply({ type: "text", text: `❌ Marked not received. ${p.customerName.split(" ")[0]} has been asked to check the payment.` });
    await tellCustomer(ctx, done);
  }
  return true;
}
