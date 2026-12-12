import { countryOf, curOf } from "@/lib/engine/currency";
import { methodName } from "@/lib/countries";
import type { Interpretation } from "@/lib/ai/intent";
import type { Context, OrderInfo, PaymentMethod, PendingAction } from "@/lib/engine/types";
import { formatMoney, parseMoney } from "@/lib/money";
import { acceptOrder, assignDriver, completeOrder, feeUnknown, orderLine, rejectOrder, updateOrderStatus, type OrderDeps, type OrderResult } from "@/lib/orders/service";
import type { Button } from "@/lib/whatsapp/outbound";

/**
 * Staff handling customer orders on WhatsApp: the buttons on order alerts, follow-up questions
 * (delivery fee, rejection reason, payment method) and the same actions typed in words.
 */

const REJECT_REASONS = ["Out of stock", "We can't deliver to that area", "We're closed / too busy today"];
/** The payment choices for this shop's country (a WhatsApp list has room for 10). */
function payChoices(ctx: Context): { id: PaymentMethod; title: string }[] {
  const c = countryOf(ctx);
  const choices: { id: PaymentMethod; title: string }[] = [
    { id: "cash", title: "Cash" },
    { id: "card", title: "Card" },
    ...c.mobileMoney.map((m) => ({ id: m, title: methodName(m, c).slice(0, 24) })),
    { id: "eft", title: "EFT / bank transfer" },
    { id: "credit", title: "On account (credit)" },
  ];
  return choices.slice(0, 10);
}

function deps(ctx: Context): OrderDeps {
  return { repo: ctx.repo, businessId: ctx.business.id, shopName: ctx.business.name, currency: curOf(ctx), now: ctx.now, sendTo: ctx.sendTo, sendFileTo: ctx.sendFileTo };
}

const userId = (ctx: Context) => (ctx.party.kind === "staff" ? ctx.party.user.id : "");

/** "45", "ord45", "ORD-00045" → "ORD-00045" */
export function normaliseOrderNo(raw: string | null): string | null {
  const digits = raw?.match(/\d+/)?.[0];
  return digits ? `ORD-${digits.padStart(5, "0")}` : null;
}

export function statusButtons(o: OrderInfo): Button[] {
  const ready = { id: `ord:rdy:${o.id}`, title: "📦 Ready" };
  const done = { id: `ord:done:${o.id}`, title: o.fulfilment === "delivery" ? "✅ Delivered" : "✅ Collected" };
  if (o.fulfilment === "delivery") {
    if (o.status === "out_for_delivery") return [done];
    const second = o.driverId ? { id: `ord:out:${o.id}`, title: "🚚 Out for delivery" } : { id: `ord:drv:${o.id}`, title: "🚚 Assign driver" };
    return [o.status === "ready" ? { id: `ord:out:${o.id}`, title: "🚚 Out for delivery" } : ready, second, done].filter((b, i, all) => all.findIndex((x) => x.id === b.id) === i);
  }
  return o.status === "ready" ? [done, { id: `ord:can:${o.id}`, title: "❌ Cancel order" }] : [ready, done];
}

async function report(ctx: Context, r: OrderResult) {
  if (!r.ok) {
    await ctx.reply({ type: "text", text: `⚠️ ${r.message}` });
    return;
  }
  if (r.invoice?.pdf) {
    await ctx.replyFile({ data: r.invoice.pdf, filename: `${r.invoice.invoiceNo}.pdf`, mimeType: "application/pdf" }, r.invoice.invoiceNo);
  }
  const active = ["confirmed", "ready", "out_for_delivery"].includes(r.order.status);
  await ctx.reply(active ? { type: "buttons", body: `${r.message}\n\nNext step for ${r.order.orderNo}:`, buttons: statusButtons(r.order) } : { type: "text", text: r.message });
}

async function startAccept(ctx: Context, o: OrderInfo, fee: number | null) {
  if (feeUnknown(o) && fee === null) {
    await ctx.repo.savePending(ctx.business.id, userId(ctx), "order_fee", { orderId: o.id });
    await ctx.reply({
      type: "text",
      text: `🚚 What's the delivery fee for *${o.orderNo}*${o.deliveryAddress ? ` to ${o.deliveryAddress}` : ""}? Reply with an amount, e.g. *150* (or *0* for free).`,
    });
    return;
  }
  await report(ctx, await acceptOrder(deps(ctx), o.id, userId(ctx), fee));
}

async function askRejectReason(ctx: Context, o: OrderInfo) {
  await ctx.reply({
    type: "list",
    body: `Why can't you accept *${o.orderNo}*? The customer will see this.`,
    button: "Choose reason",
    sections: [
      {
        rows: [
          ...REJECT_REASONS.map((r, i) => ({ id: `ord:rr:${o.id}:${i}`, title: r })),
          { id: `ord:rr:${o.id}:other`, title: "Another reason", description: "Type it after choosing" },
        ],
      },
    ],
  });
}

async function askPayment(ctx: Context, o: OrderInfo) {
  if (o.paidOnline) {
    await report(ctx, await completeOrder(deps(ctx), o.id, userId(ctx), "credit"));
    return;
  }
  await ctx.reply({
    type: "list",
    body: `How did ${o.customerName} pay for *${o.orderNo}* (${formatMoney(o.total, curOf(ctx))})?`,
    button: "Payment method",
    sections: [{ rows: payChoices(ctx).map((p) => ({ id: `ord:paid:${o.id}:${p.id}`, title: p.title })) }],
  });
}

