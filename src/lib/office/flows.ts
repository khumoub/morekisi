import { countryOf, curOf } from "@/lib/engine/currency";
import { notifyBackInStock } from "@/lib/store/back-in-stock";
import type { Interpretation } from "@/lib/ai/intent";
import type { Context, PaymentMethod, ProductMatch } from "@/lib/engine/types";
import { alertStaff } from "@/lib/engine/alerts";
import { clearWinner } from "@/lib/engine/matching";
import { parseMoney } from "@/lib/money";
import { CATEGORY_LABEL, guessCategory, isCategory, type ExpenseCategory } from "@/lib/expenses";
import type { ReceiptReading } from "@/lib/ai/receipt";
import { renderInvoicePdf, type InvoiceData } from "@/lib/pdf/invoice";
import { fmtQty, grandTotal, lineTotal, vatIncluded } from "./format";
import { formatMoney } from "@/lib/money";
import { AMOUNT_PREFIX, AMOUNT_SUFFIX, METHOD_WORDS, methodName, walletNames, type Currency } from "@/lib/countries";

/**
 * Write actions over WhatsApp: record_sale, record_payment, stock_in.
 *
 * draft → resolve products/customer (ask when ambiguous) → summary with Confirm/Cancel → execute.
 * The state between messages lives in pending_actions (one per staff member, expires in 15 min).
 */

interface ResolvedProduct {
  id: string;
  name: string;
  unit: string;
  price: number;
  available: number;
  /** Physically in the shop (available + set aside for orders/lay-byes). */
  onHand?: number;
  trackStock: boolean;
}

interface DraftLine {
  text: string;
  qty: number;
  /** Price the person stated (sale: selling price, stock_in: cost), in thebe. */
  unitPrice: number | null;
  product: ResolvedProduct | null;
}

interface DraftCustomer {
  text: string;
  id: string | null;
  name: string | null;
  isNew: boolean;
}

export type Draft =
  | { kind: "sale"; lines: DraftLine[]; customer: DraftCustomer | null; method: PaymentMethod; methodDefaulted: boolean; approvalReason?: string }
  | { kind: "payment"; customer: DraftCustomer | null; amount: number; method: Exclude<PaymentMethod, "credit"> }
  | { kind: "stock_in"; lines: DraftLine[]; supplier: string | null }
  /** Loyalty points → credit on the customer's account. `points` null = all they have. */
  | { kind: "redeem"; customer: DraftCustomer | null; points: number | null }
  /** Shelf count: `qty` is the number counted. Staff counts that change stock need approval. */
  | { kind: "stock_count"; lines: DraftLine[]; approvalReason?: string; approvedBy?: string; branchName?: string }
  /** Stock sent from one branch to another. Staff transfers need approval. */
  | { kind: "transfer"; lines: DraftLine[]; from: { id: string; name: string }; to: { id: string; name: string }; approvalReason?: string; approvedBy?: string }
  /** A quotation. `customer.isNew` here means "just a name" — no customer record is created. */
  | { kind: "quote"; lines: DraftLine[]; customer: DraftCustomer | null; approvalReason?: string }
  | { kind: "quote_accept"; quoteId: string; quoteNo: string; method: PaymentMethod; methodDefaulted: boolean }
  /** Reserve goods for a customer who pays in instalments; deposit paid now. */
  | { kind: "layby"; lines: DraftLine[]; customer: DraftCustomer | null; deposit: number; method: PaymentMethod }
  | { kind: "layby_pay"; laybyId: string; laybyNo: string; amount: number; method: PaymentMethod }
  | { kind: "layby_collect"; laybyId: string; laybyNo: string }
  /** End-of-day takings declared by staff (thebe), for the shop's local date. */
  | { kind: "cash_up"; date: string; cash: number; card: number; mobile: number }
  /** Running cost paid by the shop (thebe). `amount` 0 = not known yet (photo we couldn't read). */
  | {
      kind: "expense";
      date: string;
      category: ExpenseCategory;
      description: string;
      payee: string | null;
      amount: number;
      vat: number;
      method: ExpenseMethod;
      methodDefaulted: boolean;
      receiptId: string | null;
    };

type ExpenseMethod = Exclude<PaymentMethod, "credit" | "layby" | "loyalty">;

type Step =
  | { stage: "choose_product"; index: number; options: ResolvedProduct[] }
  | { stage: "add_product"; index: number; name: string; price: number }
  | { stage: "choose_customer"; options: { id: string; name: string }[] }
  | { stage: "need_customer" }
  | { stage: "need_expense_amount" }
  | { stage: "confirm"; summary: string };

export interface PendingPayload {
  draft: Draft;
  step: Step;
}

const toThebe = (pula: number | null) => (pula === null ? null : Math.round(pula * 100));
const toResolved = (m: ProductMatch): ResolvedProduct => ({
  id: m.id,
  name: m.name,
  unit: m.unit,
  price: m.price,
  available: m.available,
  onHand: m.onHand,
  trackStock: m.trackStock,
});

// ───────────────────────── Starting a draft from the AI's interpretation ─────────────────────────

