import { alertMessage } from "@/lib/engine/alerts";
import type { OrderInfo, OutboundFile, PaymentMethod, Repo } from "@/lib/engine/types";
import type { Currency } from "@/lib/countries";
import { formatMoney } from "@/lib/money";
import { renderInvoicePdf } from "@/lib/pdf/invoice";
import type { OutboundMessage } from "@/lib/whatsapp/outbound";

/**
 * What happens to an order after the customer places it. Shared by WhatsApp (staff buttons and
 * messages) and the dashboard, so the customer always gets the same updates.
 */

export interface OrderDeps {
  repo: Repo;
  businessId: string;
  shopName: string;
  currency: Currency;
  now: Date;
  sendTo: (waId: string, msg: OutboundMessage) => Promise<boolean>;
  sendFileTo: (waId: string, file: OutboundFile, caption?: string) => Promise<boolean>;
}

export type OrderResult = { ok: true; order: OrderInfo; message: string; invoice?: { saleId: string; invoiceNo: string; pdf: Buffer | null } } | { ok: false; message: string };

export const ORDER_STATUS_LABEL: Record<OrderInfo["status"], string> = {
  pending_approval: "waiting for approval",
  confirmed: "confirmed",
  ready: "ready",
  out_for_delivery: "out for delivery",
  completed: "completed",
  rejected: "rejected",
  cancelled: "cancelled",
};

/** "💳 Pay now: <link>" when an online payment gateway is set up. */
async function payLine(deps: OrderDeps, o: OrderInfo): Promise<string[]> {
  try {
    const url = await deps.repo.createPaymentLink({ businessId: deps.businessId, customerId: o.customerId, kind: "order", targetId: o.id, amount: o.total, description: `order ${o.orderNo}` });
    return url ? ["", `💳 Pay now online: ${url}`, "or pay on " + (o.fulfilment === "delivery" ? "delivery." : "collection.")] : [];
  } catch (err) {
    console.error("payment link failed", err);
    return [];
  }
}

/** Delivery to an area that isn't on the shop's list: staff must set the fee when accepting. */
export function feeUnknown(o: OrderInfo): boolean {
  return o.fulfilment === "delivery" && o.deliveryArea === null && o.deliveryFee === 0;
}

const fmtQty = (n: number) => (Number.isInteger(n) ? String(n) : String(Number(n.toFixed(2))));

async function tellCustomer(deps: OrderDeps, o: OrderInfo, text: string): Promise<void> {
  if (!o.customerWaId) return; // ordered outside WhatsApp
  const conv = await deps.repo.conversationFor(deps.businessId, o.customerWaId);
  await deps.sendTo(o.customerWaId, alertMessage({ lastInboundAt: conv.lastInboundAt }, deps.now, deps.shopName, text));
}

function guard(o: OrderInfo | null, allowed: OrderInfo["status"][]): string | null {
  if (!o) return "Order not found.";
  if (!allowed.includes(o.status)) return `${o.orderNo} is ${ORDER_STATUS_LABEL[o.status]}.`;
  return null;
}

export async function acceptOrder(deps: OrderDeps, orderId: string, userId: string, fee: number | null): Promise<OrderResult> {
  const before = await deps.repo.orderById(orderId);
  const problem = guard(before, ["pending_approval"]);
  if (problem) return { ok: false, message: problem };
  if (feeUnknown(before!) && fee === null) return { ok: false, message: `Set the delivery fee for ${before!.orderNo} first.` };

  const o = await deps.repo.approveOrder(orderId, userId, fee);
  const delivery =
    o.fulfilment === "delivery"
      ? `Delivery${o.deliveryArea ? ` to ${o.deliveryArea}` : ""}: ${o.deliveryFee ? formatMoney(o.deliveryFee, deps.currency) : "free"}`
      : "Collection from the shop";
  await tellCustomer(
    deps,
    o,
    [
      `✅ Your order *${o.orderNo}* is confirmed!`,
      ...o.items.map((i) => `${fmtQty(i.qty)} × ${i.description}`),
      delivery,
      `*Total ${formatMoney(o.total, deps.currency)}*`,
      "",
      o.fulfilment === "delivery" ? "We'll tell you when it's on its way." : "We'll tell you when it's ready to collect.",
      ...(await payLine(deps, o)),
    ].join("\n"),
  );
  return { ok: true, order: o, message: `✅ ${o.orderNo} accepted (${formatMoney(o.total, deps.currency)}). ${o.customerName} has been told.` };
}

export async function rejectOrder(deps: OrderDeps, orderId: string, userId: string, reason: string): Promise<OrderResult> {
  const before = await deps.repo.orderById(orderId);
  const problem = guard(before, ["pending_approval"]);
  if (problem) return { ok: false, message: problem };
  const o = await deps.repo.rejectOrder(orderId, userId, reason);
  await tellCustomer(deps, o, `😔 Sorry, we can't accept your order *${o.orderNo}*: ${reason}.\nReply here if you'd like help with an alternative.`);
  return { ok: true, order: o, message: `❌ ${o.orderNo} rejected. ${o.customerName} has been told.` };
}