/** Buttons and list picks starting with "ord:". Returns false if it isn't one. */
export async function handleOrderButton(ctx: Context, id: string): Promise<boolean> {
  if (!id.startsWith("ord:")) return false;
  const [, action, orderId, extra] = id.split(":");
  const o = await ctx.repo.orderById(orderId);
  if (!o) {
    await ctx.reply({ type: "text", text: "That order can't be found any more." });
    return true;
  }
  switch (action) {
    case "acc":
      await startAccept(ctx, o, null);
      break;
    case "rej":
      if (o.status !== "pending_approval") await ctx.reply({ type: "text", text: `${o.orderNo} has already been handled.` });
      else await askRejectReason(ctx, o);
      break;
    case "rr":
      if (extra === "other") {
        await ctx.repo.savePending(ctx.business.id, userId(ctx), "order_reject", { orderId: o.id });
        await ctx.reply({ type: "text", text: `Type the reason for rejecting *${o.orderNo}*. The customer will see it.` });
      } else {
        await report(ctx, await rejectOrder(deps(ctx), o.id, userId(ctx), REJECT_REASONS[Number(extra)] ?? "Unavailable"));
      }
      break;
    case "rdy":
      await report(ctx, await updateOrderStatus(deps(ctx), o.id, "ready"));
      break;
    case "out":
      await report(ctx, await updateOrderStatus(deps(ctx), o.id, "out_for_delivery"));
      break;
    case "can":
      await report(ctx, await updateOrderStatus(deps(ctx), o.id, "cancelled"));
      break;
    case "done":
      await askPayment(ctx, o);
      break;
    case "paid":
      await report(ctx, await completeOrder(deps(ctx), o.id, userId(ctx), extra as PaymentMethod));
      break;
    case "drv": {
      const drivers = await ctx.repo.staffToAlert(ctx.business.id, ["driver"]);
      if (drivers.length === 0) {
        await ctx.reply({ type: "text", text: "You haven't added any drivers yet. Add them in the dashboard under Staff with the role *driver*." });
        break;
      }
      await ctx.reply({
        type: "list",
        body: `Who is delivering *${o.orderNo}*?`,
        button: "Choose driver",
        sections: [{ rows: drivers.slice(0, 10).map((d) => ({ id: `ord:drvset:${o.id}:${d.userId}`, title: d.name })) }],
      });
      break;
    }
    case "drvset": {
      const driver = (await ctx.repo.staffToAlert(ctx.business.id, ["driver"])).find((d) => d.userId === extra);
      if (!driver) await ctx.reply({ type: "text", text: "That driver can't be found." });
      else await report(ctx, await assignDriver(deps(ctx), o.id, driver));
      break;
    }
    default:
      return false;
  }
  return true;
}

/** Replies to "what's the delivery fee?" and "type the reason". Returns false if not one of ours. */
export async function continueOrderPending(ctx: Context, pending: PendingAction, text: string): Promise<boolean> {
  if (pending.kind !== "order_fee" && pending.kind !== "order_reject") return false;
  const { orderId } = pending.payload as { orderId: string };
  if (pending.kind === "order_fee") {
    const fee = /^\s*(free|none)\s*$/i.test(text) ? 0 : parseMoney(text, curOf(ctx));
    if (fee === null) return false;
    await ctx.repo.clearPending(userId(ctx));
    await report(ctx, await acceptOrder(deps(ctx), orderId, userId(ctx), fee));
    return true;
  }
  if (!text.trim() || text.length > 200) return false;
  await ctx.repo.clearPending(userId(ctx));
  await report(ctx, await rejectOrder(deps(ctx), orderId, userId(ctx), text.trim()));
  return true;
}

/** "accept ORD-45", "ORD-45 delivered, paid cash", "any new orders?" */
export async function handleOrderIntent(ctx: Context, it: Interpretation): Promise<void> {
  if (it.intent === "list_orders") {
    const open = await ctx.repo.openOrders(ctx.business.id);
    if (open.length === 0) {
      await ctx.reply({ type: "text", text: "No open orders right now. 🎉" });
      return;
    }
    const waiting = open.filter((o) => o.status === "pending_approval");
    await ctx.reply({
      type: "text",
      text: [
        `📦 *Open orders (${open.length})*`,
        "",
        ...open.map((o) => orderLine(o, curOf(ctx))),
        ...(waiting.length ? ["", `Reply *accept ${waiting[0].orderNo}* or *reject ${waiting[0].orderNo}*.`] : []),
      ].join("\n"),
    });
    return;
  }

  const orderNo = normaliseOrderNo(it.order_no);
  const o = orderNo ? await ctx.repo.findOrder(ctx.business.id, orderNo) : null;
  if (!o) {
    await ctx.reply({ type: "text", text: orderNo ? `I couldn't find order *${orderNo}*.` : "Which order? For example: *accept ORD-00045*" });
    return;
  }
  switch (it.order_action) {
    case "accept":
      return startAccept(ctx, o, it.amount !== null ? Math.round(it.amount * 100) : null);
    case "reject":
      if (it.reason) return report(ctx, await rejectOrder(deps(ctx), o.id, userId(ctx), it.reason));
      return askRejectReason(ctx, o);
    case "ready":
      return report(ctx, await updateOrderStatus(deps(ctx), o.id, "ready"));
    case "out_for_delivery":
      return report(ctx, await updateOrderStatus(deps(ctx), o.id, "out_for_delivery"));
    case "cancel":
      return report(ctx, await updateOrderStatus(deps(ctx), o.id, "cancelled"));
    case "delivered":
      if (it.payment_method) return report(ctx, await completeOrder(deps(ctx), o.id, userId(ctx), it.payment_method));
      return askPayment(ctx, o);
    default:
      await ctx.reply({ type: "buttons", body: orderLine(o, curOf(ctx)), buttons: o.status === "pending_approval" ? [{ id: `ord:acc:${o.id}`, title: "✅ Accept" }, { id: `ord:rej:${o.id}`, title: "❌ Reject" }] : statusButtons(o) });
  }
}