export async function startDraft(ctx: Context, it: Interpretation): Promise<void> {
  if (it.intent === "transfer_stock") {
    if (ctx.party.kind !== "staff") return;
    const branches = await ctx.repo.branches(ctx.business.id);
    if (branches.length < 2) {
      await ctx.reply({ type: "text", text: "🏬 Your shop has one branch. The owner can add branches in the dashboard (Shop settings → Branches)." });
      return;
    }
    const want = it.branch?.toLowerCase().replace(/\b(branch|shop|store)\b/g, "").trim() ?? "";
    const to = want ? branches.filter((b) => b.name.toLowerCase().includes(want) || want.includes(b.name.toLowerCase())) : [];
    if (to.length !== 1) {
      await ctx.reply({
        type: "text",
        text: `${want ? `I couldn't tell which branch *${it.branch}* is.` : "Which branch should the stock go to?"} Your branches: ${branches.map((b) => `*${b.name}*`).join(", ")}.\nFor example: *send 20 cement to ${branches[1].name}*`,
      });
      return;
    }
    if (it.items.length === 0 || it.items.some((i) => i.qty === null || i.qty <= 0)) {
      await ctx.reply({ type: "text", text: `What should go to ${to[0].name}, and how many? For example: *send 20 cement to ${to[0].name}*` });
      return;
    }
    const from = await ctx.repo.staffBranch(ctx.business.id, ctx.party.user.id);
    if (from.id === to[0].id) {
      await ctx.reply({ type: "text", text: `You're at *${from.name}* already. Transfers go from your branch to another one.` });
      return;
    }
    await advance(ctx, {
      kind: "transfer",
      lines: it.items.map((i) => ({ text: i.product, qty: i.qty!, unitPrice: null, product: null })),
      from,
      to: { id: to[0].id, name: to[0].name },
    });
    return;
  }

  if (it.intent === "redeem_points") {
    const points = it.amount !== null && it.amount > 0 ? Math.floor(it.amount) : null;
    await advance(ctx, { kind: "redeem", customer: it.customer ? { text: it.customer, id: null, name: null, isNew: false } : null, points });
    return;
  }

  if (it.intent === "stock_count") {
    if (it.items.length === 0) {
      await ctx.reply({
        type: "text",
        text: "📋 Count what's on the shelves (including goods set aside for orders and lay-byes), then send the numbers in one message, for example:\n\n*count: cement 48, rebar y12 30, river sand 3*",
      });
      return;
    }
    const missing = it.items.find((i) => i.qty === null || i.qty < 0);
    if (missing) {
      await ctx.reply({ type: "text", text: `How many *${missing.product}* did you count? Please send the whole count again with numbers.` });
      return;
    }
    await advance(ctx, { kind: "stock_count", lines: it.items.map((i) => ({ text: i.product, qty: i.qty!, unitPrice: null, product: null })) });
    return;
  }

  if (it.intent === "record_sale" || it.intent === "stock_in" || it.intent === "create_quote") {
    if (it.items.length === 0) {
      await ctx.reply({ type: "text", text: "Which products? For example: *sold 20 cement and 5 rebar 12mm to Kabelo, cash*" });
      return;
    }
    const missingQty = it.items.find((i) => i.qty === null || i.qty <= 0);
    if (missingQty) {
      await ctx.reply({ type: "text", text: `How many *${missingQty.product}*? Please send the whole message again with quantities.` });
      return;
    }
    const lines: DraftLine[] = it.items.map((i) => ({ text: i.product, qty: i.qty!, unitPrice: toThebe(i.unit_price), product: null }));
    const customer = it.customer ? { text: it.customer, id: null, name: null, isNew: false } : null;
    const draft: Draft =
      it.intent === "record_sale"
        ? { kind: "sale", lines, customer, method: it.payment_method ?? "cash", methodDefaulted: it.payment_method === null }
        : it.intent === "create_quote"
          ? { kind: "quote", lines, customer }
          : { kind: "stock_in", lines, supplier: it.supplier };
    await advance(ctx, draft);
    return;
  }

  if (it.intent === "record_payment") {
    const amount = toThebe(it.amount);
    if (!amount || amount <= 0) {
      await ctx.reply({ type: "text", text: `How much was paid? For example: *Kabelo paid ${curOf(ctx).symbol}500 ${walletNames(countryOf(ctx))[0]}*` });
      return;
    }
    const method = it.payment_method && it.payment_method !== "credit" ? it.payment_method : "cash";
    await advance(ctx, {
      kind: "payment",
      amount,
      method,
      customer: it.customer ? { text: it.customer, id: null, name: null, isNew: false } : null,
    });
    return;
  }

  if (it.intent === "create_layby") {
    if (it.items.length === 0 || it.items.some((i) => !i.qty || i.qty <= 0)) {
      await ctx.reply({ type: "text", text: "Which products and how many? For example: *layby for Kabelo: 2 tins white paint, deposit 500 cash*" });
      return;
    }
    await advance(ctx, {
      kind: "layby",
      lines: it.items.map((i) => ({ text: i.product, qty: i.qty!, unitPrice: toThebe(i.unit_price), product: null })),
      customer: it.customer ? { text: it.customer, id: null, name: null, isNew: false } : null,
      deposit: toThebe(it.amount) ?? 0,
      method: it.payment_method && it.payment_method !== "credit" ? it.payment_method : "cash",
    });
    return;
  }

  if (it.intent === "layby_payment" || it.intent === "layby_collect") {
    const digits = it.layby_no?.match(/\d+/)?.[0];
    const laybyNo = digits ? `LB-${digits.padStart(5, "0")}` : null;
    const l = laybyNo ? await ctx.repo.findLayby(ctx.business.id, laybyNo) : null;
    if (!l) {
      await ctx.reply({ type: "text", text: laybyNo ? `I couldn't find lay-bye *${laybyNo}*.` : "Which lay-bye? For example: *LB-00003 paid 200 cash*" });
      return;
    }
    if (it.intent === "layby_collect") {
      if (l.status !== "paid") {
        await ctx.reply({ type: "text", text: `${l.laybyNo} isn't fully paid yet: ${formatMoney(l.total - l.paid, curOf(ctx))} still owed.` });
        return;
      }
      await advance(ctx, { kind: "layby_collect", laybyId: l.id, laybyNo: l.laybyNo });
      return;
    }
    const amount = toThebe(it.amount);
    if (!amount || amount <= 0) {
      await ctx.reply({ type: "text", text: `How much was paid on ${l.laybyNo}? For example: *${l.laybyNo} paid 200 cash*` });
      return;
    }
    if (l.status !== "open") {
      await ctx.reply({ type: "text", text: `${l.laybyNo} is ${l.status === "paid" ? "already fully paid" : l.status}.` });
      return;
    }
    if (amount > l.total - l.paid) {
      await ctx.reply({ type: "text", text: `Only ${formatMoney(l.total - l.paid, curOf(ctx))} is still owed on ${l.laybyNo}.` });
      return;
    }
    await advance(ctx, { kind: "layby_pay", laybyId: l.id, laybyNo: l.laybyNo, amount, method: it.payment_method && it.payment_method !== "credit" ? it.payment_method : "cash" });
    return;
  }

  if (it.intent === "cash_up") {
    const t = it.takings;
    if (!t || (t.cash === null && t.card === null && t.mobile === null)) {
      await ctx.reply({
        type: "text",
        text: `🧮 Count the till, then send the totals in one message, for example:\n\n*cash up: cash 2,900, card 450, ${walletNames(countryOf(ctx))[0].toLowerCase()} 300*\n\n(mobile money = ${walletNames(countryOf(ctx)).join(" + ")} together)`,
      });
      return;
    }
    const settings = await ctx.repo.shopSettings(ctx.business.id);
    await advance(ctx, {
      kind: "cash_up",
      date: localDate(ctx.now, settings.timezone),
      cash: toThebe(t.cash) ?? 0,
      card: toThebe(t.card) ?? 0,
      mobile: toThebe(t.mobile) ?? 0,
    });
    return;
  }

  if (it.intent === "record_expense") {
    const settings = await ctx.repo.shopSettings(ctx.business.id);
    const description = it.description?.trim() || it.reason?.trim() || "";
    const amount = toThebe(it.amount) ?? 0;
    if (amount <= 0 || !description) {
      await ctx.reply({
        type: "text",
        text: "💸 To record an expense, say how much and what it was for, for example:\n\n*paid 350 for diesel, cash*\n*rent 4500 eft*\n\nOr just send a photo of the receipt.",
      });
      return;
    }
    const method = it.payment_method && it.payment_method !== "credit" ? it.payment_method : null;
    await advance(ctx, {
      kind: "expense",
      date: localDate(ctx.now, settings.timezone),
      category: it.expense_category ?? guessCategory(description),
      description: capitalise(description),
      payee: it.supplier,
      amount,
      vat: 0,
      method: method ?? "cash",
      methodDefaulted: method === null,
      receiptId: null,
    });
    return;
  }

  if (it.intent === "accept_quote") {
    const quoteNo = normaliseQuoteNo(it.quote_no);
    if (!quoteNo) {
      await ctx.reply({ type: "text", text: "Which quotation? For example: *QT-00012 accepted, cash*" });
      return;
    }
    const quote = await ctx.repo.findQuote(ctx.business.id, quoteNo);
    if (!quote) {
      await ctx.reply({ type: "text", text: `I couldn't find quotation *${quoteNo}*.` });
      return;
    }
    if (quote.status === "accepted" || quote.status === "cancelled") {
      await ctx.reply({ type: "text", text: `Quotation *${quoteNo}* is already ${quote.status}.` });
      return;
    }
    await advance(ctx, {
      kind: "quote_accept",
      quoteId: quote.id,
      quoteNo,
      method: it.payment_method ?? "cash",
      methodDefaulted: it.payment_method === null,
    });
  }
}

/**
 * A receipt photo was saved. With a reading from the AI we go straight to the summary;
 * without one (no AI that reads photos, or the total wasn't readable) we ask for the amount.
 */
export async function startReceiptExpense(ctx: Context, receiptId: string, reading: ReceiptReading | null, caption: string | null): Promise<void> {
  const settings = await ctx.repo.shopSettings(ctx.business.id);
  const today = localDate(ctx.now, settings.timezone);
  const description = capitalise(caption?.trim() || reading?.description?.trim() || reading?.merchant?.trim() || "Expense");
  const amount = toThebe(reading?.total ?? null) ?? 0;
  const draft: Draft = {
    kind: "expense",
    date: receiptDate(reading?.date ?? null, today),
    category: reading?.category && isCategory(reading.category) ? reading.category : guessCategory(`${description} ${reading?.merchant ?? ""}`),
    description,
    payee: reading?.merchant?.trim() || null,
    amount: amount > 0 ? amount : 0,
    vat: Math.max(0, Math.min(toThebe(reading?.vat ?? null) ?? 0, amount)),
    method: "cash",
    methodDefaulted: true,
    receiptId,
  };
  if (draft.amount > 0) {
    await advance(ctx, draft);
    return;
  }
  await save(ctx, draft, { stage: "need_expense_amount" });
  await ctx.reply({
    type: "text",
    text: `📸 Receipt saved. ${reading ? "I couldn't read the total. " : ""}How much was it, and what for? For example: *350 diesel cash*`,
  });
}

/** A date read from a receipt, if it's plausible (not in the future, within a year); otherwise today. */
export function receiptDate(read: string | null, today: string): string {
  if (!read || !/^\d{4}-\d{2}-\d{2}$/.test(read) || Number.isNaN(Date.parse(read))) return today;
  const ageDays = (Date.parse(today) - Date.parse(read)) / 86_400_000;
  return ageDays >= 0 && ageDays <= 366 ? read : today;
}

