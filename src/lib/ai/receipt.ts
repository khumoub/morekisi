import { z } from "zod";
import { EXPENSE_CATEGORIES } from "@/lib/expenses";
import { AiUnavailableError, type LlmProvider } from "./provider";
import { COUNTRIES, type Country } from "@/lib/countries";

/**
 * Reads a photo of a till slip / receipt / invoice a staff member sent, for an expense.
 * Like everything else, the AI only extracts: staff see a summary and confirm before it's saved.
 */

export const receiptSchema = z.object({
  is_receipt: z.boolean(),
  merchant: z.string().nullable(),
  date: z.string().nullable(), // YYYY-MM-DD
  total: z.number().nullable(), // main currency unit, amount paid incl. VAT
  vat: z.number().nullable(), // main currency unit, VAT shown on the slip
  category: z.enum(EXPENSE_CATEGORIES).nullable(),
  description: z.string().nullable(),
});

export type ReceiptReading = z.infer<typeof receiptSchema>;

const nullable = (schema: Record<string, unknown>) => ({ anyOf: [schema, { type: "null" }] });

export const receiptJsonSchema = {
  type: "object",
  additionalProperties: false,
  required: ["is_receipt", "merchant", "date", "total", "vat", "category", "description"],
  properties: {
    is_receipt: { type: "boolean" },
    merchant: nullable({ type: "string" }),
    date: nullable({ type: "string" }),
    total: nullable({ type: "number" }),
    vat: nullable({ type: "number" }),
    category: nullable({ type: "string", enum: [...EXPENSE_CATEGORIES] }),
    description: nullable({ type: "string" }),
  },
} as const;

export const RECEIPT_INSTRUCTIONS = `You read photos that staff of a small shop in Africa send to record a business expense: till slips, fuel slips, invoices, handwritten cash receipts. Read only what is printed or written; never guess numbers.

- is_receipt: false if the photo is not a receipt or invoice (a product, a person, a screenshot of a chat…).
- merchant: who was paid, as printed (e.g. "Engen Tlokweng", "BPC", "Shoprite"), or null.
- date: the transaction date as YYYY-MM-DD, or null if not readable. Dates are written day-first (03/11/2026 = 3 November 2026).
- total: the final amount paid, in the currency printed, including VAT. Not the subtotal, not the change given, not the amount tendered. Null if not readable.
- vat: the VAT amount shown on the slip, or null if none is shown.
- category: rent, salaries, transport, fuel, utilities (electricity, water), airtime (airtime, data, internet), repairs, supplies (shop consumables: cleaning, stationery, packaging), bank_charges, marketing, or other.
- description: a few words saying what was bought ("Diesel 45 L", "Prepaid electricity", "Cleaning materials"). Use the staff member's caption if they wrote one.`;

/** Country facts the reader needs: the currency and the usual VAT rate. */
export function receiptCountry(c: Country): string {
  return `Country: ${c.name}. Currency: ${c.currency.name} (${c.currency.code} / ${c.currency.symbol}). The standard VAT rate is ${c.vatBp / 100}%.`;
}

export async function readReceipt(
  provider: LlmProvider,
  input: { shopName: string; image: { data: Buffer; mimeType: string }; caption: string | null; country?: Country },
): Promise<ReceiptReading> {
  if (!provider.readsImages) throw new AiUnavailableError("This AI provider can't read photos", "error");
  const raw = await provider.json({
    instructions: RECEIPT_INSTRUCTIONS,
    shopContext: `Shop: ${input.shopName}. ${receiptCountry(input.country ?? COUNTRIES.BW)}`,
    input: input.caption ? `Caption from staff: ${input.caption}` : "No caption.",
    schemaName: "receipt",
    schema: receiptJsonSchema as unknown as Record<string, unknown>,
    image: input.image,
  });
  const parsed = receiptSchema.safeParse(raw);
  if (!parsed.success) throw new AiUnavailableError(`Receipt reading failed validation: ${parsed.error.message}`, "invalid");
  return parsed.data;
}
