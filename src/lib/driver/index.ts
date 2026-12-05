import { alertStaff } from "@/lib/engine/alerts";
import type { Context, PaymentMethod } from "@/lib/engine/types";
import { formatPula } from "@/lib/money";
import { completeOrder, driverPickedUp, mapLink, type OrderDeps } from "@/lib/orders/service";

/**
 * Drivers on WhatsApp: only the deliveries assigned to them.
 * Picked up → customer told it's on its way. Delivered → how it was paid → invoice to the customer
 * → optional photo as proof, and the owner/managers are told.
 */

const PAY: { id: PaymentMethod; title: string }[] = [
  { id: "cash", title: "Cash" },
  { id: "card", title: "Card" },
  { id: "orange_money", title: "Orange Money" },
  { id: "myzaka", title: "MyZaka" },
  { id: "smega", title: "Smega" },
  { id: "eft", title: "EFT / already paid" },
  { id: "credit", title: "On account" },
];

export async function handleDriver(ctx: Context): Promise<void> {
  if (ctx.party.kind !== "staff") return;
  const driver = ctx.party.user;
  const { repo, business, message } = ctx;
  const c = message.content;
  const deps: OrderDeps = { repo, businessId: business.id, shopName: business.name, now: ctx.now, sendTo: ctx.sendTo, sendFileTo: ctx.sendFileTo };

  const mine = async (orderId: string) => {
    const o = await repo.orderById(orderId);
    return o && o.driverId === driver.id ? o : null;
  };

  const finish = async (orderId: string, orderNo: string, customerName: string, total: number, method: PaymentMethod, how: string) => {
    const r = await completeOrder(deps, orderId, driver.id, method);
    if (!r.ok) {
      await ctx.reply({ type: "text", text: `⚠️ ${r.message}` });
      return;
    }
    await repo.savePending(business.id, driver.id, "delivery_proof", { orderId, orderNo });
    await ctx.reply({ type: "text", text: `✅ ${orderNo} delivered. Invoice ${r.invoice?.invoiceNo} sent to the customer.\n📸 If you can, send a photo of the delivered goods.` });
    await alertStaff(ctx, {
      roles: ["owner", "manager"],
      text: `✅ ${driver.name} delivered *${orderNo}* to ${customerName}: ${formatPula(total)}, ${how}. Invoice ${r.invoice?.invoiceNo}.`,
    });
  };

  // Photo after a delivery
  if (c.kind === "image") {
    const pending = await repo.getPending(driver.id);
    if (pending?.kind === "delivery_proof") {
      const { orderId, orderNo } = pending.payload as { orderId: string; orderNo: string };
      await repo.setDeliveryProof(orderId, c.mediaId);
      await repo.clearPending(driver.id);
      await ctx.reply({ type: "text", text: `📸 Thanks! Photo saved for ${orderNo}.` });
      return;
    }
  }

  if (c.kind === "button" || c.kind === "list") {
    const [, action, orderId, extra] = c.id.split(":");
    if (c.id.startsWith("drv:")) {
      const o = await mine(orderId);
      if (!o) {
        await ctx.reply({ type: "text", text: "That delivery isn't assigned to you any more." });
        return;
      }
      if (action === "pick") {
        const r = await driverPickedUp(deps, o.id);
        await ctx.reply(
          r.ok
            ? { type: "buttons", body: `👍 ${o.orderNo} is on its way. The customer has been told.`, buttons: [{ id: `drv:done:${o.id}`, title: "✅ Delivered" }] }
            : { type: "text", text: `⚠️ ${r.message}` },
        );
        return;
      }
      if (action === "done" && o.paidOnline) {
        await finish(o.id, o.orderNo, o.customerName, o.total, "credit", "paid online earlier");
        return;
      }
      if (action === "done") {
        await ctx.reply({
          type: "list",
          body: `How did ${o.customerName} pay for *${o.orderNo}* (${formatPula(o.total)})?`,
          button: "Payment",
          sections: [{ rows: PAY.map((p) => ({ id: `drv:paid:${o.id}:${p.id}`, title: p.title })) }],
        });
        return;
      }
      if (action === "paid") {
        await finish(o.id, o.orderNo, o.customerName, o.total, extra as PaymentMethod, PAY.find((p) => p.id === extra)?.title ?? extra);
        return;
      }
    }
  }

  // Anything else: show today's deliveries
  const list = await repo.driverOrders(driver.id);
  if (list.length === 0) {
    await ctx.reply({ type: "text", text: `Dumela ${driver.name.split(" ")[0]} 👋 You have no deliveries right now. You'll get a message when one is assigned to you.` });
    return;
  }
  for (const o of list.slice(0, 5)) {
    const map = mapLink(o);
    await ctx.reply({
      type: "buttons",
      body: [
        `🚚 *${o.orderNo}* · ${o.customerName}${o.customerWaId ? ` · +${o.customerWaId}` : ""}`,
        `📍 ${[o.deliveryArea, o.deliveryAddress].filter(Boolean).join(": ") || "ask the customer"}`,
        ...(map ? [map] : []),
        `💵 ${formatPula(o.total)} · ${o.status === "out_for_delivery" ? "on the way" : "to pick up"}`,
      ].join("\n"),
      buttons: o.status === "out_for_delivery" ? [{ id: `drv:done:${o.id}`, title: "✅ Delivered" }] : [{ id: `drv:pick:${o.id}`, title: "📦 Picked up" }, { id: `drv:done:${o.id}`, title: "✅ Delivered" }],
    });
  }
}