const EXPENSE_METHODS: [RegExp, ExpenseMethod][] = METHOD_WORDS.map(([words, method]) => [new RegExp(`\\b(${words})\\b`), method]);

/** "350 diesel cash" / "P1,200 rent eft" → amount (smallest unit), description, method. */
export function parseExpenseDetails(text: string): { amount: number; description: string | null; method: ExpenseMethod | null } | null {
  const m = new RegExp(`^\\s*${AMOUNT_PREFIX}?\\s*([\\d,]+(?:\\.\\d{1,2})?)(k?)\\b\\s*${AMOUNT_SUFFIX}?[\\s,.-]*(.*)$`, "i").exec(text);
  if (!m) return null;
  const amount = Math.round(Number(m[1].replace(/,/g, "")) * (m[2] ? 1000 : 1) * 100);
  if (!(amount > 0)) return null;
  let rest = m[3].trim();
  let method: ExpenseMethod | null = null;
  for (const [re, value] of EXPENSE_METHODS) {
    if (re.test(rest.toLowerCase())) {
      method = value;
      rest = rest.replace(new RegExp(`[,\\s]*(?:paid\\s+)?(?:by\\s+|with\\s+)?${re.source}`, "i"), "").trim();
      break;
    }
  }
  rest = rest.replace(/^(for|on)\s+/i, "").replace(/[,.\s]+$/, "");
  return { amount, description: rest || null, method };
}

function capitalise(s: string) {
  return s ? s[0].toUpperCase() + s.slice(1) : s;
}

/** YYYY-MM-DD in the shop's time zone. */
export function localDate(at: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
}

/** "12", "qt12", "QT-00012" → "QT-00012" */
export function normaliseQuoteNo(raw: string | null): string | null {
  const digits = raw?.match(/\d+/)?.[0];
  return digits ? `QT-${digits.padStart(5, "0")}` : null;
}

// ───────────────────────── Resolving, asking, summarising ─────────────────────────

async function save(ctx: Context, draft: Draft, step: Step) {
  if (ctx.party.kind !== "staff") return;
  await ctx.repo.savePending(ctx.business.id, ctx.party.user.id, draft.kind, { draft, step } satisfies PendingPayload);
}

async function clear(ctx: Context) {
  if (ctx.party.kind === "staff") await ctx.repo.clearPending(ctx.party.user.id);
}

/** Moves a draft forward: resolves what it can, asks about the first unclear thing, or asks to confirm. */
export async function advance(ctx: Context, draft: Draft): Promise<void> {
  const { repo, business } = ctx;

  // 1. Products
  if ("lines" in draft) {
    for (let i = 0; i < draft.lines.length; i++) {
      const line = draft.lines[i];
      if (line.product) continue;
      const matches = await repo.matchProducts(business.id, line.text);
      const winner = clearWinner(line.text, matches);
      if (winner) {
        line.product = toResolved(winner);
        continue;
      }
      if (matches.length === 0) {
        // Owners and managers can add what they sell straight from the chat, at the price they said
        const canAdd = (draft.kind === "sale" || draft.kind === "quote") && ctx.party.kind === "staff" && ["owner", "manager"].includes(ctx.party.user.role) && !!repo.createQuickProduct;
        if (canAdd && line.unitPrice !== null) {
          const name = productName(line.text);
          await save(ctx, draft, { stage: "add_product", index: i, name, price: line.unitPrice });
          await ctx.reply({
            type: "buttons",
            body: `*${name}* isn't in your products yet. Add it at ${formatMoney(line.unitPrice, curOf(ctx))} each and carry on?`,
            buttons: [
              { id: "pa:add", title: "➕ Add it" },
              { id: "pa:no", title: "Cancel" },
            ],
          });
          return;
        }
        await clear(ctx);
        await ctx.reply({
          type: "text",
          text: canAdd
            ? `*${line.text}* isn't in your products yet. To add it now, send it again with the price, e.g. *sold ${fmtQty(line.qty)} ${line.text} at ${curOf(ctx).symbol}10*. Or add it in the dashboard under Products.`
            : `I couldn't find *${line.text}* in your products. Check the spelling, or add it in the dashboard under Products, then send the message again.`,
        });
        return;
      }
      const options = matches.slice(0, 9).map(toResolved);
      await save(ctx, draft, { stage: "choose_product", index: i, options });
      await ctx.reply({
        type: "list",
        body: `Which one do you mean by *${line.text}*?`,
        button: "Choose product",
        sections: [{ rows: options.map((o, n) => ({ id: `pick:${n}`, title: o.name, description: `${formatMoney(o.price, curOf(ctx))} / ${o.unit}` })) }],
      });
      return;
    }
  }

  // 2. Customer
  if (draft.kind === "sale" || draft.kind === "payment" || draft.kind === "quote" || draft.kind === "layby" || draft.kind === "redeem") {
    const c = draft.customer;
    if (c && !c.id && !c.isNew) {
      const matches = await repo.matchCustomers(business.id, c.text);
      const exact = matches.find((m) => m.name.toLowerCase() === c.text.toLowerCase());
      if (exact || (matches.length === 1 && matches[0].score >= 0.6)) {
        const pick = exact ?? matches[0];
        c.id = pick.id;
        c.name = pick.name;
      } else if (matches.length === 0) {
        if (draft.kind === "payment" || draft.kind === "redeem") {
          await clear(ctx);
          await ctx.reply({ type: "text", text: `I couldn't find a customer called *${c.text}*. Check the name and send it again.` });
          return;
        }
        c.isNew = true;
        c.name = titleCase(c.text);
      } else {
        const options = matches.slice(0, 9).map((m) => ({ id: m.id, name: m.name }));
        await save(ctx, draft, { stage: "choose_customer", options });
        const rows = options.map((o, n) => ({ id: `pick:${n}`, title: o.name }));
        if (draft.kind === "sale" || draft.kind === "layby") rows.push({ id: "pick:new", title: `New: ${titleCase(c.text)}` });
        if (draft.kind === "quote") rows.push({ id: "pick:new", title: `Someone else: ${titleCase(c.text)}` });
        await ctx.reply({ type: "list", body: `Which customer is *${c.text}*?`, button: "Choose customer", sections: [{ rows }] });
        return;
      }
    }
    const needsCustomer = draft.kind === "payment" || draft.kind === "layby" || draft.kind === "redeem" || (draft.kind === "sale" && draft.method === "credit");
    if (needsCustomer && !draft.customer) {
      await save(ctx, draft, { stage: "need_customer" });
      await ctx.reply({
        type: "text",
        text: draft.kind === "payment" ? "Which customer paid? Reply with their name." : draft.kind === "redeem" ? "Whose points? Reply with the customer's name." : draft.kind === "layby" ? "Who is this lay-bye for? Reply with the customer's name." : "Who is this credit sale for? Reply with the customer's name.",
      });
      return;
    }
  }

  // Trade customers pay trade prices (the database prices the sale the same way), so the
  // summary and the discount check below start from the price this customer normally pays.
  if ((draft.kind === "sale" || draft.kind === "quote") && draft.customer?.id) {
    const ids = draft.lines.map((l) => l.product!.id);
    const trade = await repo.tradePrices(draft.customer.id, ids);
    for (const l of draft.lines) if (trade[l.product!.id] !== undefined) l.product = { ...l.product!, price: trade[l.product!.id] };
  }

  // 3. Rules: staff need an owner/manager's approval for big discounts and large credit sales
  if (draft.kind === "sale" || draft.kind === "quote") {
    const settings = await repo.shopSettings(business.id);
    const role = ctx.party.kind === "staff" ? ctx.party.user.role : "staff";
    const reasons: string[] = [];
    if (role === "staff") {
      for (const l of draft.lines) {
        if (l.unitPrice === null || !l.product || l.unitPrice >= l.product.price) continue;
        const discountBp = ((l.product.price - l.unitPrice) / l.product.price) * 10000;
        if (discountBp > settings.maxDiscountBp) {
          reasons.push(`${formatMoney(l.unitPrice, curOf(ctx))} for ${l.product.name} is more than ${settings.maxDiscountBp / 100}% below ${formatMoney(l.product.price, curOf(ctx))}`);
        }
      }
      if (draft.kind === "sale" && draft.method === "credit" && settings.creditApprovalLimit > 0) {
        const total = grandTotal(draft.lines.reduce((t, l) => t + lineTotal(l.qty, l.unitPrice ?? l.product!.price), 0), settings);
        if (total > settings.creditApprovalLimit) reasons.push(`credit sale of ${formatMoney(total, curOf(ctx))} is above the ${formatMoney(settings.creditApprovalLimit, curOf(ctx))} limit`);
      }
    }
    draft.approvalReason = reasons.length ? reasons.join("; ") : undefined;
  }

  if (draft.kind === "transfer" || draft.kind === "stock_count") {
    const untracked = draft.lines.find((l) => !l.product!.trackStock);
    if (untracked) {
      await clear(ctx);
      await ctx.reply({ type: "text", text: `*${untracked.product!.name}* isn't stock-tracked, so it can't be ${draft.kind === "transfer" ? "transferred" : "counted"}. Send it again without it.` });
      return;
    }
  }

  if (draft.kind === "transfer") {
    const stock = await repo.branchStock(business.id, draft.lines.map((l) => l.product!.id));
    for (const l of draft.lines) l.product!.onHand = stock.find((s) => s.productId === l.product!.id && s.branchId === draft.from.id)?.onHand ?? 0;
    const short = draft.lines.find((l) => l.qty > (l.product!.onHand ?? 0));
    if (short) {
      await clear(ctx);
      await ctx.reply({ type: "text", text: `⚠️ *${draft.from.name}* only has ${fmtQty(short.product!.onHand ?? 0)} ${short.product!.unit} of *${short.product!.name}*. Nothing was transferred.` });
      return;
    }
    const role = ctx.party.kind === "staff" ? ctx.party.user.role : "staff";
    draft.approvalReason = role === "staff" && !draft.approvedBy ? "stock transfer by staff" : undefined;
  }

  if (draft.kind === "redeem") {
    const lp = await repo.customerPoints(business.id, draft.customer!.id!);
    const problem = !lp.enabled
      ? "The loyalty programme is switched off. The owner can switch it on under Shop settings."
      : lp.points < lp.minRedeem
        ? `*${draft.customer!.name}* has ${lp.points} point${lp.points === 1 ? "" : "s"}; at least ${lp.minRedeem} are needed to redeem.`
        : draft.points !== null && draft.points > lp.points
          ? `*${draft.customer!.name}* only has ${lp.points} points.`
          : draft.points !== null && draft.points < lp.minRedeem
            ? `At least ${lp.minRedeem} points must be redeemed at a time.`
            : null;
    if (problem) {
      await clear(ctx);
      await ctx.reply({ type: "text", text: `⭐ ${problem}` });
      return;
    }
    draft.points ??= lp.points;
  }

  if (draft.kind === "stock_count") {
    // Shops with several branches count per branch: compare with what this person's branch holds
    if (ctx.party.kind === "staff" && (await repo.branches(business.id)).length > 1) {
      const branch = await repo.staffBranch(business.id, ctx.party.user.id);
      const stock = await repo.branchStock(business.id, draft.lines.map((l) => l.product!.id));
      for (const l of draft.lines) l.product!.onHand = stock.find((s) => s.productId === l.product!.id && s.branchId === branch.id)?.onHand ?? 0;
      draft.branchName = branch.name;
    }
    const ids = draft.lines.map((l) => l.product!.id);
    if (new Set(ids).size !== ids.length) {
      await clear(ctx);
      await ctx.reply({ type: "text", text: "The same product is in the count twice. Add the numbers together and send the count again." });
      return;
    }
    const role = ctx.party.kind === "staff" ? ctx.party.user.role : "staff";
    const changes = draft.lines.filter((l) => l.qty !== (l.product!.onHand ?? l.product!.available)).length;
    draft.approvalReason = role === "staff" && changes > 0 && !draft.approvedBy ? `stock count by staff changes ${changes} product${changes === 1 ? "" : "s"}` : undefined;
  }

  // 4. Summary → Confirm / Cancel (or send for approval)
  const needsApproval = "approvalReason" in draft && !!draft.approvalReason;
  const summary = (await summarise(ctx, draft)) + (needsApproval ? `\n\n🔐 Needs the owner's approval: ${draft.approvalReason}.` : "");
  await save(ctx, draft, { stage: "confirm", summary });
  await ctx.reply({
    type: "buttons",
    body: summary,
    buttons: [
      { id: "pa:yes", title: needsApproval ? "📨 Ask for approval" : "✅ Confirm" },
      { id: "pa:no", title: "❌ Cancel" },
    ],
  });
}

