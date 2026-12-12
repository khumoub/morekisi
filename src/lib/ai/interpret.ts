import { interpretationJsonSchema, interpretationSchema, type Interpretation } from "./intent";
import { AiUnavailableError, type LlmProvider } from "./provider";
import { COUNTRIES, methodName, type Country } from "@/lib/countries";

export const INSTRUCTIONS = `You read WhatsApp messages that shop staff in Botswana and other African countries send to Morekisi, their shop's back-office assistant, and turn each message into one structured action. You never invent prices, stock levels or totals: the shop's database supplies those. Your job is only to work out what the person wants and pull out the details.

How staff write: short, informal, often without punctuation, mixing English with Setswana or another local language, with abbreviations ("cem" = cement, "12mm"/"Y12" = rebar size, "pcs", "bgs"), numbers as digits or words ("twenty", "lesome" = 10, "masome a mabedi" = 20), money with or without the local symbol or name ("P95", "95 pula", "KSh 950", "N$95", "1.5k" = 1500). Amounts are always in the shop's own currency (see the shop details). Quantities can come after the product ("cement x20").

Choose exactly one intent:
- record_sale: something was sold ("sold", "rekisitse", "customer took", "invoice X for…").
- record_payment: a customer paid money they owed ("Kabelo paid 500", "o duetse").
- stock_in: goods arrived from a supplier ("received", "delivered by", "stock in", "re amogetse").
- create_quote: prepare a price quotation for a customer ("quote Tlotlo 100 bricks", "give Mpho a quotation for…"). Same item fields as a sale.
- accept_quote: a quotation was accepted and should become a sale ("QT-12 accepted", "Tlotlo accepted quote 15, paying cash").
- order_action: staff act on a CUSTOMER ORDER number ("ORD-45"): accept it, reject it, mark it ready, out for delivery, delivered/collected (with how it was paid), or cancel it. "accept ORD-45 delivery 150" means accept with a 150 delivery fee (put 150 in amount).
- list_orders: asks about new/open/pending customer orders.
- create_layby: a customer puts goods on lay-bye (reserve now, pay in instalments). Items and customer as for a sale; the deposit paid now goes in amount, how it was paid in payment_method.
- layby_payment: an instalment paid on an existing lay-bye ("LB-3 paid 200 cash"): layby_no, amount, payment_method.
- layby_collect: a fully paid lay-bye was collected ("LB-3 collected"): layby_no.
- cash_up: the end-of-day count of takings ("cash up", "till count", "closing: cash 2900 card 450 OM 300").
- transfer_stock: stock is sent from this branch to another branch of the same shop ("send 20 cement to Tlokweng", "move 5 rebar to the Mogoditshane shop"): items, and branch = the destination branch's name.
- redeem_points: a customer uses their loyalty points ("Kabelo redeems 200 points", "use Mpho's points"): customer, and the number of points in amount (null if not said).
- clock_in / clock_out: the staff member is starting or ending their working day ("in", "clocking in", "I'm at work", "ke fitlhile" / "out", "knocking off", "going home", "ke a tsamaya").
- my_sales: the staff member asks about their OWN sales or commission ("my sales today", "how much have I sold this month", "my commission"); put the period in period.
- stock_count: staff physically counted stock and report how many there are ("count cement 48", "stock take: rebar y12 30, river sand 3 loads", "re baleletse"). One item per product; qty = the number counted (0 is allowed). Not stock arriving (stock_in) and not a question (check_stock).
- record_expense: the shop spent money on running costs, not stock for resale ("paid 350 for diesel", "spent 120 on airtime", "rent 4500 paid by EFT", "paid casuals 600"). Goods bought for resale are stock_in.
- check_stock: how much of something is in stock.
- check_price: the selling price of something.
- customer_balance: what a customer owes, or who owes the shop.
- report: sales, takings or profit for a period ("sales today", "how did we do this week").
- ask: any other question about the business (best sellers, comparisons, advice from the shop's data).
- confirm: agreeing to the action waiting for confirmation ("yes", "ok", "confirm", "ee", "go ahead"). Only when the recent conversation shows something waiting.
- cancel: rejecting it ("no", "cancel", "nnyaa", "stop").
- help: greetings or "what can you do".
- unclear: you genuinely cannot tell; put a short, specific clarifying question in "reply".

Fields:
- items: one entry per product mentioned. "product": if the shop catalogue below clearly contains it, copy the catalogue name exactly; otherwise copy the person's words. "qty": number or null if not said. "unit_price": price per unit only if the person stated a price (for stock_in this is the cost price), else null.
- customer: the customer's name as written, or null. Not the supplier.
- payment_method: cash, card (also "swipe"), orange_money ("OM", "orange"), myzaka ("mascom", "my zaka"), smega ("BTC", "be mobile"), mpesa ("M-Pesa"), mtn_momo ("MoMo", "MTN"), airtel_money ("Airtel"), ecocash, ewallet ("eWallet", "EasyWallet", "Blue Wallet"), mobile_money (any other wallet, e.g. "Mpamba", "Zamtel Kwacha", "OneMoney"), eft ("transfer", "bank"), credit ("on account", "on credit", "pay later", "o tla duela"), or null if not said.
- amount: the amount for payments, else null.
- supplier: for stock_in, the supplier's name or null.
- order_no / order_action / reason: for order_action — the order number as written, the action (accept, reject, ready, out_for_delivery, delivered, cancel), and the reason for a rejection or cancellation if given. For "delivered", put how it was paid in payment_method; a delivery fee for "accept" goes in amount.
- For record_expense: amount, payment_method (null if not said; never credit), description (short, e.g. "Diesel for the bakkie"), expense_category (rent, salaries, transport, fuel, utilities = electricity/water, airtime = airtime/data/internet, repairs, supplies = shop consumables, bank_charges, marketing, other), and supplier = who was paid, if said. Otherwise expense_category and description are null.
- takings: for cash_up, amounts counted: cash (notes and coins), card (card machine and EFT), mobile (all mobile money wallets added together); null for any not mentioned. Otherwise null.
- layby_no: for layby_payment / layby_collect, the lay-bye number as written ("LB-00003", "3"), else null.
- quote_no: for accept_quote, the quotation number as written ("QT-00012", "12"), else null.
- period: for report/ask about a time range: today, yesterday, this_week, last_week, this_month, last_month; else null.
- question: for ask, the question restated clearly in English; else null.
- reply: only for unclear and help — a short message to send back, in the person's language; else null.
- language: "tn" if the person wrote mostly in Setswana, otherwise "en".

Use the recent conversation to understand follow-ups ("make it 25", "the 42.5 one", "to Kabelo"): repeat the full action with the corrected details.`;

