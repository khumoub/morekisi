import { countryOf, curOf } from "@/lib/engine/currency";
import type { Currency } from "@/lib/countries";
import { displayWaId } from "@/lib/whatsapp/inbound";
import { checkoutFlowMessage, parseCheckoutFlowReply } from "@/lib/whatsapp/flows";
import { BK, handleBookingTap, handleBookingText } from "./bookings";
import { handleJobTap, handleJobText } from "./jobs";
import { handleCustomerImage } from "./proofs";
import { handleGroup } from "./groups";
import { interpretStore, type StoreInterpretation } from "@/lib/ai/store-intent";
import { formatMoney } from "@/lib/money";
import { alertStaff } from "@/lib/engine/alerts";
import { clearWinner } from "@/lib/engine/matching";
import type { CartLine, CheckoutState, Context, ConversationState, Customer, OrderInfo, ProductMatch, ShopProduct } from "@/lib/engine/types";

/**
 * Storefront: messages from customers (and staff testing with /shop).
 * Browse → pick product → quantity → cart → delivery/collection → place order (staff approve).
 * Product names, prices, stock and delivery fees always come from the database.
 */

export const IDS = {
  browse: "store:browse",
  quote: "store:quote",
  human: "store:human",
  cart: "store:cart",
  orders: "store:orders",
  reorder: "store:reorder",
  notify: (id: string) => `notify:${id}`,
  account: "store:account",
  checkout: "co:start",
  emptyCart: "co:empty",
  delivery: "co:delivery",
  collection: "co:collect",
  place: "co:place",
  cancel: "co:cancel",
  areaOther: "area:other",
  area: (i: number) => `area:${i}`,
  category: (id: string) => `cat:${id}`,
  product: (id: string) => `prod:${id}`,
} as const;

const STATUS_LABEL: Record<OrderInfo["status"], string> = {
  pending_approval: "⏳ Waiting for the shop to confirm",
  confirmed: "✅ Confirmed, being prepared",
  ready: "📦 Ready",
  out_for_delivery: "🚚 Out for delivery",
  completed: "✅ Completed",
  rejected: "❌ Not accepted",
  cancelled: "❌ Cancelled",
};

const fmtQty = (n: number) => (Number.isInteger(n) ? String(n) : String(Number(n.toFixed(2))));

// ───────────────────────── Understanding (AI, or keyword rules without it) ─────────────────────────

const BLANK: StoreInterpretation = { intent: "unclear", items: [], fulfilment: null, place: null, reply: null, language: "en" };