async function summarise(ctx: Context, draft: Draft): Promise<string> {
  const { repo, business } = ctx;
  if (draft.kind === "sale") {
    const settings = await repo.shopSettings(business.id);
    const who = draft.customer?.name ?? "Cash customer";
    const lines = draft.lines.map((l) => {
      const price = l.unitPrice ?? l.product!.price;
      return `${fmtQty(l.qty)} × ${l.product!.name} @ ${formatMoney(price, curOf(ctx))} = ${formatMoney(lineTotal(l.qty, price), curOf(ctx))}`;
    });
    const itemsTotal = draft.lines.reduce((t, l) => t + lineTotal(l.qty, l.unitPrice ?? l.product!.price), 0);
    const total = grandTotal(itemsTotal, settings);
    const vat = vatIncluded(itemsTotal, settings);

    const notes: string[] = [];
    for (const l of draft.lines) {
      if (l.product!.trackStock && l.qty > l.product!.available) {
        notes.push(`⚠️ Only ${fmtQty(l.product!.available)} ${l.product!.unit} of ${l.product!.name} available`);
      }
    }
    if (draft.customer?.isNew) notes.push(`👤 New customer *${draft.customer.name}* will be added`);
    if (draft.method === "credit" && draft.customer?.id) {
      const { balance, creditLimit } = await repo.customerBalance(draft.customer.id);
      const after = balance + total;
      const over = creditLimit > 0 && after > creditLimit;
      notes.push(
        `${over ? "⚠️" : "💳"} ${draft.customer.name}'s balance will be ${formatMoney(after, curOf(ctx))}${creditLimit > 0 ? ` (limit ${formatMoney(creditLimit, curOf(ctx))})` : ""}${over ? " — over the limit" : ""}`,
      );
    }
    const method = `Payment: ${methodName(draft.method, countryOf(ctx))}${draft.methodDefaulted ? ` _(say "credit", "card" or "${methodName(countryOf(ctx).mobileMoney[0], countryOf(ctx)).toLowerCase()}" to change)_` : ""}`;
    return [
      `🧾 *Sale — ${who}*`,
      "",
      ...lines,
      "",
      `*Total ${formatMoney(total, curOf(ctx))}*${vat ? ` (incl. VAT ${formatMoney(vat, curOf(ctx))})` : ""}`,
      method,
      ...(notes.length ? ["", ...notes] : []),
    ].join("\n");
  }

  if (draft.kind === "payment") {
    const { balance } = await repo.customerBalance(draft.customer!.id!);
    return [
      `💵 *Payment received — ${draft.customer!.name}*`,
      "",
      `Amount: *${formatMoney(draft.amount, curOf(ctx))}*`,
      `Method: ${methodName(draft.method, countryOf(ctx))}`,
      `Balance: ${formatMoney(balance, curOf(ctx))} → *${formatMoney(balance - draft.amount, curOf(ctx))}*`,
      ...(draft.amount > balance ? ["", "⚠️ This is more than they owe; the extra stays as credit on their account."] : []),
    ].join("\n");
  }

  if (draft.kind === "transfer") {
    return [
      `🚚 *Transfer: ${draft.from.name} → ${draft.to.name}*`,
      "",
      ...draft.lines.map((l) => `${fmtQty(l.qty)} ${l.product!.unit} ${l.product!.name} _(${draft.from.name} has ${fmtQty(l.product!.onHand ?? 0)})_`),
    ].join("\n");
  }

  if (draft.kind === "redeem") {
    const [lp, bal] = await Promise.all([repo.customerPoints(business.id, draft.customer!.id!), repo.customerBalance(draft.customer!.id!)]);
    const value = draft.points! * lp.pointValue;
    const after = bal.balance - value;
    return [
      `⭐ *Redeem points: ${draft.customer!.name}*`,
      "",
      `Points: ${lp.points} → ${lp.points - draft.points!}`,
      `Credit to their account: *${formatMoney(value, curOf(ctx))}*`,
      `Account: ${bal.balance > 0 ? `owes ${formatMoney(bal.balance, curOf(ctx))}` : bal.balance < 0 ? `${formatMoney(-bal.balance, curOf(ctx))} credit` : "nothing owed"} → ${after > 0 ? `owes ${formatMoney(after, curOf(ctx))}` : after < 0 ? `*${formatMoney(-after, curOf(ctx))} credit*` : "nothing owed"}`,
      ...(after < 0 ? ["", "To use the credit now, record their purchase *on credit*."] : []),
    ].join("\n");
  }

  if (draft.kind === "stock_count") {
    const lines = draft.lines.map((l) => {
      const p = l.product!;
      const system = p.onHand ?? p.available;
      const diff = l.qty - system;
      return `${p.name}: counted ${fmtQty(l.qty)}, system ${fmtQty(system)} ${diff === 0 ? "✅" : `→ *${diff > 0 ? "+" : "−"}${fmtQty(Math.abs(diff))} ${p.unit}*`}`;
    });
    const changes = draft.lines.filter((l) => l.qty !== (l.product!.onHand ?? l.product!.available)).length;
    return [
      `📋 *Stock count${draft.branchName ? `: ${draft.branchName}` : ""}*`,
      "",
      ...lines,
      "",
      changes ? `Confirm to set ${changes === 1 ? "this product" : `these ${changes} products`} to the counted numbers.` : "Everything matches. Confirm to record the count.",
    ].join("\n");
  }

  if (draft.kind === "quote") {
    const settings = await repo.shopSettings(business.id);
    const who = draft.customer?.name ?? null;
    const itemsTotal = draft.lines.reduce((t, l) => t + lineTotal(l.qty, l.unitPrice ?? l.product!.price), 0);
    const vat = vatIncluded(itemsTotal, settings);
    return [
      `📝 *Quotation${who ? ` — ${who}` : ""}*`,
      "",
      ...draft.lines.map((l) => {
        const price = l.unitPrice ?? l.product!.price;
        return `${fmtQty(l.qty)} × ${l.product!.name} @ ${formatMoney(price, curOf(ctx))} = ${formatMoney(lineTotal(l.qty, price), curOf(ctx))}`;
      }),
      "",
      `*Total ${formatMoney(grandTotal(itemsTotal, settings), curOf(ctx))}*${vat ? ` (incl. VAT ${formatMoney(vat, curOf(ctx))})` : ""}`,
      "Valid for 14 days. Stock is not reserved.",
      ...(draft.customer?.isNew ? ["", `👤 *${draft.customer.name}* isn't a customer yet; they'll be added if they buy on credit.`] : []),
    ].join("\n");
  }

  if (draft.kind === "layby") {
    const settings = await repo.shopSettings(business.id);
    const total = grandTotal(draft.lines.reduce((t, l) => t + lineTotal(l.qty, l.unitPrice ?? l.product!.price), 0), settings);
    return [
      `🗓️ *Lay-bye — ${draft.customer?.name}*`,
      "",
      ...draft.lines.map((l) => `${fmtQty(l.qty)} × ${l.product!.name} @ ${formatMoney(l.unitPrice ?? l.product!.price, curOf(ctx))}`),
      "",
      `*Total ${formatMoney(total, curOf(ctx))}*`,
      `Deposit now: ${formatMoney(draft.deposit, curOf(ctx))}${draft.deposit ? ` (${methodName(draft.method, countryOf(ctx))})` : ""}`,
      `Balance to pay: ${formatMoney(total - draft.deposit, curOf(ctx))} within 90 days`,
      "The goods are set aside until it's paid and collected.",
      ...(draft.customer?.isNew ? ["", `👤 New customer *${draft.customer.name}* will be added`] : []),
    ].join("\n");
  }

  if (draft.kind === "layby_pay" || draft.kind === "layby_collect") {
    const l = (await repo.findLayby(business.id, draft.laybyNo))!;
    if (draft.kind === "layby_collect") {
      return [`📦 *${l.laybyNo} collected — ${l.customerName}*`, "", ...l.items.map((i) => `${fmtQty(i.qty)} × ${i.description}`), "", `Fully paid: ${formatMoney(l.total, curOf(ctx))}. Confirm to hand over the goods and issue the invoice.`].join("\n");
    }
    return [
      `💵 *Lay-bye payment — ${l.laybyNo} (${l.customerName})*`,
      "",
      `Amount: *${formatMoney(draft.amount, curOf(ctx))}* (${methodName(draft.method, countryOf(ctx))})`,
      `Paid so far: ${formatMoney(l.paid, curOf(ctx))} → *${formatMoney(l.paid + draft.amount, curOf(ctx))}* of ${formatMoney(l.total, curOf(ctx))}`,
      l.paid + draft.amount >= l.total ? "🎉 This completes the lay-bye. The customer can collect." : `Still owed after this: ${formatMoney(l.total - l.paid - draft.amount, curOf(ctx))}`,
    ].join("\n");
  }

  if (draft.kind === "expense") {
    return [
      `💸 *Expense: ${draft.description}*`,
      "",
      `Amount: *${formatMoney(draft.amount, curOf(ctx))}*${draft.vat ? ` (VAT ${formatMoney(draft.vat, curOf(ctx))})` : ""}`,
      `Category: ${CATEGORY_LABEL[draft.category]}`,
      ...(draft.payee ? [`Paid to: ${draft.payee}`] : []),
      `Date: ${draft.date}`,
      `Paid with: ${methodName(draft.method, countryOf(ctx))}${draft.methodDefaulted ? ' _(not cash? send e.g. "paid by card" again with the amount)_' : ""}`,
      ...(draft.receiptId ? ["📎 Receipt photo attached"] : []),
    ].join("\n");
  }

  if (draft.kind === "cash_up") {
    return [
      `🧮 *Cash-up for ${draft.date}*`,
      "",
      `Cash: ${formatMoney(draft.cash, curOf(ctx))}`,
      `Card / EFT: ${formatMoney(draft.card, curOf(ctx))}`,
      `Mobile money: ${formatMoney(draft.mobile, curOf(ctx))}`,
      `*Declared ${formatMoney(draft.cash + draft.card + draft.mobile, curOf(ctx))}*`,
      "",
      "Confirm to compare with today's recorded sales and payments.",
    ].join("\n");
  }

  if (draft.kind === "quote_accept") {
    const q = (await repo.findQuote(business.id, draft.quoteNo))!;
    const notes: string[] = [];
    if (q.status === "expired") notes.push(`⚠️ This quotation expired on ${q.validUntil}. It will be sold at the quoted prices.`);
    if (draft.method === "credit" && !q.customerId && q.customerName) notes.push(`👤 *${q.customerName}* will be added as a customer`);
    return [
      `🧾 *Sale from ${q.quoteNo}${q.customerName ? ` — ${q.customerName}` : ""}*`,
      "",
      ...q.items.map((i) => `${fmtQty(i.qty)} × ${i.description} @ ${formatMoney(i.unitPrice, curOf(ctx))} = ${formatMoney(i.lineTotal, curOf(ctx))}`),
      "",
      `*Total ${formatMoney(q.total, curOf(ctx))}* (quoted prices)`,
      `Payment: ${methodName(draft.method, countryOf(ctx))}${draft.methodDefaulted ? ` _(say "credit", "card" or "${methodName(countryOf(ctx).mobileMoney[0], countryOf(ctx)).toLowerCase()}" to change)_` : ""}`,
      ...(notes.length ? ["", ...notes] : []),
    ].join("\n");
  }

  const lines = draft.lines.map(
    (l) => `+${fmtQty(l.qty)} ${l.product!.unit} ${l.product!.name}${l.unitPrice !== null ? ` @ ${formatMoney(l.unitPrice, curOf(ctx))} cost` : ""}`,
  );
  return [`📦 *Stock received${draft.supplier ? ` from ${draft.supplier}` : ""}*`, "", ...lines].join("\n");
}

