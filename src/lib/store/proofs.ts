/**
 * A customer sends a picture. If it's a proof of payment (a screenshot of an Orange Money / MyZaka /
 * Smega message or a bank transfer), it's saved, read (when the shop has AI), matched to what the
 * customer owes and checked for warning signs, and the owners/managers are asked to confirm it.
 * No money is recorded until a person confirms (src/lib/office/proofs.ts or the dashboard).
 */
import { createHash } from "node:crypto";
import { readPaymentProof, type ProofReading } from "@/lib/ai/payment-proof";
import { AiUnavailableError } from "@/lib/ai/provider";
import { alertStaff } from "@/lib/engine/alerts";
import { localDate } from "@/lib/bookings/slots";
import { NO_FACTS, matchTarget, proofFacts, proofWarnings } from "@/lib/payments/proof-match";
import { proofAlert, proofReceivedText } from "@/lib/payments/proof-messages";
import type { Context, Customer } from "@/lib/engine/types";
import { countryOf, curOf } from "@/lib/engine/currency";

const PAY_WORDS = /\b(paid|pay|payment|pop|proof|sent|send|transfer(red)?|deposit(ed)?|eft|orange\s*money|myzaka|smega|ewallet|e-wallet)\b/i;

export async function handleCustomerImage(ctx: Context, customer: Customer, mediaId: string, caption: string | null): Promise<void> {
  const image = ctx.downloadMedia ? await ctx.downloadMedia(mediaId).catch(() => null) : null;
  if (!image) {
    await ctx.reply({ type: "text", text: "📸 Sorry, I couldn't open that picture. Please send it again." });
    return;
  }
  const settings = await ctx.repo.proofSettings(ctx.business.id);
  const today = localDate(ctx.now, settings.timezone);
  const targets = await ctx.repo.paymentTargets(customer.id);

  let reading: ProofReading | null = null;
  if (ctx.ai?.readsImages) {
    try {
      reading = await readPaymentProof(ctx.ai, { shopName: ctx.business.name, image, caption, today, country: countryOf(ctx) });
    } catch (err) {
      console.error("payment proof reading failed", err instanceof AiUnavailableError ? err.reason : err);
    }
  }
  const saysPaid = PAY_WORDS.test(caption ?? "");
  // With AI we trust its reading (or the customer saying it's a payment); without, a picture from
  // someone who owes us something is most likely a proof of payment.
  const isProof = reading ? reading.is_payment_proof || saysPaid : saysPaid || targets.length > 0;
  if (!isProof) {
    await ctx.reply({ type: "text", text: "Thanks for the picture 🙏 Someone from our team will have a look and get back to you." });
    return;
  }

  const sha256 = createHash("sha256").update(image.data).digest("hex");
  const receiptId = await ctx.repo.saveReceipt(ctx.business.id, null, image.data, image.mimeType);
  const facts = reading ? proofFacts(reading, curOf(ctx)) : null;
  const target = matchTarget(targets, facts?.amount ?? null, `${caption ?? ""} ${facts?.reference ?? ""}`);
  const earlier = await ctx.repo.earlierProofs(ctx.business.id, facts?.reference ?? null, sha256);
  const warnings = [
    ...(reading ? [] : ["Not read automatically: look at the picture for the amount and reference."]),
    ...(reading && !reading.is_payment_proof ? ["This doesn't look like a payment confirmation."] : []),
    ...proofWarnings({ facts: facts ?? NO_FACTS, target, today, paymentDetails: settings.paymentDetails, shopNames: settings.names, currency: curOf(ctx), ...earlier }).filter(
      (w) => reading || !w.startsWith("The amount couldn't"),
    ),
  ];
  const proof = await ctx.repo.createPaymentProof({ businessId: ctx.business.id, customerId: customer.id, receiptId, sha256, caption, facts, target, warnings });

  await ctx.reply({ type: "text", text: proofReceivedText(proof, curOf(ctx)) });
  const alert = proofAlert(proof, countryOf(ctx));
  await alertStaff(ctx, { roles: ["owner", "manager"], text: alert.text, buttons: alert.buttons });
}
