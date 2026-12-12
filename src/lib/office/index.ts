import { interpret } from "@/lib/ai/interpret";
import { handleProofButton } from "./proofs";
import type { Interpretation } from "@/lib/ai/intent";
import { AiUnavailableError } from "@/lib/ai/provider";
import type { Context } from "@/lib/engine/types";
import { countryOf } from "@/lib/engine/currency";
import { AMOUNT_PREFIX, METHOD_PATTERN, methodFromText, methodName, type Country } from "@/lib/countries";
import { answerBalance, answerQuestion, answerReport, answerStockOrPrice } from "./answers";
import { readReceipt, type ReceiptReading } from "@/lib/ai/receipt";
import { guessCategory } from "@/lib/expenses";
import { answerPending, continuePending, decideApproval, describePending, parseExpenseDetails, startDraft, startReceiptExpense, type PendingPayload } from "./flows";
import { clockIn, clockOut, mySales } from "./staff-time";
import { continueOrderPending, handleOrderButton, handleOrderIntent } from "./orders";

/**
 * Back office: messages from the shop's own staff.
 *
 * 1. Replies to something the bot asked (list picks, Confirm/Cancel, a customer name).
 * 2. Everything else is understood by the AI (any wording, English or Setswana).
 * 3. Without AI (not configured or temporarily down), simple keyword commands still work.
 */

const NULL_FIELDS = {
  items: [],
  customer: null,
  payment_method: null,
  amount: null,
  supplier: null,
  period: null,
  quote_no: null,
  order_no: null,
  layby_no: null,
  order_action: null,
  reason: null,
  expense_category: null,
  description: null,
  branch: null,
  takings: null,
  question: null,
  reply: null,
  language: "en",
} satisfies Omit<Interpretation, "intent">;