export async function updateOrderStatus(deps: OrderDeps, orderId: string, status: "ready" | "out_for_delivery" | "cancelled"): Promise<OrderResult> {
  const before = await deps.repo.orderById(orderId);
  const problem = guard(before, ["confirmed", "ready", "out_for_delivery"]);
  if (problem) return { ok: false, message: problem };
  const o = await deps.repo.setOrderStatus(orderId, status);
  const text =
    status === "ready"
      ? o.fulfilment === "collection"
        ? `📦 Your order *${o.orderNo}* is ready to collect at *${deps.shopName}*. Total ${formatMoney(o.total, deps.currency)}.`
        : `📦 Your order *${o.orderNo}* is packed and will be on its way soon.`
      : status === "out_for_delivery"
        ? `🚚 Your order *${o.orderNo}* is on its way! Total to pay: ${formatMoney(o.total, deps.currency)}.`
        : `❌ Your order *${o.orderNo}* has been cancelled. Reply here if you have questions.`;
  await tellCustomer(deps, o, text);
  return { ok: true, order: o, message: `${o.orderNo} is now ${ORDER_STATUS_LABEL[o.status]}. ${o.customerName} has been told.` };
}

/** Delivered/collected and paid (or on account): becomes a sale; the invoice goes to the customer. */
export async function completeOrder(deps: OrderDeps, orderId: string, userId: string, method: PaymentMethod): Promise<OrderResult> {
  const before = await deps.repo.orderById(orderId);
  const problem = guard(before, ["confirmed", "ready", "out_for_delivery"]);
  if (problem) return { ok: false, message: problem };

  // Paid online before delivery: the payment is already on the customer's account, so the sale goes
  // "on account" and the two cancel out (no money is counted twice).
  const sale = await deps.repo.completeOrder(orderId, userId, before!.paidOnline ? "credit" : method);
  const o = (await deps.repo.orderById(orderId))!;
  let pdf: Buffer | null = null;
  try {
    pdf = await renderInvoicePdf(await deps.repo.invoiceData(sale.id));
  } catch (err) {
    console.error("order invoice pdf failed", sale.id, err);
  }
  if (o.customerWaId) {
    await tellCustomer(deps, o, `🙏 Thank you for shopping with *${deps.shopName}*! Your invoice for order ${o.orderNo} is ${sale.invoiceNo} (${formatMoney(sale.total, deps.currency)}).`);
    if (pdf) await deps.sendFileTo(o.customerWaId, { data: pdf, filename: `${sale.invoiceNo}.pdf`, mimeType: "application/pdf" }, `${sale.invoiceNo} · ${formatMoney(sale.total, deps.currency)}`);
  }
  return {
    ok: true,
    order: o,
    message: `✅ ${o.orderNo} completed: invoice *${sale.invoiceNo}* (${formatMoney(sale.total, deps.currency)})${o.customerWaId ? " sent to the customer" : ""}.`,
    invoice: { saleId: sale.id, invoiceNo: sale.invoiceNo, pdf },
  };
}

/** One-line description for staff lists. */
export function orderLine(o: OrderInfo, cur: Currency): string {
  const where = o.fulfilment === "delivery" ? `🚚 ${o.deliveryArea ?? o.deliveryAddress ?? "delivery"}` : "🏪 collect";
  return `*${o.orderNo}* · ${o.customerName} · ${formatMoney(o.total, cur)} · ${where} · ${ORDER_STATUS_LABEL[o.status]}`;
}

/** Google Maps link for a shared location, or a search for the typed address. */
export function mapLink(o: OrderInfo): string | null {
  if (o.deliveryLat !== null && o.deliveryLng !== null) return `https://maps.google.com/?q=${o.deliveryLat},${o.deliveryLng}`;
  if (o.deliveryAddress) return `https://maps.google.com/?q=${encodeURIComponent(o.deliveryAddress)}`;
  return null;
}

/** Hands a delivery to a driver: the driver gets everything needed on WhatsApp; the customer is told. */
export async function assignDriver(deps: OrderDeps, orderId: string, driver: { userId: string; name: string; waId: string; lastInboundAt: string | null }): Promise<OrderResult> {
  const before = await deps.repo.orderById(orderId);
  const problem = guard(before, ["confirmed", "ready"]);
  if (problem) return { ok: false, message: problem };
  if (before!.fulfilment !== "delivery") return { ok: false, message: `${before!.orderNo} is for collection, not delivery.` };

  const o = await deps.repo.assignDriver(orderId, driver.userId);
  const map = mapLink(o);
  const text = [
    `🚚 *Delivery ${o.orderNo}* for you`,
    "",
    ...o.items.map((i) => `${fmtQty(i.qty)} × ${i.description}`),
    "",
    `👤 ${o.customerName}${o.customerWaId ? ` · +${o.customerWaId}` : ""}`,
    `📍 ${[o.deliveryArea, o.deliveryAddress].filter(Boolean).join(": ") || "Address: ask the customer"}`,
    ...(map ? [map] : []),
    `💵 Collect *${formatMoney(o.total, deps.currency)}* unless it's on account.`,
  ].join("\n");
  const conv = await deps.repo.conversationFor(deps.businessId, driver.waId);
  const msg = alertMessage({ lastInboundAt: conv.lastInboundAt }, deps.now, deps.shopName, text, [
    { id: `drv:pick:${o.id}`, title: "📦 Picked up" },
    { id: `drv:done:${o.id}`, title: "✅ Delivered" },
  ]);
  const reached = await deps.sendTo(driver.waId, msg);
  await tellCustomer(deps, o, `🚚 *${driver.name.split(" ")[0]}* will deliver your order *${o.orderNo}*. We'll let you know when it's on its way.`);
  return { ok: true, order: o, message: `🚚 ${o.orderNo} assigned to ${driver.name}${reached ? "" : " (couldn't reach them on WhatsApp: tell them yourself)"}.` };
}

/** Driver collected the goods from the shop: the customer hears it's on its way. */
export async function driverPickedUp(deps: OrderDeps, orderId: string): Promise<OrderResult> {
  const r = await updateOrderStatus(deps, orderId, "out_for_delivery");
  if (r.ok) await deps.repo.markPickedUp(orderId);
  return r;
}