/** Keyword fallback, also used for the most common phrases to save an AI call. */
export function parseStoreText(text: string): StoreInterpretation | null {
  const t = text.trim().toLowerCase().replace(/[?!.]+$/, "");
  const is = (intent: StoreInterpretation["intent"], extra: Partial<StoreInterpretation> = {}) => ({ ...BLANK, intent, ...extra });

  if (/^(hi|hello|hey|dumela|menu|start|good (morning|afternoon|evening))\b/.test(t) && t.split(/\s+/).length <= 4) return is("greeting");
  if (/^(thanks|thank you|ke a leboga|bye|ok thanks)\b/.test(t)) return is("thanks");
  if (/\b(talk to|speak to|call me|agent|human|person|someone)\b/.test(t)) return is("talk_to_human");
  if (/^(browse|catalogue|catalog|products|shop)$/.test(t)) return is("browse");
  if (/^(quote|quotation)$/.test(t)) return is("request_quote");
  if (/^(cart|my cart|basket|my basket|view cart)$/.test(t)) return is("view_cart");
  if (/^(checkout|check out|place order|order now|that'?s all|done)$/.test(t)) return is("checkout");
  if (/\b(same as last time|same again|repeat (my )?(last )?order|reorder|re-order|the usual|order again)\b/.test(t)) return is("reorder");
  if (/\b(my orders?|order status|where(?:'s| is) my (order|delivery)|is my order ready|track (my )?order)\b/.test(t)) return is("order_status");
  if (/\b(my balance|how much do i owe|my account|my invoices|my points|loyalty points)\b/.test(t)) return is("my_account");

  const add = /^(?:add|i want|i need|order|buy|ke batla)\s+(\d+(?:\.\d+)?)\s*(?:x\s*)?(?:bags?|pcs|pieces|units)?\s*(?:of\s+)?(.+)$/.exec(t);
  if (add) return is("add_to_cart", { items: [{ product: add[2], qty: Number(add[1]) }] });

  const ask = /^(?:do you (?:have|sell|stock)|is there|price (?:of|for)|how much (?:is|are|for)|o na le)\s+(?:any |a |an |the )?(.+)$/.exec(t);
  if (ask) return is("product_question", { items: [{ product: ask[1], qty: null }] });
  return null;
}

async function understand(ctx: Context, text: string): Promise<StoreInterpretation> {
  const quick = parseStoreText(text);
  if (quick || !ctx.ai) return quick ?? BLANK;
  try {
    const [catalogue, recent] = await Promise.all([
      ctx.repo.catalogue(ctx.business.id),
      ctx.repo.recentMessages(ctx.conversation.id, 9),
    ]);
    return await interpretStore(ctx.ai, {
      country: countryOf(ctx),
      shopName: ctx.business.name,
      catalogue,
      history: recent.slice(0, -1).map((m) => ({ from: m.direction === "in" ? "customer" : "shop", text: m.text })),
      message: text,
    });
  } catch (err) {
    console.error("store ai failed", err);
    return BLANK;
  }
}

// ───────────────────────── Helpers ─────────────────────────

async function setState(ctx: Context, patch: Partial<ConversationState>) {
  ctx.conversation.state = { ...ctx.conversation.state, ...patch };
  await ctx.repo.updateConversation(ctx.conversation.id, { state: ctx.conversation.state });
}

async function clearFlow(ctx: Context) {
  await setState(ctx, { step: undefined, productId: undefined, pendingQty: undefined, checkout: undefined, booking: undefined });
}

function availability(p: Pick<ShopProduct, "available">): string {
  return p.available > 0 ? "✅ In stock" : "❌ Out of stock";
}

function productLine(p: ShopProduct, cur: Currency): string {
  return `*${p.name}*: ${formatMoney(p.price, cur)} / ${p.unit} · ${availability(p)}`;
}

function cartTotal(lines: CartLine[]) {
  return lines.reduce((t, l) => t + Math.round(l.qty * l.price), 0);
}

async function sendMenu(ctx: Context, intro?: string): Promise<void> {
  const type = ctx.business.businessType ?? "retail";
  const welcome =
    ctx.business.welcomeMessage ??
    (type === "services"
      ? `Welcome to *${ctx.business.name}* 👋\nBook an appointment, see your bookings or chat to our team.`
      : type === "both"
        ? `Welcome to *${ctx.business.name}* 👋\nBook an appointment, browse our products or chat to our team.`
        : `Welcome to *${ctx.business.name}* 👋\nBrowse our products, ask for a quotation or chat to our team.`);
  const body = intro ? `${intro}\n\n${welcome}` : welcome;
  if (type === "services") {
    await ctx.reply({
      type: "buttons",
      body,
      footer: "Type “book”, “my bookings” or “my account”",
      buttons: [
        { id: BK.start, title: "📅 Book" },
        { id: BK.mine, title: "🗓️ My bookings" },
        { id: IDS.human, title: "Talk to a person" },
      ],
    });
    return;
  }
  await ctx.reply({
    type: "buttons",
    body,
    footer: type === "both" ? "Type “my bookings”, “cart”, “my orders” or “quote”" : "Type “cart”, “my orders”, “same as last time” or “my account”",
    buttons: [
      ...(type === "both" ? [{ id: BK.start, title: "📅 Book" }] : []),
      { id: IDS.browse, title: "Browse products" },
      ...(type === "both" ? [] : [{ id: IDS.quote, title: "Request a quote" }]),
      { id: IDS.human, title: "Talk to a person" },
    ],
  });
}

async function sendProductList(ctx: Context, products: ShopProduct[], body: string): Promise<void> {
  if (products.length === 0) {
    await ctx.reply({ type: "text", text: "There are no products in this section right now." });
    return;
  }
  const shown = products.slice(0, 10);
  await ctx.reply({
    type: "list",
    body: products.length > 10 ? `${body}\n\nShowing 10 of ${products.length}. Type a product name to find others.` : body,
    button: "Choose product",
    sections: [{ rows: shown.map((p) => ({ id: IDS.product(p.id), title: p.name, description: `${formatMoney(p.price, curOf(ctx))} / ${p.unit} · ${p.available > 0 ? "in stock" : "out of stock"}` })) }],
  });
}

/** An out-of-stock product: offer to tell them when it's back (or order anyway; the shop confirms). */
async function outOfStock(ctx: Context, p: ProductMatch): Promise<void> {
  await ctx.reply({
    type: "buttons",
    body: `*${p.name}*: ${formatMoney(p.price, curOf(ctx))} / ${p.unit}\n❌ Out of stock right now.${ctx.repo.requestStockAlert ? "\n\nWant a message as soon as it's back?" : ""}`,
    buttons: [
      ...(ctx.repo.requestStockAlert ? [{ id: IDS.notify(p.id), title: "🔔 Tell me when it's in" }] : []),
      { id: `add:${p.id}`, title: "🛒 Order anyway" },
      { id: IDS.browse, title: "Browse products" },
    ],
  });
}

const isOut = (p: ProductMatch) => p.trackStock && p.available <= 0;

async function reorder(ctx: Context, customer: Customer): Promise<void> {
  const last = ctx.repo.lastPurchase ? await ctx.repo.lastPurchase(ctx.business.id, customer.id) : null;
  if (!last || last.items.length === 0) {
    await ctx.reply({ type: "buttons", body: "I couldn't find an earlier order to repeat. What would you like?", buttons: [{ id: IDS.browse, title: "Browse products" }] });
    return;
  }
  const cart = await ctx.repo.cart(ctx.business.id, customer.id);
  for (const item of last.items) {
    const current = cart.find((l) => l.productId === item.productId)?.qty ?? 0;
    await ctx.repo.cartSet(ctx.business.id, customer.id, item.productId, current + item.qty);
  }
  await clearFlow(ctx);
  // the cart shows today's prices and stock, so nothing old is promised
  await showCart(ctx, customer, `🔁 Same as your order *${last.ref}* (${new Date(last.date).toLocaleDateString("en-GB", { day: "numeric", month: "short" })}), at today's prices:`);
}

async function askQuantity(ctx: Context, p: ProductMatch): Promise<void> {
  await setState(ctx, { step: "awaiting_qty", productId: p.id, pendingQty: undefined });
  const stock = p.trackStock ? (p.available > 0 ? `${fmtQty(p.available)} in stock` : "out of stock, the shop will confirm") : "";
  await ctx.reply({
    type: "text",
    text: `How many *${p.name}* would you like? (${formatMoney(p.price, curOf(ctx))} / ${p.unit}${stock ? `, ${stock}` : ""})\nReply with a number.`,
  });
}

async function addToCart(ctx: Context, customer: Customer, p: ProductMatch, qty: number): Promise<void> {
  const current = (await ctx.repo.cart(ctx.business.id, customer.id)).find((l) => l.productId === p.id)?.qty ?? 0;
  await ctx.repo.cartSet(ctx.business.id, customer.id, p.id, current + qty);
}

export async function showCart(ctx: Context, customer: Customer, intro?: string): Promise<void> {
  const lines = await ctx.repo.cart(ctx.business.id, customer.id);
  if (lines.length === 0) {
    await ctx.reply({
      type: "buttons",
      body: `${intro ? `${intro}\n\n` : ""}🛒 Your cart is empty.`,
      buttons: [{ id: IDS.browse, title: "Browse products" }],
    });
    return;
  }
  const short = lines.filter((l) => l.trackStock && l.qty > l.available);
  await ctx.reply({
    type: "buttons",
    body: [
      ...(intro ? [intro, ""] : []),
      "🛒 *Your order*",
      ...lines.map((l) => `${fmtQty(l.qty)} × ${l.name} @ ${formatMoney(l.price, curOf(ctx))} = ${formatMoney(Math.round(l.qty * l.price), curOf(ctx))}`),
      "",
      `*Total ${formatMoney(cartTotal(lines), curOf(ctx))}*`,
      ...short.map((l) => `⚠️ Only ${fmtQty(Math.max(l.available, 0))} ${l.unit} of ${l.name} in stock; the shop will confirm.`),
    ].join("\n"),
    buttons: [
      { id: IDS.checkout, title: "✅ Checkout" },
      { id: IDS.browse, title: "🛍️ Add more" },
      { id: IDS.emptyCart, title: "🗑️ Empty cart" },
    ],
  });
}

// ───────────────────────── Checkout ─────────────────────────

async function startCheckout(ctx: Context, customer: Customer, it?: StoreInterpretation): Promise<void> {
  const lines = await ctx.repo.cart(ctx.business.id, customer.id);
  if (lines.length === 0) {
    await showCart(ctx, customer);
    return;
  }
  if (it?.fulfilment === "collection") return chooseCollection(ctx, customer);
  if (it?.fulfilment === "delivery" || it?.place) return chooseDelivery(ctx, customer, it.place);
  await setState(ctx, { step: "checkout_fulfilment", checkout: {} });
  if (ctx.business.checkoutFlowId) {
    // One in-chat form instead of three questions; typing "delivery" or "collect" still works.
    const { deliveryAreas } = await ctx.repo.shopSettings(ctx.business.id);
    await ctx.reply(checkoutFlowMessage(ctx.business.checkoutFlowId, ctx.conversation.id, ctx.business.name, deliveryAreas, curOf(ctx)));
    return;
  }
  await ctx.reply({
    type: "buttons",
    body: "How would you like to get your order?",
    buttons: [
      { id: IDS.delivery, title: "🚚 Delivery" },
      { id: IDS.collection, title: "🏪 Collect from shop" },
      { id: IDS.cancel, title: "❌ Not now" },
    ],
  });
}

async function chooseCollection(ctx: Context, customer: Customer) {
  await setState(ctx, { checkout: { fulfilment: "collection", fee: 0 } });
  await confirmCheckout(ctx, customer);
}

async function chooseDelivery(ctx: Context, customer: Customer, place?: string | null) {
  const { deliveryAreas } = await ctx.repo.shopSettings(ctx.business.id);
  const match = place ? deliveryAreas.find((a) => place.toLowerCase().includes(a.name.toLowerCase())) : undefined;
  if (match || deliveryAreas.length === 0) {
    // An unlisted place is part of the address, not an area: "no area" means staff set the fee.
    await setState(ctx, { checkout: { fulfilment: "delivery", area: match?.name ?? null, fee: match ? match.fee : null, address: match ? null : (place ?? null) } });
    return askAddress(ctx);
  }
  await setState(ctx, { step: "checkout_area", checkout: { fulfilment: "delivery" } });
  await ctx.reply({
    type: "list",
    body: "Where should we deliver?",
    button: "Choose area",
    sections: [
      {
        rows: [
          ...deliveryAreas.slice(0, 9).map((a, i) => ({ id: IDS.area(i), title: a.name, description: a.fee === 0 ? "Free delivery" : `Delivery ${formatMoney(a.fee, curOf(ctx))}` })),
          { id: IDS.areaOther, title: "Somewhere else", description: "The shop will confirm the delivery fee" },
        ],
      },
    ],
  });
}

async function askAddress(ctx: Context) {
  await setState(ctx, { step: "checkout_address" });
  await ctx.reply({ type: "location_request", body: "📍 Share your location (tap the button), or type the delivery address." });
}

async function confirmCheckout(ctx: Context, customer: Customer) {
  const co = ctx.conversation.state.checkout ?? {};
  const lines = await ctx.repo.cart(ctx.business.id, customer.id);
  const items = cartTotal(lines);
  const fee = co.fulfilment === "delivery" ? co.fee : 0;
  const how =
    co.fulfilment === "collection"
      ? "🏪 Collection from the shop"
      : `🚚 Delivery${co.area ? ` to ${co.area}` : ""}${co.address ? `: ${co.address}` : co.lat ? " (location shared)" : ""}`;
  await setState(ctx, { step: "checkout_confirm" });
  await ctx.reply({
    type: "buttons",
    body: [
      "🧾 *Please check your order*",
      "",
      ...lines.map((l) => `${fmtQty(l.qty)} × ${l.name} = ${formatMoney(Math.round(l.qty * l.price), curOf(ctx))}`),
      "",
      how,
      ...(co.fulfilment === "delivery" ? [fee === null || fee === undefined ? "Delivery fee: the shop will confirm" : `Delivery fee: ${fee === 0 ? "free" : formatMoney(fee, curOf(ctx))}`] : []),
      `*Total ${formatMoney(items + (fee ?? 0), curOf(ctx))}*${co.fulfilment === "delivery" && (fee === null || fee === undefined) ? " + delivery" : ""}`,
    ].join("\n"),
    buttons: [
      { id: IDS.place, title: "✅ Place order" },
      { id: IDS.cancel, title: "❌ Not now" },
    ],
  });
}

async function checkoutFormAnswered(ctx: Context, customer: Customer, responseJson: string) {
  const { deliveryAreas } = await ctx.repo.shopSettings(ctx.business.id);
  const a = parseCheckoutFlowReply(responseJson, deliveryAreas, ctx.conversation.id);
  if (!a.ok) {
    // An old form (from an earlier chat) or one we can't read: start checkout again.
    return startCheckout(ctx, customer);
  }
  if (a.fulfilment === "collection") {
    await ctx.repo.setInboundText(ctx.message.messageId, "📝 Collect from the shop");
    return chooseCollection(ctx, customer);
  }
  await ctx.repo.setInboundText(ctx.message.messageId, `📝 Delivery${a.area ? ` to ${a.area}` : ""}${a.address ? `: ${a.address}` : ""}`);
  await setState(ctx, { checkout: { fulfilment: "delivery", area: a.area, fee: a.fee, address: a.address } });
  // No address typed: ask for it (they can share their location instead).
  if (!a.address) return askAddress(ctx);
  return confirmCheckout(ctx, customer);
}

async function placeOrder(ctx: Context, customer: Customer) {
  const co: CheckoutState = ctx.conversation.state.checkout ?? {};
  if (!co.fulfilment) return startCheckout(ctx, customer);
  let order: OrderInfo;
  try {
    order = await ctx.repo.placeOrder({
      businessId: ctx.business.id,
      customerId: customer.id,
      fulfilment: co.fulfilment,
      area: co.area ?? null,
      fee: co.fulfilment === "delivery" ? (co.fee ?? null) : 0,
      address: co.address ?? null,
      lat: co.lat ?? null,
      lng: co.lng ?? null,
    });
  } catch (err) {
    console.error("place order failed", err);
    await ctx.reply({ type: "text", text: "Sorry, your order couldn't be placed just now. Please try again, or tap *Talk to a person*." });
    return;
  }
  await clearFlow(ctx);
  const pending = order.status === "pending_approval";
  await ctx.reply({
    type: "text",
    text: pending
      ? `🙏 Thank you! Your order *${order.orderNo}* (${formatMoney(order.total, curOf(ctx))}) has been sent to *${ctx.business.name}*. We'll confirm it here shortly.`
      : `✅ Thank you! Your order *${order.orderNo}* (${formatMoney(order.total, curOf(ctx))}) is confirmed. We'll let you know when it's ready.`,
  });

  const lines = order.items.map((i) => `${fmtQty(i.qty)} × ${i.description}`);
  const where =
    order.fulfilment === "collection"
      ? "Collection"
      : `Delivery${order.deliveryArea ? ` to ${order.deliveryArea}` : ""}${order.deliveryAddress ? `: ${order.deliveryAddress}` : ""}${order.deliveryFee ? ` (fee ${formatMoney(order.deliveryFee, curOf(ctx))})` : order.deliveryArea === null || co.fee === null ? " (fee not set)" : ""}`;
  await alertStaff(ctx, {
    roles: ["owner", "manager"],
    text: [
      `🔔 *New order ${order.orderNo}*${pending ? "" : " (auto-confirmed)"}`,
      `${customer.name} (${displayWaId(ctx.message.from, ctx.message.username)})`,
      ...lines,
      where,
      `Total ${formatMoney(order.total, curOf(ctx))}`,
      ...(pending ? ["", `Reply *accept ${order.orderNo}* or *reject ${order.orderNo}*, or use the buttons.`] : []),
    ].join("\n"),
    buttons: pending
      ? [
          { id: `ord:acc:${order.id}`, title: "✅ Accept" },
          { id: `ord:rej:${order.id}`, title: "❌ Reject" },
        ]
      : undefined,
  });
}

const OPEN: OrderInfo["status"][] = ["pending_approval", "confirmed", "ready", "out_for_delivery"];

/** What happens next for an open order, in plain words. */
function nextStep(o: OrderInfo): string {
  switch (o.status) {
    case "pending_approval":
      return "The shop will confirm it here shortly.";
    case "confirmed":
      return o.fulfilment === "collection" ? "We'll message you when it's ready to collect." : "We'll message you when it leaves the shop.";
    case "ready":
      return o.fulfilment === "collection" ? "You can collect it now. 🏪" : "It's packed and waiting for the driver.";
    case "out_for_delivery":
      return `${o.driverName ? `${o.driverName} is` : "Our driver is"} on the way${o.deliveryArea ? ` to ${o.deliveryArea}` : ""}. 🚚`;
    default:
      return "";
  }
}

/** "Where's my order?": the latest open order in full, then a short history. */
async function showOrders(ctx: Context, customer: Customer) {
  const orders = await ctx.repo.customerOrders(customer.id, 5);
  if (orders.length === 0) {
    await ctx.reply({ type: "buttons", body: "You haven't placed any orders yet.", buttons: [{ id: IDS.browse, title: "Browse products" }] });
    return;
  }
  const open = orders.find((o) => OPEN.includes(o.status));
  const others = orders.filter((o) => o !== open).slice(0, 3);
  const body = [
    ...(open
      ? [
          `📦 *${open.orderNo}* · ${formatMoney(open.total, curOf(ctx))}${open.paidOnline ? " · paid ✅" : ""}`,
          STATUS_LABEL[open.status],
          ...open.items.map((i) => `${fmtQty(i.qty)} × ${i.description}`),
          open.fulfilment === "collection" ? "🏪 Collection from the shop" : `🚚 Delivery${open.deliveryArea ? ` to ${open.deliveryArea}` : ""}`,
          "",
          nextStep(open),
        ]
      : ["You have no open orders right now."]),
    ...(others.length
      ? ["", "*Earlier orders*", ...others.map((o) => `${o.orderNo} · ${formatMoney(o.total, curOf(ctx))} · ${STATUS_LABEL[o.status]}${o.rejectReason ? ` (${o.rejectReason})` : ""}`)]
      : []),
  ].join("\n");
  await ctx.reply({
    type: "buttons",
    body,
    buttons: [
      ...(ctx.repo.lastPurchase ? [{ id: IDS.reorder, title: "🔁 Order the same" }] : []),
      { id: IDS.browse, title: "Browse products" },
      { id: IDS.human, title: "Talk to a person" },
    ],
  });
}

async function showAccount(ctx: Context, customer: Customer) {
  const [{ balance }, invoices, laybys, lp] = await Promise.all([
    ctx.repo.customerBalance(customer.id),
    ctx.repo.customerInvoices(customer.id, 3),
    ctx.repo.customerLaybys(customer.id),
    ctx.repo.customerPoints(ctx.business.id, customer.id),
  ]);
  const payUrl = balance > 0 ? await ctx.repo.createPaymentLink({ businessId: ctx.business.id, customerId: customer.id, kind: "balance", targetId: null, amount: balance, description: "your account balance" }).catch(() => null) : null;
  await ctx.reply({
    type: "text",
    text: [
      `👤 *${customer.name}*`,
      balance > 0 ? `You owe *${formatMoney(balance, curOf(ctx))}*.` : balance < 0 ? `You have *${formatMoney(-balance, curOf(ctx))}* credit with us.` : "Your account is fully paid. 🎉",
      ...(lp.enabled
        ? [
            `⭐ Loyalty points: *${lp.points}* (worth ${formatMoney(lp.points * lp.pointValue, curOf(ctx))})${lp.points >= lp.minRedeem ? ". Ask at the counter to use them." : `. From ${lp.minRedeem} points you can use them.`}`,
          ]
        : []),
      ...laybys.map((l) => `🗓️ Lay-bye ${l.laybyNo}: paid ${formatMoney(l.paid, curOf(ctx))} of ${formatMoney(l.total, curOf(ctx))}${l.status === "paid" ? " ✅ ready to collect" : ` (by ${l.dueDate})`}`),
      ...(invoices.length ? ["", "Recent invoices:", ...invoices.map((i) => `• ${i.invoiceNo}: ${formatMoney(i.total, curOf(ctx))}`)] : []),
      ...(balance > 0 ? ["", "Ask us for a statement any time."] : []),
      ...(payUrl ? [`💳 Pay now online: ${payUrl}`] : []),
    ].join("\n"),
  });
}

async function handoverToHuman(ctx: Context, customer: Customer, text: string, reason: string): Promise<void> {
  await ctx.repo.updateConversation(ctx.conversation.id, { mode: "human", state: { ...ctx.conversation.state, step: undefined } });
  await ctx.reply({ type: "text", text });
  await alertStaff(ctx, {
    roles: ["owner", "manager", "staff"],
    text: `💬 *${customer.name}* (${displayWaId(ctx.message.from, ctx.message.username)}) ${reason}. Reply to them from the dashboard: Inbox.`,
  });
}

// ───────────────────────── Main ─────────────────────────

export async function handleStore(ctx: Context): Promise<void> {
  const { repo, business, message } = ctx;
  const state = ctx.conversation.state;
  const c = message.content;

  // Staff leaving test mode
  if (c.kind === "text" && c.text.trim().toLowerCase() === "/office" && ctx.party.kind === "staff") {
    await repo.updateConversation(ctx.conversation.id, { state: { ...state, staffTestingShop: false, step: undefined } });
    await ctx.reply({ type: "text", text: "🗂️ Back in the back office. Send *help* to see what I can do." });
    return;
  }

  const customer: Customer =
    ctx.party.kind === "customer" ? ctx.party.customer : await repo.getOrCreateCustomer(business.id, message.from, ctx.party.user.name, message.userId);

  // Savings groups and burial societies have members, not a shop
  if (business.businessType === "group") return handleGroup(ctx, customer, (text, reason) => handoverToHuman(ctx, customer, text, reason));

  // 1. Buttons and list picks
  if (c.kind === "button" || c.kind === "list") {
    const id = c.id;
    if (await handleBookingTap(ctx, customer, id)) return;
    if (await handleJobTap(ctx, customer, id)) return;
    if (id === IDS.browse) {
      const categories = await repo.listCategories(business.id);
      if (categories.length > 0) {
        await ctx.reply({
          type: "list",
          body: "What are you looking for?",
          button: "Categories",
          sections: [{ rows: categories.slice(0, 10).map((cat) => ({ id: IDS.category(cat.id), title: cat.name })) }],
        });
      } else {
        await sendProductList(ctx, await repo.shopProducts(business.id), "Here's what we have. Tap a product to order:");
      }
      return;
    }
    if (id.startsWith("cat:")) return sendProductList(ctx, await repo.shopProducts(business.id, id.slice(4)), "Tap a product to order:");
    if (id.startsWith("prod:") || id.startsWith("add:")) {
      const p = await repo.productById(business.id, id.slice(id.indexOf(":") + 1));
      if (!p) return sendMenu(ctx, "Sorry, that product isn't available any more.");
      if (state.step === "pick_product" && state.pendingQty) {
        await addToCart(ctx, customer, p, state.pendingQty);
        await clearFlow(ctx);
        return showCart(ctx, customer, `Added ${fmtQty(state.pendingQty)} × ${p.name}.`);
      }
      if (id.startsWith("prod:") && isOut(p)) return outOfStock(ctx, p);
      return askQuantity(ctx, p);
    }
    if (id.startsWith("notify:")) {
      const p = await repo.productById(business.id, id.slice(7));
      if (!p || !repo.requestStockAlert) return sendMenu(ctx, "Sorry, that product isn't available any more.");
      if (!isOut(p)) return askQuantity(ctx, p); // it came back in the meantime
      const created = await repo.requestStockAlert(business.id, customer.id, p.id);
      return ctx.reply({
        type: "text",
        text: created
          ? `🔔 Done! We'll message you here as soon as *${p.name}* is back in stock.`
          : `🔔 You're already on the list for *${p.name}*. We'll message you as soon as it's back.`,
      });
    }
    if (id === IDS.reorder) return reorder(ctx, customer);
    if (id === IDS.cart) return showCart(ctx, customer);
    if (id === IDS.emptyCart) {
      for (const l of await repo.cart(business.id, customer.id)) await repo.cartSet(business.id, customer.id, l.productId, 0);
      await clearFlow(ctx);
      return showCart(ctx, customer, "Done, your cart is empty.");
    }
    if (id === IDS.checkout) return startCheckout(ctx, customer);
    if (id === IDS.collection) return chooseCollection(ctx, customer);
    if (id === IDS.delivery) return chooseDelivery(ctx, customer);
    if (id.startsWith("area:")) {
      const { deliveryAreas } = await repo.shopSettings(business.id);
      const area = id === IDS.areaOther ? null : deliveryAreas[Number(id.slice(5))];
      await setState(ctx, { checkout: { ...state.checkout, fulfilment: "delivery", area: area?.name ?? null, fee: area ? area.fee : null } });
      return askAddress(ctx);
    }
    if (id === IDS.place) return placeOrder(ctx, customer);
    if (id === IDS.cancel) {
      await clearFlow(ctx);
      return ctx.reply({ type: "text", text: "No problem, your cart is saved. Type *cart* when you're ready." });
    }
    if (id === IDS.quote) {
      await setState(ctx, { step: "awaiting_quote_items" });
      return ctx.reply({
        type: "text",
        text: "📝 Please send the list of items and quantities you need in one message, for example:\n\n_50 bags cement 42.5_\n_20 rebar 12mm_\n_delivery to Tlokweng_",
      });
    }
    if (id === IDS.human) return handoverToHuman(ctx, customer, `👤 A member of the *${business.name}* team will reply to you here shortly.`, "asked to talk to a person");
    if (id === IDS.orders) return showOrders(ctx, customer);
    if (id === IDS.account) return showAccount(ctx, customer);
    return sendMenu(ctx);
  }

  // 2. A shared location while we're waiting for the delivery address
  if (c.kind === "location") {
    if (state.step === "checkout_address") {
      await setState(ctx, { checkout: { ...state.checkout, lat: c.lat, lng: c.lng, address: c.address ?? c.name ?? null } });
      return confirmCheckout(ctx, customer);
    }
    return sendMenu(ctx);
  }

  // 2b. The checkout form (WhatsApp Flow) was submitted
  if (c.kind === "flow") return checkoutFormAnswered(ctx, customer, c.responseJson);

  if (c.kind === "audio") return ctx.reply({ type: "text", text: "🎙️ Sorry, I couldn't listen to that voice note. Please type your message 🙏" });
  if (c.kind === "image") return handleCustomerImage(ctx, customer, c.mediaId, c.caption?.trim() || null);
  if (c.kind !== "text") return sendMenu(ctx);
  const text = c.text.trim();

  // Opting out of reminders and promotions (WhatsApp policy: must be easy)
  if (/^(stop|unsubscribe|opt out|stop messages)$/i.test(text)) {
    await repo.setOptOut(customer.id, true);
    return ctx.reply({ type: "text", text: `✅ Done. ${business.name} won't send you reminders or promotions any more. You can still message us any time. Reply *START* to get them again.` });
  }
  if (/^(start|subscribe)$/i.test(text)) {
    await repo.setOptOut(customer.id, false);
    return ctx.reply({ type: "text", text: `✅ You'll get updates and offers from ${business.name} again. Reply *STOP* any time to stop them.` });
  }

  // 3. Answers to a question we asked
  if (state.step === "awaiting_quote_items") {
    return handoverToHuman(ctx, customer, `Thank you! 📝 We've sent your list to the *${business.name}* team. They'll reply here with a quotation shortly.`, `asked for a quotation: “${text.slice(0, 200)}”`);
  }
  if (state.step === "awaiting_qty" && state.productId) {
    const qty = Number(text.replace(/[^\d.]/g, ""));
    if (/^\s*[\d.,]+\s*(bags?|pcs|units|x)?\s*$/i.test(text) && qty > 0) {
      const p = await repo.productById(business.id, state.productId);
      if (p) {
        await addToCart(ctx, customer, p, qty);
        await clearFlow(ctx);
        return showCart(ctx, customer, `Added ${fmtQty(qty)} × ${p.name}.`);
      }
    }
  }
  if (state.step === "checkout_address" && !parseStoreText(text)) {
    await setState(ctx, { checkout: { ...state.checkout, address: text.slice(0, 300) } });
    return confirmCheckout(ctx, customer);
  }

  // 4. Free text
  if (business.businessType && business.businessType !== "retail") {
    if (!state.step && (await handleJobText(ctx, customer, text))) return;
    if (await handleBookingText(ctx, customer, text)) return;
  }
  const it = await understand(ctx, text);
  switch (it.intent) {
    case "greeting":
      return sendMenu(ctx);
    case "thanks":
      return ctx.reply({ type: "text", text: `You're welcome! 🙏 *${business.name}*` });
    case "browse":
      return handleStore({ ...ctx, message: { ...message, content: { kind: "button", id: IDS.browse, title: "Browse products" } } });
    case "view_cart":
      return showCart(ctx, customer);
    case "checkout":
      return startCheckout(ctx, customer, it);
    case "order_status":
      return showOrders(ctx, customer);
    case "reorder":
      return reorder(ctx, customer);
    case "my_account":
      return showAccount(ctx, customer);
    case "request_quote":
      return handleStore({ ...ctx, message: { ...message, content: { kind: "button", id: IDS.quote, title: "Request a quote" } } });
    case "talk_to_human":
      return handoverToHuman(ctx, customer, `👤 A member of the *${business.name}* team will reply to you here shortly.`, "asked to talk to a person");

    case "remove_from_cart": {
      const lines = await repo.cart(business.id, customer.id);
      const removed = lines.filter((l) => it.items.some((i) => l.name.toLowerCase().includes(i.product.toLowerCase()) || i.product.toLowerCase().includes(l.name.toLowerCase())));
      for (const l of removed) await repo.cartSet(business.id, customer.id, l.productId, 0);
      return showCart(ctx, customer, removed.length ? `Removed ${removed.map((l) => l.name).join(", ")}.` : "I couldn't find that in your cart.");
    }

    case "add_to_cart":
    case "product_question": {
      if (it.items.length === 0) return sendMenu(ctx, "What would you like? Type a product name, or browse:");
      const added: string[] = [];
      for (const item of it.items.slice(0, 5)) {
        const matches = await repo.matchProducts(business.id, item.product, { shopOnly: true });
        const one = clearWinner(item.product, matches);

        if (matches.length === 0) {
          await ctx.reply({
            type: "buttons",
            body: `Sorry, I couldn't find "${item.product}" in our catalogue. Our team can check for you.`,
            buttons: [
              { id: IDS.human, title: "Talk to a person" },
              { id: IDS.browse, title: "Browse products" },
            ],
          });
          continue;
        }
        if (it.intent === "add_to_cart" && one && item.qty) {
          await addToCart(ctx, customer, one, item.qty);
          added.push(`${fmtQty(item.qty)} × ${one.name}`);
          continue;
        }
        if (it.intent === "add_to_cart" && one) return askQuantity(ctx, one);
        if (one && isOut(one)) {
          await outOfStock(ctx, one);
          continue;
        }
        if (one) {
          await ctx.reply({
            type: "buttons",
            body: productLine({ id: one.id, name: one.name, unit: one.unit, price: one.price, available: one.trackStock ? one.available : 1 }, curOf(ctx)),
            buttons: [
              { id: `add:${one.id}`, title: "🛒 Add to cart" },
              { id: IDS.browse, title: "Browse products" },
              { id: IDS.human, title: "Talk to a person" },
            ],
          });
          continue;
        }
        // several matches: let them choose
        if (it.intent === "add_to_cart" && item.qty) await setState(ctx, { step: "pick_product", pendingQty: item.qty });
        await sendProductList(
          ctx,
          matches.map((m) => ({ id: m.id, name: m.name, unit: m.unit, price: m.price, available: m.trackStock ? m.available : 1 })),
          `Which *${item.product}* would you like?`,
        );
        return;
      }
      if (added.length) return showCart(ctx, customer, `Added ${added.join(", ")}.`);
      return;
    }

    case "unclear":
      return it.reply ? ctx.reply({ type: "text", text: it.reply }) : sendMenu(ctx, "Sorry, I didn't quite get that 🙏");
  }
}