// ───────────────────────── Answering a question the bot asked ─────────────────────────

/**
 * Handles replies to a pending step: list picks, typed numbers, a customer name, Confirm/Cancel.
 * Returns false if the message isn't an answer (then it's treated as a new message).
 */
export async function continuePending(ctx: Context, payload: PendingPayload, expired: boolean): Promise<boolean> {
  const c = ctx.message.content;
  const buttonId = c.kind === "button" || c.kind === "list" ? c.id : null;
  const text = c.kind === "text" ? c.text.trim() : "";
  const { draft, step } = payload;

  if (buttonId === "pa:no" || (step.stage === "confirm" && isNo(text))) {
    await clear(ctx);
    await ctx.reply({ type: "text", text: "❌ Cancelled. Nothing was saved." });
    return true;
  }

  if (expired) {
    if (buttonId?.startsWith("pa:") || buttonId?.startsWith("pick:") || (step.stage === "confirm" && isYes(text))) {
      await clear(ctx);
      await ctx.reply({ type: "text", text: "⌛ That expired (15 minutes) and wasn't saved. Please send it again." });
      return true;
    }
    return false;
  }

  switch (step.stage) {
    case "confirm":
      if (buttonId === "pa:yes" || isYes(text)) {
        await clear(ctx);
        await confirmDraft(ctx, draft, step.summary);
        return true;
      }
      return false;

    case "choose_product": {
      const n = pickIndex(buttonId, text, step.options.length);
      if (n === null || !("lines" in draft)) return false;
      draft.lines[step.index].product = step.options[n];
      await advance(ctx, draft);
      return true;
    }

    case "add_product": {
      if ((buttonId !== "pa:add" && !isYes(text)) || !("lines" in draft) || !ctx.repo.createQuickProduct) return false;
      const p = await ctx.repo.createQuickProduct(ctx.business.id, step.name, step.price);
      draft.lines[step.index].product = toResolved(p);
      await ctx.reply({ type: "text", text: `➕ Added *${p.name}* to your products at ${formatMoney(p.price, curOf(ctx))}. Change it any time in the dashboard under Products.` });
      await advance(ctx, draft);
      return true;
    }

    case "choose_customer": {
      if (!("customer" in draft) || !draft.customer) return false;
      if (buttonId === "pick:new" && (draft.kind === "sale" || draft.kind === "quote" || draft.kind === "layby")) {
        draft.customer = { ...draft.customer, isNew: true, name: titleCase(draft.customer.text) };
        await advance(ctx, draft);
        return true;
      }
      const n = pickIndex(buttonId, text, step.options.length);
      if (n === null) return false;
      draft.customer = { ...draft.customer, id: step.options[n].id, name: step.options[n].name };
      await advance(ctx, draft);
      return true;
    }

    case "need_expense_amount": {
      if (draft.kind !== "expense") return false;
      const d = parseExpenseDetails(text);
      if (!d) return false;
      draft.amount = d.amount;
      if (draft.vat > d.amount) draft.vat = 0;
      if (d.description) {
        draft.description = capitalise(d.description);
        if (draft.category === "other") draft.category = guessCategory(d.description);
      }
      if (d.method) {
        draft.method = d.method;
        draft.methodDefaulted = false;
      }
      await advance(ctx, draft);
      return true;
    }

    case "need_customer":
      if (!text || !("customer" in draft) || text.length > 60 || looksLikeAmount(text, curOf(ctx))) return false;
      draft.customer = { text, id: null, name: null, isNew: false };
      await advance(ctx, draft);
      return true;
  }
}

