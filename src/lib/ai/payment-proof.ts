import { z } from "zod";
import { AiUnavailableError, type LlmProvider } from "./provider";

/**
 * Reads a screenshot or photo a customer sent as proof of payment: an Orange Money / MyZaka / Smega
 * message, a banking app confirmation, a deposit slip. The AI only extracts what's shown; matching
 * and the fraud checks are done in code (src/lib/payments/proof-match.ts), and a person confirms
 * before any money is recorded.
 */

export const PROOF_CHANNELS = ["orange_money", "myzaka", "smega", "bank_transfer", "cash_deposit", "card", "other"] as const;

export const proofSchema = z.object({
  is_payment_proof: z.boolean(),
  successful: z.boolean().nullable(),
  amount: z.number().nullable(),
  currency: z.string().nullable(),
  channel: z.enum(PROOF_CHANNELS).nullable(),
  reference: z.string().nullable(),
  date: z.string().nullable(),
  paid_to: z.string().nullable(),
  payer: z.string().nullable(),
});

export type ProofReading = z.infer<typeof proofSchema>;

const nullable = (schema: Record<string, unknown>) => ({ anyOf: [schema, { type: "null" }] });

export const proofJsonSchema = {
  type: "object",
  additionalProperties: false,
  required: ["is_payment_proof", "successful", "amount", "currency", "channel", "reference", "date", "paid_to", "payer"],
  properties: {
    is_payment_proof: { type: "boolean" },
    successful: nullable({ type: "boolean" }),
    amount: nullable({ type: "number" }),
    currency: nullable({ type: "string" }),
    channel: nullable({ type: "string", enum: [...PROOF_CHANNELS] }),
    reference: nullable({ type: "string" }),
    date: nullable({ type: "string" }),
    paid_to: nullable({ type: "string" }),
    payer: nullable({ type: "string" }),
  },
} as const;

export const PROOF_INSTRUCTIONS = `You read photos and screenshots that customers of a small business in Botswana send as proof that they paid: Orange Money, MyZaka (Mascom) or Smega (BTC) messages and app screens, banking app confirmations (FNB, Absa, Stanbic, First Capital, BBS...), deposit slips. Read only what is shown; never guess.

- is_payment_proof: true only if it shows a payment or transfer of money. False for anything else (a product photo, a chat, an invoice or quotation that hasn't been paid, an account balance screen).
- successful: false if it says failed, declined, pending, insufficient funds or cancelled; true if it says successful, completed, sent or confirmed; null if it doesn't say.
- amount: the amount paid or sent, as a number in the currency shown (e.g. 350.00). Not the balance, not fees, not the amount before fees. Null if not readable.
- currency: as shown (BWP, P, Pula, ZAR...), or null.
- channel: orange_money, myzaka, smega, bank_transfer (EFT, instant payment, banking app), cash_deposit (deposit slip, ATM deposit), card, or other.
- reference: the transaction ID / reference number exactly as shown (e.g. "CI251212.1530.A12345", "FT2534612345"), or null.
- date: the date of the payment as YYYY-MM-DD, or null. Botswana writes dates day-first (03/11/2026 = 3 November 2026).
- paid_to: who received the money, as shown: name and/or number or account (e.g. "NEO MOLEFE 71234567", "Demo Hardware FNB ...4567"), or null.
- payer: who sent it, as shown, or null.`;

export async function readPaymentProof(
  provider: LlmProvider,
  input: { shopName: string; image: { data: Buffer; mimeType: string }; caption: string | null; today: string },
): Promise<ProofReading> {
  if (!provider.readsImages) throw new AiUnavailableError("This AI provider can't read photos", "error");
  const raw = await provider.json({
    instructions: PROOF_INSTRUCTIONS,
    shopContext: `Business: ${input.shopName}. Today is ${input.today}.`,
    input: input.caption ? `Caption from the customer: ${input.caption}` : "No caption.",
    schemaName: "payment_proof",
    schema: proofJsonSchema as unknown as Record<string, unknown>,
    image: input.image,
  });
  const parsed = proofSchema.safeParse(raw);
  if (!parsed.success) throw new AiUnavailableError(`Payment proof reading failed validation: ${parsed.error.message}`, "invalid");
  return parsed.data;
}