/** Keyword fallback for when the AI isn't available. */
export function parseCommand(text: string): Interpretation {
  const t = text.trim().toLowerCase().replace(/[?!.]+$/, "");
  if (/^(hi|hello|dumela|help|menu|start)$/.test(t)) return { ...NULL_FIELDS, intent: "help" };
  if (/^(clock(ed|ing)?[\s-]?in|in|signing in|sign in|ke fitlhile)$/.test(t)) return { ...NULL_FIELDS, intent: "clock_in" };
  if (/^(clock(ed|ing)?[\s-]?out|out|signing (out|off)|sign out|knock(ing)? off|ke a tsamaya)$/.test(t)) return { ...NULL_FIELDS, intent: "clock_out" };
  const transfer = /^(?:transfer|move|send)\s+(.+?)\s+to\s+(?:the\s+)?(.+?)(?:\s+(?:branch|shop))?$/.exec(t);
  if (transfer) {
    const items = parseCountItems(transfer[1]);
    if (items && items.length) return { ...NULL_FIELDS, intent: "transfer_stock", items, branch: transfer[2] };
  }
  const redeem = /^(?:(.+?)\s+redeems?\s+(\d+)?\s*points?|redeem\s+(\d+)?\s*points?\s+(?:for\s+)?(.+))$/.exec(t);
  if (redeem) {
    const customer = (redeem[1] ?? redeem[4]).replace(/'s$/, "");
    const pts = redeem[2] ?? redeem[3];
    return { ...NULL_FIELDS, intent: "redeem_points", customer, amount: pts ? Number(pts) : null };
  }
  const mine = /^my (sales|commission)(?: (today|yesterday|this week|last week|this month|last month))?$/.exec(t);
  if (mine) return { ...NULL_FIELDS, intent: "my_sales", period: (mine[2]?.replace(" ", "_") ?? (mine[1] === "commission" ? "this_month" : "today")) as Interpretation["period"] };

  const count = /^(?:stock[\s-]?count|stock[\s-]?take|count(?:ed)?)\b\s*[:\-]?\s*(.*)$/.exec(t);
  if (count) {
    const items = count[1] ? parseCountItems(count[1]) : [];
    if (items) return { ...NULL_FIELDS, intent: "stock_count", items };
  }

  const stock = /^(?:stock|check stock|how (?:much|many)(?: of)?|do we have|re na le)\s+(.+?)(?:\s+(?:do we have|left|in stock))?$/.exec(t);
  if (stock) return { ...NULL_FIELDS, intent: "check_stock", items: [{ product: stock[1], qty: null, unit_price: null }] };

  const price = /^(?:price of|price|how much is|cost of)\s+(?:a |an |the )?(.+)$/.exec(t);
  if (price) return { ...NULL_FIELDS, intent: "check_price", items: [{ product: price[1], qty: null, unit_price: null }] };

  if (/^(who owes( us)?|debtors|balances)$/.test(t)) return { ...NULL_FIELDS, intent: "customer_balance" };
  if (/^(orders|open orders|new orders|pending orders|any (new )?orders)$/.test(t)) return { ...NULL_FIELDS, intent: "list_orders" };
  const lbPay = new RegExp(`^(lb[-\\s]*\\d+)\\s+(?:paid\\s+)?${AMOUNT_PREFIX}?\\s*([\\d,]+(?:\\.\\d+)?)(k?)\\s*(${METHOD_PATTERN})?$`).exec(t);
  if (lbPay) {
    const method = lbPay[4] ? methodFromText(lbPay[4]) : null;
    return { ...NULL_FIELDS, intent: "layby_payment", layby_no: lbPay[1], amount: Number(lbPay[2].replace(/,/g, "")) * (lbPay[3] ? 1000 : 1), payment_method: method as Interpretation["payment_method"] };
  }
  const lbCollect = /^(lb[-\s]*\d+)\s+(collected|picked up)$/.exec(t);
  if (lbCollect) return { ...NULL_FIELDS, intent: "layby_collect", layby_no: lbCollect[1] };
  const cashUp = /^(?:cash[\s-]?up|till count|closing)\b[:\s]*(.*)$/.exec(t);
  if (cashUp) return { ...NULL_FIELDS, intent: "cash_up", takings: parseTakings(cashUp[1]) };
  const orderFirst = /^(accept|reject|cancel)\s+(ord[-\s]*\d+)(?:[,\s]+(?:delivery\s+)?(.+))?$/.exec(t);
  if (orderFirst) {
    const [, action, no, rest] = orderFirst;
    const fee = action === "accept" && rest ? Number(rest.replace(/[^\d.]/g, "")) : NaN;
    return {
      ...NULL_FIELDS,
      intent: "order_action",
      order_no: no,
      order_action: action as "accept" | "reject" | "cancel",
      amount: Number.isFinite(fee) && rest && /\d/.test(rest) ? fee : null,
      reason: action !== "accept" && rest ? rest : null,
    };
  }
  const orderStatus = new RegExp(`^(ord[-\\s]*\\d+)\\s+(ready|out for delivery|delivered|collected)(?:[,\\s]+(?:paid\\s+)?(credit|${METHOD_PATTERN}))?$`).exec(t);
  if (orderStatus) {
    const [, no, status, paid] = orderStatus;
    return {
      ...NULL_FIELDS,
      intent: "order_action",
      order_no: no,
      order_action: status === "ready" ? "ready" : status === "out for delivery" ? "out_for_delivery" : "delivered",
      payment_method: paid ? (paid === "credit" ? "credit" : methodFromText(paid)) : null,
    };
  }
  const accepted = /^(?:quote\s*)?(qt-?\s*\d+)\s+accepted(?:[,\s]+(cash|card|credit|eft))?$/.exec(t);
  if (accepted) {
    return { ...NULL_FIELDS, intent: "accept_quote", quote_no: accepted[1], payment_method: (accepted[2] as Interpretation["payment_method"]) ?? null };
  }
  const expense = /^(expense|spent|paid)\s+(?=p?\s*\d)(.+)$/.exec(t);
  if (expense) {
    const d = parseExpenseDetails(expense[2]);
    const forWhat = d?.description ?? "";
    // "paid 500" alone is ambiguous (a customer paying?): expenses need "for/on …"
    if (d && forWhat && (expense[1] !== "paid" || /^p?\s*[\d,.]+k?\s*(pula\s+)?(for|on)\s/.test(expense[2]))) {
      return { ...NULL_FIELDS, intent: "record_expense", amount: d.amount / 100, description: forWhat, expense_category: guessCategory(forWhat), payment_method: d.method };
    }
  }
  const report = /^(sales|report|takings)(?: (today|yesterday|this week|this month))?$/.exec(t);
  if (report) {
    const period = (report[2] ?? "today").replace(" ", "_") as Interpretation["period"];
    return { ...NULL_FIELDS, intent: "report", period };
  }
  return { ...NULL_FIELDS, intent: "unclear" };
}

/** "cement 48, rebar y12 30 and 5 river sand" → items with the counted quantity; null if a part has no number. */
export function parseCountItems(text: string): Interpretation["items"] | null {
  const parts = text.split(/\s*(?:,|;|\n|\band\b)\s*/).filter(Boolean);
  const items: Interpretation["items"] = [];
  for (const part of parts) {
    const after = /^(.+?)(?:\s*[:=×]\s*|\s+x\s*|\s+)(\d+(?:\.\d+)?)\s*(?:pcs|bags?|units?)?$/.exec(part);
    const before = /^(\d+(?:\.\d+)?)\s*(?:x\s*)?(.+)$/.exec(part);
    // "20 cement 42.5": a leading number is the quantity (the trailing one is part of the name)
    const m = before ? { product: before[2], qty: Number(before[1]) } : after ? { product: after[1], qty: Number(after[2]) } : null;
    if (!m || !/[a-z]/.test(m.product)) return null;
    items.push({ product: m.product.trim(), qty: m.qty, unit_price: null });
  }
  return items;
}

/** "cash 2,900 card 450 om 300 myzaka 50" → amounts in the main unit (mobile money added together). */
export function parseTakings(text: string): Interpretation["takings"] {
  const out = { cash: null as number | null, card: null as number | null, mobile: null as number | null };
  const re = /(cash|card|swipe|eft|transfer|om|orange money|orange|myzaka|my zaka|smega|m-?pesa|mtn momo|mtn|momo|airtel money|airtel|ecocash|e-?wallet|easywallet|mpamba|mobile money|mobile)\s*[:=-]?\s*(?:p|n\$|r|k|us\$|\$|m|e|ksh|mk)?\s*([\d,]+(?:\.\d+)?)(k?)/g;
  let found = false;
  for (const m of text.toLowerCase().matchAll(re)) {
    found = true;
    const amount = Number(m[2].replace(/,/g, "")) * (m[3] ? 1000 : 1);
    const key = m[1] === "cash" ? "cash" : ["card", "swipe", "eft", "transfer"].includes(m[1]) ? "card" : "mobile";
    out[key] = (out[key] ?? 0) + amount;
  }
  return found ? out : null;
}

const HELP = (name: string, shop: string, c: Country) => {
  const mm = methodName(c.mobileMoney[0], c).toLowerCase();
  return (
  `${c.greeting} ${name} 👋 I'm the *${shop}* back office. Just write to me normally, for example:\n\n` +
  "• _sold 20 cement and 5 rebar 12mm to Kabelo on credit_\n" +
  `• _Kabelo paid ${c.currency.symbol}500 ${mm}_\n` +
  "• _received 200 cement from Builders Depot at P78_\n" +
  "• _quote Tlotlo 100 bricks and 10 cement_ / _QT-00012 accepted, cash_\n" +
  "• _any new orders?_ / _accept ORD-00045_ / _ORD-00045 delivered, paid cash_\n" +
  `• _cash up: cash 2900, card 450, ${mm} 300_\n` +
  "• _layby for Kabelo: 2 paint, deposit 500 cash_ / _LB-00001 paid 200 cash_ / _LB-00001 collected_\n" +
  "• _send 20 cement to Tlokweng_ (stock to another branch)\n" +
  "• _Kabelo redeems 200 points_ (loyalty points become account credit)\n" +
  "• _in_ / _out_ (clock in and out) · _my sales this month_\n" +
  "• _count: cement 48, rebar y12 30_ (after counting the shelves)\n" +
  "• _paid 350 for diesel, cash_ (or send a photo of the receipt)\n" +
  "• _how much rebar do we have?_ / _price of IBR sheets_\n" +
  "• _who owes us?_ / _sales today_ / _what sold best this month?_\n\n" +
  "I always show you a summary to *Confirm* before saving anything. Send */shop* to see your WhatsApp shop as a customer."
  );
};

function messageText(ctx: Context): string | null {
  const c = ctx.message.content;
  if (c.kind === "text") return c.text;
  if (c.kind === "button" || c.kind === "list") return c.title;
  return null;
}

export async function handleOffice(ctx: Context): Promise<void> {
  if (ctx.party.kind !== "staff") return;
  const user = ctx.party.user;
  const { repo, business, message } = ctx;
  const c = message.content;

  if (c.kind === "audio") {
    await ctx.reply({ type: "text", text: "🎙️ Sorry, I couldn't listen to that voice note. Please type the message." });
    return;
  }
  if (c.kind === "image") {
    await handleReceiptPhoto(ctx, c.mediaId, c.caption?.trim() || null);
    return;
  }
  const text = messageText(ctx);
  if (text === null) {
    await ctx.reply({ type: "text", text: "I can only read text messages for now." });
    return;
  }

  if (text.trim().toLowerCase() === "/shop") {
    await repo.updateConversation(ctx.conversation.id, { state: { ...ctx.conversation.state, staffTestingShop: true } });
    await ctx.reply({ type: "text", text: "🛍️ You're now seeing the shop as a customer. Send *hi* to start, or */office* to come back." });
    return;
  }

  // Purchase order delivered: "received PO-00003"
  const po = /^(?:received|receive|got)\s+(po[-\s]*\d+)\s*$/i.exec(text.trim());
  if (po) {
    if (user.role === "staff") {
      await ctx.reply({ type: "text", text: "Only an owner or manager can receive a purchase order. Ask them, or record the stock with e.g. *received 50 cement*." });
      return;
    }
    const poNo = `PO-${po[1].match(/\d+/)![0].padStart(5, "0")}`;
    const r = await repo.receivePurchaseOrder(business.id, poNo, user.id);
    await ctx.reply({ type: "text", text: r.ok ? `✅ ${poNo} from ${r.supplier} received: ${r.lines} product${r.lines === 1 ? "" : "s"} added to stock, cost prices updated.` : `⚠️ ${r.message}` });
    return;
  }

  // 0. Buttons on order alerts and approval requests
  if ((c.kind === "button" || c.kind === "list") && (await handleOrderButton(ctx, c.id))) return;
  if (c.kind === "button" && (await handleProofButton(ctx, c.id))) return;
  if (c.kind === "button" && c.id.startsWith("appr:")) {
    const [, decision, approvalId] = c.id.split(":");
    await decideApproval(ctx, approvalId, decision === "yes");
    return;
  }

  // 1. Answers to something we asked
  const pending = await repo.getPending(user.id);
  if (pending && pending.kind.startsWith("order_")) {
    if (pending.expiresAt.getTime() < ctx.now.getTime()) await repo.clearPending(user.id);
    else if (await continueOrderPending(ctx, pending, text)) return;
  }
  const payload = pending && !pending.kind.startsWith("order_") ? (pending.payload as PendingPayload) : null;
  const expired = pending ? pending.expiresAt.getTime() < ctx.now.getTime() : false;
  if (payload && (await continuePending(ctx, payload, expired))) return;

  if ((c.kind === "button" || c.kind === "list") && /^(pa|pick):/.test(c.id)) {
    await ctx.reply({ type: "text", text: "That isn't waiting any more. Please send the message again." });
    return;
  }

  // 2. Understand the message
  // Exact commands ("stock cement", "accept ORD-45", "LB-3 paid 200 cash") are handled directly:
  // more reliable than the AI for these, and no AI call is needed. Everything else goes to the AI.
  const quick = parseCommand(text);
  let it: Interpretation;
  if (quick.intent !== "unclear") {
    it = quick;
  } else if (ctx.ai) {
    try {
      const [catalogue, recent] = await Promise.all([
        repo.catalogue(business.id),
        repo.recentMessages(ctx.conversation.id, 9),
      ]);
      // The newest inbound row is this message itself.
      const history = recent.slice(0, -1).map((m) => ({ from: m.direction === "in" ? ("staff" as const) : ("morekisi" as const), text: m.text }));
      it = await interpret(ctx.ai, {
        shopName: business.name,
        country: countryOf(ctx),
        catalogue,
        history,
        pending: payload && !expired ? describePending(payload) : null,
        message: text,
      });
    } catch (err) {
      console.error("ai interpret failed", err instanceof AiUnavailableError ? err.reason : err);
      it = parseCommand(text);
      if (it.intent === "unclear") {
        await ctx.reply({ type: "text", text: "Sorry, I couldn't process that just now. Please try again in a moment." });
        return;
      }
    }
  } else {
    it = parseCommand(text);
  }

  // 3. Act on it
  switch (it.intent) {
    case "record_sale":
    case "record_payment":
    case "stock_in":
    case "create_quote":
    case "accept_quote":
      await startDraft(ctx, it);
      return;

    case "cash_up":
    case "create_layby":
    case "layby_payment":
    case "layby_collect":
      await startDraft(ctx, it);
      return;

    case "order_action":
    case "list_orders":
      await handleOrderIntent(ctx, it);
      return;

    case "confirm":
    case "cancel":
      if (!payload) {
        await ctx.reply({ type: "text", text: "There's nothing waiting for confirmation." });
        return;
      }
      await answerPending(ctx, payload, expired, it.intent === "confirm");
      return;


    case "redeem_points":
    case "transfer_stock":
      await startDraft(ctx, it);
      return;
    case "clock_in":
      await clockIn(ctx);
      return;
    case "clock_out":
      await clockOut(ctx);
      return;
    case "my_sales":
      await mySales(ctx, it);
      return;

    case "record_expense":
    case "stock_count":
      await startDraft(ctx, it);
      return;

    case "check_stock":
      await answerStockOrPrice(ctx, "stock", it.items.map((i) => i.product));
      return;
    case "check_price":
      await answerStockOrPrice(ctx, "price", it.items.map((i) => i.product));
      return;
    case "customer_balance":
      await answerBalance(ctx, it.customer);
      return;
    case "report":
      await answerReport(ctx, it.period);
      return;
    case "ask":
      try {
        await answerQuestion(ctx, it, text);
      } catch (err) {
        console.error("ai answer failed", err);
        await ctx.reply({ type: "text", text: "Sorry, I couldn't work that out just now. Try *sales this week* or *who owes us*." });
      }
      return;

    case "help":
      await ctx.reply({ type: "text", text: HELP(user.name.split(" ")[0], business.name, countryOf(ctx)) });
      return;

    case "unclear":
      await ctx.reply({
        type: "text",
        text: it.reply ?? (ctx.ai ? "Sorry, I didn't understand. Could you say it another way?" : "Sorry, I didn't understand. Try *stock cement*, *price rebar*, *sales today* or *help*."),
      });
  }
}

/** A photo from staff is a receipt for an expense: save it, read it with the AI if possible, confirm. */
async function handleReceiptPhoto(ctx: Context, mediaId: string, caption: string | null): Promise<void> {
  if (ctx.party.kind !== "staff") return;
  const image = ctx.downloadMedia ? await ctx.downloadMedia(mediaId).catch(() => null) : null;
  if (!image) {
    await ctx.reply({ type: "text", text: "📸 I couldn't open that photo. To record an expense, type it, e.g. *paid 350 for diesel, cash*." });
    return;
  }
  let reading: ReceiptReading | null = null;
  if (ctx.ai?.readsImages) {
    try {
      reading = await readReceipt(ctx.ai, { shopName: ctx.business.name, image, caption, country: countryOf(ctx) });
    } catch (err) {
      console.error("receipt reading failed", err instanceof AiUnavailableError ? err.reason : err);
    }
    if (reading && !reading.is_receipt) {
      await ctx.reply({ type: "text", text: "📸 That doesn't look like a receipt. To record an expense, send a photo of the till slip or invoice, or type it, e.g. *paid 350 for diesel*." });
      return;
    }
  }
  const receiptId = await ctx.repo.saveReceipt(ctx.business.id, ctx.party.user.id, image.data, image.mimeType);
  await startReceiptExpense(ctx, receiptId, reading, caption);
}