/** The AI understood "yes"/"no" in free words ("go for it", "leave it") for a pending action. */
export async function answerPending(ctx: Context, payload: PendingPayload, expired: boolean, yes: boolean): Promise<void> {
  if (!yes) {
    await clear(ctx);
    await ctx.reply({ type: "text", text: "❌ Cancelled. Nothing was saved." });
    return;
  }
  if (expired) {
    await clear(ctx);
    await ctx.reply({ type: "text", text: "⌛ That expired (15 minutes) and wasn't saved. Please send it again." });
    return;
  }
  if (payload.step.stage !== "confirm") {
    await ctx.reply({ type: "text", text: "Please answer the question above first, or send *cancel*." });
    return;
  }
  await clear(ctx);
  await confirmDraft(ctx, payload.draft, payload.step.summary);
}

/** Runs a confirmed draft, or sends it to the owner/managers first if it needs approval. */
async function confirmDraft(ctx: Context, draft: Draft, summary: string): Promise<void> {
  if ("approvalReason" in draft && draft.approvalReason && ctx.party.kind === "staff") {
    const requester = ctx.party.user;
    const { id } = await ctx.repo.createApproval({
      businessId: ctx.business.id,
      requestedBy: requester.id,
      kind: draft.kind,
      payload: { draft },
      summary,
      reason: draft.approvalReason,
    });
    const sent = await alertStaff(ctx, {
      roles: ["owner", "manager"],
      exceptUserId: requester.id,
      text: `🔐 *${requester.name}* needs your approval:\n\n${summary.replace(/\n\n🔐 Needs the owner's approval:[\s\S]*$/, "")}\n\nWhy: ${draft.approvalReason}.`,
      buttons: [
        { id: `appr:yes:${id}`, title: "✅ Approve" },
        { id: `appr:no:${id}`, title: "❌ Decline" },
      ],
    });
    await ctx.reply({
      type: "text",
      text: sent ? "📨 Sent for approval. You'll get a message here as soon as it's decided." : "⚠️ I couldn't reach an owner or manager for approval. Please ask them directly.",
    });
    return;
  }
  await execute(ctx, draft);
}

/**
 * An owner/manager tapped Approve or Decline. On approval the saved draft runs exactly as the staff
 * member confirmed it, recorded under their name, and they get the result (e.g. the invoice).
 */
export async function decideApproval(ctx: Context, approvalId: string, approve: boolean): Promise<void> {
  if (ctx.party.kind !== "staff" || ctx.party.user.role === "staff") {
    await ctx.reply({ type: "text", text: "Only an owner or manager can approve this." });
    return;
  }
  const approver = ctx.party.user;
  const approval = await ctx.repo.getApproval(approvalId);
  if (!approval || approval.businessId !== ctx.business.id) {
    await ctx.reply({ type: "text", text: "That approval request can't be found." });
    return;
  }
  if (!(await ctx.repo.decideApproval(approvalId, approver.id, approve))) {
    await ctx.reply({ type: "text", text: `This request was already ${approval.status}.` });
    return;
  }
  const requester = await ctx.repo.staffById(approval.requestedBy);
  if (!requester) {
    await ctx.reply({ type: "text", text: "The staff member who asked no longer exists." });
    return;
  }
  const first = approval.summary.split("\n")[0].replace(/\*/g, "");
  if (!approve) {
    await ctx.sendTo(requester.waId, { type: "text", text: `❌ ${approver.name} didn't approve: ${first}. Nothing was saved.` });
    await ctx.reply({ type: "text", text: `Declined. ${requester.name} has been told.` });
    return;
  }
  const draft = (approval.payload as { draft: Draft }).draft;
  if ("approvalReason" in draft) draft.approvalReason = undefined;
  if (draft.kind === "stock_count" || draft.kind === "transfer") draft.approvedBy = approver.id;
  const asRequester: Context = {
    ...ctx,
    party: { kind: "staff", user: { id: requester.userId, name: requester.name, role: requester.role } },
    reply: async (msg) => void (await ctx.sendTo(requester.waId, msg)),
    replyFile: async (file, caption) => void (await ctx.sendFileTo(requester.waId, file, caption)),
  };
  await ctx.sendTo(requester.waId, { type: "text", text: `✅ ${approver.name} approved: ${first}.` });
  await execute(asRequester, draft);
  await ctx.reply({ type: "text", text: `✅ Approved and saved. ${requester.name} has the result.` });
}

/** One-line description of what's waiting, for the AI's context. */
export function describePending(payload: PendingPayload): string {
  const s = payload.step;
  if (s.stage === "confirm") return s.summary.replace(/\n+/g, " | ");
  if (s.stage === "choose_product") return `asked which product they meant (options: ${s.options.map((o) => o.name).join("; ")})`;
  if (s.stage === "add_product") return `offered to add the new product ${s.name} at ${s.price / 100}`;
  if (s.stage === "choose_customer") return `asked which customer they meant (options: ${s.options.map((o) => o.name).join("; ")})`;
  if (s.stage === "need_expense_amount") return "saved a receipt photo and asked how much the expense was and what for";
  return "asked for the customer's name";
}