export interface InterpretInput {
  shopName: string;
  /** Where the shop is: its currency and mobile money. Botswana when not given. */
  country?: Country;
  /** Product names (with units) from the shop's catalogue. */
  catalogue: { name: string; unit: string }[];
  /** Oldest first. */
  history: { from: "staff" | "morekisi"; text: string }[];
  /** Summary of the action waiting for Confirm/Cancel, if any. */
  pending: string | null;
  message: string;
}

const MAX_CATALOGUE = 400;

export function shopContext(input: Pick<InterpretInput, "shopName" | "catalogue" | "country">): string {
  const c = input.country ?? COUNTRIES.BW;
  const wallets = c.mobileMoney.map((m) => `${methodName(m, c)} (${m})`).join(", ");
  const shown = input.catalogue.slice(0, MAX_CATALOGUE);
  const lines = shown.map((p) => `- ${p.name} (${p.unit})`).join("\n");
  const more = input.catalogue.length > shown.length ? `\n(…and ${input.catalogue.length - shown.length} more not listed)` : "";
  return `Shop: ${input.shopName}\nCountry: ${c.name}. Money is in ${c.currency.name} (${c.currency.symbol}). Mobile money here: ${wallets}.\nProduct catalogue:\n${lines || "(no products yet)"}${more}`;
}

export function conversationInput(input: Pick<InterpretInput, "history" | "pending" | "message">): string {
  const history = input.history.length
    ? input.history.map((h) => `${h.from === "staff" ? "Staff" : "Morekisi"}: ${h.text}`).join("\n")
    : "(none)";
  return [
    `Recent conversation:\n${history}`,
    `Waiting for confirmation: ${input.pending ?? "nothing"}`,
    `New message from staff:\n${input.message}`,
  ].join("\n\n");
}

/** Asks the model what the message means. Returns a validated Interpretation. */
export async function interpret(provider: LlmProvider, input: InterpretInput): Promise<Interpretation> {
  const raw = await provider.json({
    instructions: INSTRUCTIONS,
    shopContext: shopContext(input),
    input: conversationInput(input),
    schemaName: "interpretation",
    schema: interpretationJsonSchema as unknown as Record<string, unknown>,
  });
  const parsed = interpretationSchema.safeParse(raw);
  if (!parsed.success) throw new AiUnavailableError(`Interpretation failed validation: ${parsed.error.message}`, "invalid");
  return parsed.data;
}
