import { z } from "zod";
import { EXPENSE_CATEGORIES } from "@/lib/expenses";

/**
 * What the AI returns for a back-office message. It only *extracts* — product and customer
 * names are resolved against the database afterwards, and all prices/totals come from there.
 *
 * The JSON schema below is written by hand (not generated) so it works with both providers'
 * strict structured-output modes: every property required, optional values as `anyOf [T, null]`,
 * `additionalProperties: false` everywhere, no numeric/string constraints.
 */

export const INTENTS = [
  "record_sale", // "sold 20 cement to Kabelo on credit"
  "record_payment", // "Kabelo paid P500 Orange Money"
  "stock_in", // "received 200 cement from Builders Depot at P78"
  "create_quote", // "quote Tlotlo 100 bricks"
  "accept_quote", // "QT-00012 accepted, cash" — turn a quotation into a sale
  "order_action", // "accept ORD-45", "ORD-45 out for delivery", "ORD-45 delivered, paid cash"
  "list_orders", // "any new orders?", "open orders"
  "cash_up", // "cash up: cash 2900, card 450, orange money 300"
  "create_layby", // "layby for Kabelo: 2 paint, deposit 500 cash"
  "layby_payment", // "LB-00003 paid 200 orange money"
  "layby_collect", // "LB-00003 collected"
  "transfer_stock", // "send 20 cement to Tlokweng" — move stock to another branch
  "redeem_points", // "Kabelo redeems 200 points" — loyalty points become account credit
  "clock_in", // "in", "clocking in", "ke fitlhile"
  "clock_out", // "out", "knocking off", "ke a tsamaya"
  "my_sales", // "my sales this month", "how much commission do I have"
  "stock_count", // "count: cement 48, rebar y12 30" — what is physically on the shelf
  "record_expense", // "paid 350 for diesel", "rent 4500 eft to Mr Dintwe"
  "check_stock", // "how much rebar do we have"
  "check_price", // "price of 6m IBR sheet"
  "customer_balance", // "who owes us", "Kabelo balance"
  "report", // "sales today", "profit this week"
  "ask", // any other question about the business
  "confirm", // "yes", "ok", "ee" — answering a pending confirmation
  "cancel", // "no", "cancel", "nnyaa"
  "help", // greetings, "what can you do"
  "unclear", // can't tell — `reply` holds a clarifying question
] as const;

export const PAYMENT_METHODS = ["cash", "card", "orange_money", "myzaka", "smega", "mpesa", "mtn_momo", "airtel_money", "ecocash", "ewallet", "mobile_money", "eft", "credit"] as const;
export const ORDER_ACTIONS = ["accept", "reject", "ready", "out_for_delivery", "delivered", "cancel"] as const;
export const PERIODS = ["today", "yesterday", "this_week", "last_week", "this_month", "last_month"] as const;

export const lineSchema = z.object({
  product: z.string(), // exact catalogue name if confident, else the words used
  qty: z.number().nullable(),
  unit_price: z.number().nullable(), // main currency unit, only if the person said a price
});

export const interpretationSchema = z.object({
  intent: z.enum(INTENTS),
  items: z.array(lineSchema),
  customer: z.string().nullable(),
  payment_method: z.enum(PAYMENT_METHODS).nullable(),
  amount: z.number().nullable(), // main currency unit, for payments
  supplier: z.string().nullable(),
  period: z.enum(PERIODS).nullable(),
  quote_no: z.string().nullable(), // for accept_quote: "QT-00012"
  order_no: z.string().nullable(), // for order_action: "ORD-00045"
  layby_no: z.string().nullable(), // for layby_payment / layby_collect: "LB-00003"
  order_action: z.enum(ORDER_ACTIONS).nullable(),
  reason: z.string().nullable(), // for order_action reject/cancel
  expense_category: z.enum(EXPENSE_CATEGORIES).nullable(), // for record_expense
  description: z.string().nullable(), // for record_expense: what the money was for
  branch: z.string().nullable(), // for transfer_stock: the branch the stock goes to
  takings: z.object({ cash: z.number().nullable(), card: z.number().nullable(), mobile: z.number().nullable() }).nullable(), // cash_up, main currency unit
  question: z.string().nullable(), // for "ask": the question restated clearly
  reply: z.string().nullable(), // for "unclear"/"help": what to say back
  language: z.enum(["en", "tn"]), // reply in English or Setswana
});

export type Interpretation = z.infer<typeof interpretationSchema>;
export type Intent = Interpretation["intent"];

const nullable = (schema: Record<string, unknown>) => ({ anyOf: [schema, { type: "null" }] });

export const interpretationJsonSchema = {
  type: "object",
  additionalProperties: false,
  required: ["intent", "items", "customer", "payment_method", "amount", "supplier", "period", "quote_no", "order_no", "layby_no", "order_action", "reason", "expense_category", "description", "branch", "takings", "question", "reply", "language"],
  properties: {
    intent: { type: "string", enum: [...INTENTS] },
    items: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["product", "qty", "unit_price"],
        properties: {
          product: { type: "string" },
          qty: nullable({ type: "number" }),
          unit_price: nullable({ type: "number" }),
        },
      },
    },
    customer: nullable({ type: "string" }),
    payment_method: nullable({ type: "string", enum: [...PAYMENT_METHODS] }),
    amount: nullable({ type: "number" }),
    supplier: nullable({ type: "string" }),
    period: nullable({ type: "string", enum: [...PERIODS] }),
    quote_no: nullable({ type: "string" }),
    order_no: nullable({ type: "string" }),
    layby_no: nullable({ type: "string" }),
    order_action: nullable({ type: "string", enum: [...ORDER_ACTIONS] }),
    reason: nullable({ type: "string" }),
    expense_category: nullable({ type: "string", enum: [...EXPENSE_CATEGORIES] }),
    description: nullable({ type: "string" }),
    branch: nullable({ type: "string" }),
    takings: nullable({
      type: "object",
      additionalProperties: false,
      required: ["cash", "card", "mobile"],
      properties: { cash: nullable({ type: "number" }), card: nullable({ type: "number" }), mobile: nullable({ type: "number" }) },
    }),
    question: nullable({ type: "string" }),
    reply: nullable({ type: "string" }),
    language: { type: "string", enum: ["en", "tn"] },
  },
} as const;