function pickIndex(buttonId: string | null, text: string, count: number): number | null {
  const raw = buttonId?.startsWith("pick:") ? buttonId.slice(5) : /^\d{1,2}$/.test(text) ? String(Number(text) - 1) : null;
  if (raw === null) return null;
  const n = Number(raw);
  return Number.isInteger(n) && n >= 0 && n < count ? n : null;
}

export const isYes = (t: string) => /^(y|yes|yep|ok|okay|confirm|confirmed|ee|eya|go|go ahead|sure|correct|✅)\b/i.test(t.trim());
export const isNo = (t: string) => /^(n|no|nope|cancel|stop|nnyaa|nyaa|❌)\b/i.test(t.trim());

function titleCase(s: string) {
  return s
    .trim()
    .split(/\s+/)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}

// ───────────────────────── Running a confirmed action ─────────────────────────

async function execute(ctx: Context, draft: Draft): Promise<void> {
  const { repo, business } = ctx;
  if (ctx.party.kind !== "staff") return;
  const userId = ctx.party.user.id;

  try {
    if (draft.kind === "sale") {
      let customerId = draft.customer?.id ?? null;
      if (draft.customer?.isNew) customerId = (await repo.createCustomer(business.id, draft.customer.name!)).id;

      const sale = await repo.createSale({
        businessId: business.id,
        userId,
        customerId,
        method: draft.method,
        items: draft.lines.map((l) => ({ productId: l.product!.id, qty: l.qty, unitPrice: l.unitPrice })),
      });

      const pdfSent = await sendPdf(ctx, () => repo.invoiceData(sale.id), `${sale.invoiceNo}.pdf`, `${sale.invoiceNo} · ${formatMoney(sale.total, curOf(ctx))}`);

      const levels = await repo.stockLevels(draft.lines.map((l) => l.product!.id));
      const low = levels.filter((s) => s.lowStock).map((s) => `⚠️ ${s.name} is down to ${fmtQty(s.available)} ${s.unit} (reorder level ${fmtQty(s.reorderLevel)})`);
      await ctx.reply({
        type: "text",
        text: [
          `✅ Saved as *${sale.invoiceNo}*: ${formatMoney(sale.total, curOf(ctx))}.`,
          ...(pdfSent ? [] : ["The invoice PDF couldn't be created right now, but the sale is saved."]),
          ...low,
        ].join("\n"),
      });
      return;
    }

    if (draft.kind === "payment") {
      const { receiptNo } = await repo.recordPayment({
        businessId: business.id,
        userId,
        customerId: draft.customer!.id!,
        amount: draft.amount,
        method: draft.method,
      });
      const { balance } = await repo.customerBalance(draft.customer!.id!);
      await ctx.reply({
        type: "text",
        text: `✅ Payment saved (*${receiptNo}*): ${formatMoney(draft.amount, curOf(ctx))} from ${draft.customer!.name}. Balance now *${formatMoney(balance, curOf(ctx))}*.`,
      });
      return;
    }

    if (draft.kind === "layby") {
      let customerId = draft.customer!.id;
      if (draft.customer!.isNew) customerId = (await repo.createCustomer(business.id, draft.customer!.name!)).id;
      const l = await repo.createLayby({
        businessId: business.id,
        userId,
        customerId: customerId!,
        items: draft.lines.map((x) => ({ productId: x.product!.id, qty: x.qty, unitPrice: x.unitPrice })),
        deposit: draft.deposit,
        method: draft.method,
      });
      await ctx.reply({ type: "text", text: `✅ Lay-bye *${l.laybyNo}* saved for ${l.customerName}: ${formatMoney(l.total, curOf(ctx))}, paid ${formatMoney(l.paid, curOf(ctx))}, owing ${formatMoney(l.total - l.paid, curOf(ctx))} by ${l.dueDate}. Goods are set aside.\nRecord payments with *${l.laybyNo} paid 200 cash*.` });
      if (l.customerWaId) {
        await ctx.sendTo(l.customerWaId, {
          type: "text",
          text: `🗓️ Your lay-bye *${l.laybyNo}* at *${business.name}* is set up.\n${l.items.map((i) => `${fmtQty(i.qty)} × ${i.description}`).join("\n")}\nTotal ${formatMoney(l.total, curOf(ctx))} · paid ${formatMoney(l.paid, curOf(ctx))} · balance ${formatMoney(l.total - l.paid, curOf(ctx))} by ${l.dueDate}.\nWe're keeping the goods for you. 🙏${await laybyPayLine(ctx, l)}`,
        });
      }
      return;
    }

    if (draft.kind === "layby_pay") {
      const { receiptNo, layby: l } = await repo.laybyPay(draft.laybyId, userId, draft.amount, draft.method);
      const done = l.status === "paid";
      await ctx.reply({ type: "text", text: `✅ ${receiptNo}: ${formatMoney(draft.amount, curOf(ctx))} on ${l.laybyNo}. ${done ? "🎉 Fully paid: ready to collect." : `Still owed: ${formatMoney(l.total - l.paid, curOf(ctx))}.`}` });
      if (l.customerWaId) {
        await ctx.sendTo(l.customerWaId, {
          type: "text",
          text: done
            ? `🎉 Your lay-bye *${l.laybyNo}* is fully paid (${formatMoney(l.total, curOf(ctx))}). Your goods are ready to collect at *${business.name}*!`
            : `🙏 Thank you! ${formatMoney(draft.amount, curOf(ctx))} received for lay-bye *${l.laybyNo}* (receipt ${receiptNo}). Balance: ${formatMoney(l.total - l.paid, curOf(ctx))}.`,
        });
      }
      return;
    }

    if (draft.kind === "layby_collect") {
      const sale = await repo.collectLayby(draft.laybyId, userId);
      const pdfSent = await sendPdf(ctx, () => repo.invoiceData(sale.id), `${sale.invoiceNo}.pdf`, `${sale.invoiceNo} · ${formatMoney(sale.total, curOf(ctx))}`);
      await ctx.reply({ type: "text", text: `✅ ${draft.laybyNo} collected. Invoice *${sale.invoiceNo}* (${formatMoney(sale.total, curOf(ctx))})${pdfSent ? "" : ": the PDF couldn't be created right now"}.` });
      return;
    }

    if (draft.kind === "expense") {
      const e = await repo.recordExpense({
        businessId: business.id,
        userId,
        date: draft.date,
        category: draft.category,
        description: draft.description,
        payee: draft.payee,
        amount: draft.amount,
        vat: draft.vat,
        method: draft.method,
        receiptId: draft.receiptId,
      });
      await ctx.reply({ type: "text", text: `✅ Expense *${e.expenseNo}* saved: ${formatMoney(draft.amount, curOf(ctx))} for ${draft.description.toLowerCase()} (${CATEGORY_LABEL[draft.category]}).` });
      if (ctx.party.user.role === "staff") {
        await alertStaff(ctx, {
          roles: ["owner", "manager"],
          exceptUserId: userId,
          text: `💸 ${ctx.party.user.name} recorded expense ${e.expenseNo}: ${formatMoney(draft.amount, curOf(ctx))}, ${draft.description} (${methodName(draft.method, countryOf(ctx))})${draft.receiptId ? ", receipt attached" : ""}.`,
        });
      }
      return;
    }

    if (draft.kind === "cash_up") {
      const r = await repo.submitCashUp({ businessId: business.id, userId, date: draft.date, cash: draft.cash, card: draft.card, mobile: draft.mobile, notes: null });
      const line = (label: string, declared: number, expected: number) =>
        `${label}: ${formatMoney(declared, curOf(ctx))} (expected ${formatMoney(expected, curOf(ctx))})${declared !== expected ? (declared < expected ? " ⚠️ short" : " ⬆️ over") : " ✅"}`;
      const verdict =
        r.difference === 0 ? "✅ Everything balances." : r.difference < 0 ? `⚠️ *${formatMoney(-r.difference, curOf(ctx))} short.*` : `⬆️ *${formatMoney(r.difference, curOf(ctx))} over.*`;
      await ctx.reply({
        type: "text",
        text: [
          `🧮 Cash-up saved for ${draft.date}.`,
          "",
          line("Cash", draft.cash, r.expectedCash),
          line("Card / EFT", draft.card, r.expectedCard),
          line("Mobile money", draft.mobile, r.expectedMobile),
          "",
          verdict,
        ].join("\n"),
      });
      if (r.difference !== 0) {
        await alertStaff(ctx, {
          roles: ["owner", "manager"],
          exceptUserId: userId,
          text: `🧮 Cash-up by ${ctx.party.user.name} for ${draft.date}: ${verdict.replace(/\*/g, "")} Declared ${formatMoney(draft.cash + draft.card + draft.mobile, curOf(ctx))}, expected ${formatMoney(r.expectedCash + r.expectedCard + r.expectedMobile, curOf(ctx))}.`,
        });
      }
      return;
    }

    if (draft.kind === "transfer") {
      const r = await repo.transferStock({
        businessId: business.id,
        userId,
        fromBranch: draft.from.id,
        toBranch: draft.to.id,
        approvedBy: draft.approvedBy ?? null,
        items: draft.lines.map((l) => ({ productId: l.product!.id, qty: l.qty })),
      });
      await ctx.reply({
        type: "text",
        text: [`✅ Transfer *${r.transferNo}* done: ${draft.from.name} → ${draft.to.name}`, ...draft.lines.map((l) => `• ${fmtQty(l.qty)} ${l.product!.unit} ${l.product!.name}`)].join("\n"),
      });
      return;
    }

    if (draft.kind === "redeem") {
      const r = await repo.redeemPoints({ businessId: business.id, userId, customerId: draft.customer!.id!, points: draft.points! });
      await ctx.reply({ type: "text", text: `✅ ${draft.points} points redeemed for *${draft.customer!.name}*: ${formatMoney(r.value, curOf(ctx))} credited (${r.receiptNo}). ${r.pointsLeft} points left.` });
      if (r.customerWaId) {
        await ctx.sendTo(r.customerWaId, {
          type: "text",
          text: `⭐ You used ${draft.points} loyalty points at ${business.name}: *${formatMoney(r.value, curOf(ctx))}* has been added to your account. You have ${r.pointsLeft} points left. Thank you for shopping with us!`,
        });
      }
      return;
    }

    if (draft.kind === "stock_count") {
      const r = await repo.applyStockCount({
        businessId: business.id,
        userId,
        approvedBy: draft.approvedBy ?? null,
        items: draft.lines.map((l) => ({ productId: l.product!.id, counted: l.qty })),
      });
      const changed = r.lines.filter((l) => l.variance !== 0);
      await ctx.reply({
        type: "text",
        text: [
          `✅ Stock count *${r.countNo}* saved.`,
          ...(changed.length
            ? ["", "Stock adjusted:", ...changed.map((l) => `• ${l.name}: ${l.variance > 0 ? "+" : "−"}${fmtQty(Math.abs(l.variance))} → ${fmtQty(l.counted)}`)]
            : ["Everything matched the system. 👍"]),
          ...(ctx.party.user.role !== "staff" && r.varianceValue !== 0
            ? ["", `Value of the difference at cost: *${r.varianceValue < 0 ? "−" : "+"}${formatMoney(Math.abs(r.varianceValue), curOf(ctx))}*`]
            : []),
        ].join("\n"),
      });
      return;
    }

    if (draft.kind === "quote") {
      const quote = await repo.createQuote({
        businessId: business.id,
        userId,
        customerId: draft.customer?.id ?? null,
        customerName: draft.customer?.isNew ? draft.customer.name : null,
        items: draft.lines.map((l) => ({ productId: l.product!.id, qty: l.qty, unitPrice: l.unitPrice })),
      });
      const pdfSent = await sendPdf(ctx, () => repo.quoteData(quote.id), `${quote.quoteNo}.pdf`, `${quote.quoteNo} · ${formatMoney(quote.total, curOf(ctx))}`);
      await ctx.reply({
        type: "text",
        text: [
          `✅ Quotation *${quote.quoteNo}* is ready: ${formatMoney(quote.total, curOf(ctx))}.`,
          pdfSent ? "Forward the PDF to the customer." : "The PDF couldn't be created right now, but the quotation is saved.",
          `When they accept, send *${quote.quoteNo} accepted, cash* (or credit, card, ${walletNames(countryOf(ctx))[0].toLowerCase()}…).`,
        ].join("\n"),
      });
      return;
    }

    if (draft.kind === "quote_accept") {
      const sale = await repo.convertQuote({ quoteId: draft.quoteId, userId, method: draft.method });
      const pdfSent = await sendPdf(ctx, () => repo.invoiceData(sale.id), `${sale.invoiceNo}.pdf`, `${sale.invoiceNo} · ${formatMoney(sale.total, curOf(ctx))}`);
      await ctx.reply({
        type: "text",
        text: [
          `✅ ${draft.quoteNo} accepted and saved as *${sale.invoiceNo}*: ${formatMoney(sale.total, curOf(ctx))}.`,
          ...(pdfSent ? [] : ["The invoice PDF couldn't be created right now, but the sale is saved."]),
        ].join("\n"),
      });
      return;
    }

    // Each line is its own transaction; if one fails, say exactly what was and wasn't saved.
    const done: string[] = [];
    for (const l of draft.lines) {
      try {
        await repo.stockIn({
          businessId: business.id,
          userId,
          productId: l.product!.id,
          qty: l.qty,
          unitCost: l.unitPrice,
          supplier: draft.supplier,
        });
        done.push(l.product!.name);
      } catch (err) {
        console.error("stock_in failed", l.product!.id, err);
        const notDone = draft.lines.filter((x) => !done.includes(x.product!.name)).map((x) => x.product!.name);
        await ctx.reply({
          type: "text",
          text: `⚠️ Stock was saved for: ${done.join(", ") || "nothing"}.
Not saved: ${notDone.join(", ")}. Please send those again.`,
        });
        return;
      }
    }
    const levels = await repo.stockLevels(draft.lines.map((l) => l.product!.id));
    // Customers waiting for these products get their "back in stock" message now
    const alerted = await notifyBackInStock(repo, ctx.sendTo, business, ctx.now).catch((err) => {
      console.error("back-in-stock alerts failed", err);
      return null;
    });
    await ctx.reply({
      type: "text",
      text: [
        "✅ Stock updated:",
        ...levels.map((s) => `• ${s.name}: ${fmtQty(s.available)} ${s.unit} available`),
        ...(alerted?.sent ? [`🔔 Told ${alerted.sent} waiting customer${alerted.sent === 1 ? "" : "s"} it's back in stock.`] : []),
      ].join("\n"),
    });
  } catch (err) {
    console.error("execute failed", draft.kind, err);
    await ctx.reply({ type: "text", text: "⚠️ Sorry, that couldn't be saved. Nothing was recorded. Please try again." });
  }
}

