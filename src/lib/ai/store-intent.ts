import { z } from "zod";
import { AiUnavailableError, type LlmProvider } from "./provider";
import { COUNTRIES, type Country } from "@/lib/countries";

/**
 * What the AI returns for a CUSTOMER message. Like the back office, it only extracts:
 * products, prices and stock always come from the database, and replies are built from it.
 */

export const STORE_INTENTS = [
  "greeting", // hi, dumela, good morning
  "browse", // "what do you sell", "show me your products"
  "product_question", // "do you have cement?", "price of IBR"
  "add_to_cart", // "I want 10 bags cement", "add 2 rebar"
  "remove_from_cart", // "remove the sand", "I don't want the paint"
  "view_cart", // "what's in my cart", "my order so far"
  "checkout", // "that's all", "I want to order", "deliver it"
  "order_status", // "where is my order", "is it ready?"
  "reorder", // "same as last time", "repeat my last order"
  "my_account", // "how much do I owe", "my balance", "my invoices"
  "request_quote", // "can I get a quotation", "quote me for…"
  "talk_to_human", // "let me talk to someone", "call me"
  "thanks", // "thank you", "ke a leboga"
  "unclear",
] as const;

export const storeInterpretationSchema = z.object({
  intent: z.enum(STORE_INTENTS),
  items: z.array(z.object({ product: z.string(), qty: z.number().nullable() })),
  fulfilment: z.enum(["delivery", "collection"]).nullable(),
  place: z.string().nullable(), // area or address mentioned for delivery
  reply: z.string().nullable(), // only for unclear: a short clarifying question
  language: z.enum(["en", "tn"]),
});

export type StoreInterpretation = z.infer<typeof storeInterpretationSchema>;

const nullable = (schema: Record<string, unknown>) => ({ anyOf: [schema, { type: "null" }] });

export const storeInterpretationJsonSchema = {
  type: "object",
  additionalProperties: false,
  required: ["intent", "items", "fulfilment", "place", "reply", "language"],
  properties: {
    intent: { type: "string", enum: [...STORE_INTENTS] },
    items: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["product", "qty"],
        properties: { product: { type: "string" }, qty: nullable({ type: "number" }) },
      },
    },
    fulfilment: nullable({ type: "string", enum: ["delivery", "collection"] }),
    place: nullable({ type: "string" }),
    reply: nullable({ type: "string" }),
    language: { type: "string", enum: ["en", "tn"] },
  },
} as const;

export const STORE_INSTRUCTIONS = `You read WhatsApp messages that CUSTOMERS send to a shop in Africa (the country is in the shop details), and turn each into one structured action for the shop's ordering assistant. You never quote prices, stock or delivery fees yourself: the shop's database supplies those.

Customers write informally, in English, a local language (Setswana, Sesotho, siSwati, Swahili, Chichewa...) or a mix, with abbreviations and typos ("cem", "12mm", "bgs", "pls"). Numbers may be words ("ten", "lesome" = 10).

Intents:
- greeting: hello / dumela with nothing else.
- browse: wants to see what the shop sells, or a category ("what roofing do you have").
- product_question: asks whether something is available or what it costs, without clearly ordering it.
- add_to_cart: wants to buy/order specific products ("I need 30 bags cement", "add 2 more", "ke batla…").
- remove_from_cart: wants something taken out of their order.
- view_cart: wants to see what they have chosen so far.
- checkout: finished choosing and wants to place the order, or says how they want it ("deliver to Tlokweng", "I'll collect").
- order_status: asks about an order they already placed.
- reorder: wants the same items as their last order again ("same as last time", "repeat my order", "the usual").
- my_account: asks what they owe, their balance, or invoices.
- request_quote: wants a formal quotation.
- talk_to_human: wants a person, a call, or is upset/complaining.
- thanks: says thank you / goodbye.
- unclear: you cannot tell; put a short clarifying question in "reply" in their language.

Fields: items (each product as the shop catalogue names it if clear, else their words; qty or null), fulfilment ("delivery"/"collection" if they said), place (area or address for delivery, as written), reply (only for unclear), language ("tn" if mostly Setswana, else "en").
Use the recent conversation for follow-ups ("make it 20", "the 42.5 one", "yes deliver").`;

export async function interpretStore(
  provider: LlmProvider,
  input: { shopName: string; country?: Country; catalogue: { name: string; unit: string }[]; history: { from: "customer" | "shop"; text: string }[]; message: string },
): Promise<StoreInterpretation> {
  const catalogue = input.catalogue.slice(0, 400).map((p) => `- ${p.name} (${p.unit})`).join("\n");
  const history = input.history.length ? input.history.map((h) => `${h.from === "customer" ? "Customer" : "Shop"}: ${h.text}`).join("\n") : "(none)";
  const raw = await provider.json({
    instructions: STORE_INSTRUCTIONS,
    shopContext: `Shop: ${input.shopName}\nCountry: ${(input.country ?? COUNTRIES.BW).name}\nProduct catalogue:\n${catalogue || "(no products yet)"}`,
    input: `Recent conversation:\n${history}\n\nNew message from customer:\n${input.message}`,
    schemaName: "store_interpretation",
    schema: storeInterpretationJsonSchema as unknown as Record<string, unknown>,
  });
  const parsed = storeInterpretationSchema.safeParse(raw);
  if (!parsed.success) throw new AiUnavailableError(`Store interpretation failed validation: ${parsed.error.message}`, "invalid");
  return parsed.data;
}
