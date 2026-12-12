import { z } from "zod";
import { AiUnavailableError, type LlmProvider } from "./provider";
import { COUNTRIES, methodName, type Country } from "@/lib/countries";

/**
 * Reads a screenshot or photo a customer sent as proof of payment: a mobile money (Orange Money,
 * M-Pesa, MTN MoMo, EcoCash...) message, a banking app confirmation, a deposit slip. The AI only extracts what's shown; matching
 * and the fraud checks are done in code (src/lib/payments/proof-match.ts), and a person confirms
 * before any money is recorded.
 */

export const PROOF_CHANNELS = [
  "orange_money", "myzaka", "smega", "mpesa", "mtn_momo", "airtel_money", "ecocash", "ewallet", "mobile_money",
  "bank_transfer", "cash_deposit", "card", "other",
] as const;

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

/** Banks people pay from, for the prompt. */
const BANKS: Record<string, string> = {
  BW: "FNB, Absa, Stanbic, First Capital, BBS",
  NA: "FNB, Bank Windhoek, Standard Bank, Nedbank",
  ZA: "FNB, Capitec, Standard Bank, Absa, Nedbank",
  ZM: "Zanaco, Stanbic, FNB, Absa",
  ZW: "CBZ, Stanbic, FBC, Steward Bank",
  LS: "Standard Lesotho Bank, FNB, Nedbank",
  SZ: "FNB, Standard Bank, Nedbank, Eswatini Bank",
  KE: "Equity, KCB, Co-op Bank, NCBA",
  MW: "National Bank, Standard Bank, FDH, NBS",
};

/** The instructions for a business in this country (mobile money brands, banks, currency). */
export function proofInstructions(c: Country = COUNTRIES.BW): string {
  const wallets = c.mobileMoney.filter((m) => m !== "mobile_money" || c.methodNames?.mobile_money).map((m) => `${methodName(m, c)} (${m})`);
  return `You read photos and screenshots that customers of a small business in ${c.name} send as proof that they paid: ${wallets.join(", ")} messages and app screens, banking app confirmations (${BANKS[c.code] ?? "any bank"}...), deposit slips. Read only what is shown; never guess.

- is_payment_proof: true only if it shows a payment or transfer of money. False for anything else (a product photo, a chat, an invoice or quotation that hasn't been paid, an account balance screen).
- successful: false if it says failed, declined, pending, insufficient funds or cancelled; true if it says successful, completed, sent or confirmed; null if it doesn't say.
- amount: the amount paid or sent, as a number in the currency shown (e.g. 350.00). Not the balance, not fees, not the amount before fees. Null if not readable.
- currency: as shown (${c.currency.code}, ${c.currency.symbol}, ${c.currency.name}, ZAR, USD...), or null.
- channel: one of ${PROOF_CHANNELS.filter((x) => x !== "bank_transfer" && x !== "cash_deposit" && x !== "card" && x !== "other").join(", ")} for mobile money (mobile_money for any other wallet), bank_transfer (EFT, instant payment, banking app), cash_deposit (deposit slip, ATM deposit), card, or other.
- reference: the transaction ID / reference number exactly as shown (e.g. "CI251212.1530.A12345", "FT2534612345", "SLK4H7Q2XB"), or null.
- date: the date of the payment as YYYY-MM-DD, or null. ${c.name} writes dates day-first (03/11/2026 = 3 November 2026).
- paid_to: who received the money, as shown: name and/or number or account (e.g. "NEO MOLEFE ${c.examplePhone}", "Demo Hardware FNB ...4567"), or null.
- payer: who sent it, as shown, or null.`;
}

export const PROOF_INSTRUCTIONS = proofInstructions();

export async function readPaymentProof(
  provider: LlmProvider,
  input: { shopName: string; image: { data: Buffer; mimeType: string }; caption: string | null; today: string; country?: Country },
): Promise<ProofReading> {
  if (!provider.readsImages) throw new AiUnavailableError("This AI provider can't read photos", "error");
  const raw = await provider.json({
    instructions: proofInstructions(input.country),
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