/** "Pay instalments online: <link>" for a lay-bye balance, when a payment gateway is set up. */
async function laybyPayLine(ctx: Context, l: { id: string; laybyNo: string; customerId: string; total: number; paid: number }): Promise<string> {
  if (l.total - l.paid <= 0) return "";
  const url = await ctx.repo
    .createPaymentLink({ businessId: ctx.business.id, customerId: l.customerId, kind: "layby", targetId: l.id, amount: l.total - l.paid, description: `lay-bye ${l.laybyNo}` })
    .catch(() => null);
  return url ? `\n💳 Pay online: ${url}` : "";
}

/** Renders an invoice/quotation PDF and sends it. A failure here never undoes the saved record. */
async function sendPdf(ctx: Context, load: () => Promise<InvoiceData>, filename: string, caption: string): Promise<boolean> {
  try {
    const pdf = await renderInvoicePdf(await load());
    await ctx.replyFile({ data: pdf, filename, mimeType: "application/pdf" }, caption);
    return true;
  } catch (err) {
    console.error("pdf failed", filename, err);
    return false;
  }
}

/** Typed amounts like "P500" in a need_customer reply are not names. */
export function looksLikeAmount(text: string, cur: Currency) {
  return parseMoney(text, cur) !== null;
}

/** "bread" → "Bread", "white bread loaf" → "White bread loaf": a tidy name for a product added from a chat. */
export function productName(text: string): string {
  const t = text.trim().replace(/\s+/g, " ").slice(0, 80);
  return t.charAt(0).toUpperCase() + t.slice(1);
}
