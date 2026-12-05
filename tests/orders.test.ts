import { describe, expect, it } from "vitest";
import { parseCommand } from "@/lib/office";
import { normaliseOrderNo } from "@/lib/office/orders";
import { CUSTOMER, fakeShop, OWNER } from "./fake-shop";

async function placeOrder(shop: ReturnType<typeof fakeShop>, how: "collect" | "area" | "other" = "area") {
  await shop.say(CUSTOMER, "add 30 cement 42.5");
  await shop.tap(CUSTOMER, "co:start");
  if (how === "collect") await shop.tap(CUSTOMER, "co:collect");
  else {
    await shop.tap(CUSTOMER, "co:delivery");
    await shop.pick(CUSTOMER, how === "area" ? "area:0" : "area:other");
    await shop.say(CUSTOMER, "Plot 9, somewhere");
  }
  await shop.tap(CUSTOMER, "co:place");
  return shop.orders.at(-1)!;
}

describe("staff handling orders on WhatsApp", () => {
  it("accept → out for delivery → delivered & paid: customer kept informed, invoice to both", async () => {
    const shop = fakeShop();
    const o = await placeOrder(shop);
    await shop.tap(OWNER, `ord:acc:${o.id}`, "✅ Accept");
    expect(shop.orders[0].status).toBe("confirmed");
    expect(shop.sentTo(CUSTOMER).at(-1)).toContain("✅ Your order *ORD-00001* is confirmed!");
    expect(shop.sentTo(CUSTOMER).at(-1)).toContain("*Total P3,000.00*");
    expect(shop.lastText()).toContain("✅ ORD-00001 accepted (P3,000.00)");
    expect(shop.last().type).toBe("buttons");

    await shop.tap(OWNER, `ord:out:${o.id}`, "🚚 Out for delivery");
    expect(shop.sentTo(CUSTOMER).at(-1)).toContain("🚚 Your order *ORD-00001* is on its way! Total to pay: P3,000.00.");

    await shop.tap(OWNER, `ord:done:${o.id}`, "✅ Delivered");
    expect(shop.last().type).toBe("list");
    await shop.pick(OWNER, `ord:paid:${o.id}:cash`, "Cash");
    expect(shop.orders[0].status).toBe("completed");
    expect(shop.sales).toHaveLength(1);
    expect(shop.sales[0]).toMatchObject({ method: "cash" });
    expect(shop.files.filter((f) => f.to === CUSTOMER).map((f) => f.filename)).toEqual(["INV-00001.pdf"]);
    expect(shop.files.filter((f) => f.to === OWNER).map((f) => f.filename)).toEqual(["INV-00001.pdf"]);
    expect(shop.lastText()).toContain("✅ ORD-00001 completed: invoice *INV-00001*");
  });

  it("asks staff for the delivery fee when the area wasn't on the list", async () => {
    const shop = fakeShop();
    const o = await placeOrder(shop, "other");
    await shop.tap(OWNER, `ord:acc:${o.id}`);
    expect(shop.lastText()).toContain("What's the delivery fee for *ORD-00001* to Plot 9, somewhere?");
    expect(shop.orders[0].status).toBe("pending_approval");
    await shop.say(OWNER, "200");
    expect(shop.orders[0]).toMatchObject({ status: "confirmed", deliveryFee: 20000, total: 305000 });
    expect(shop.sentTo(CUSTOMER).at(-1)).toContain("Delivery: P200.00");
  });

  it("rejects with a reason the customer sees", async () => {
    const shop = fakeShop();
    const o = await placeOrder(shop, "collect");
    await shop.tap(OWNER, `ord:rej:${o.id}`);
    await shop.pick(OWNER, `ord:rr:${o.id}:0`, "Out of stock");
    expect(shop.orders[0]).toMatchObject({ status: "rejected", rejectReason: "Out of stock" });
    expect(shop.sentTo(CUSTOMER).at(-1)).toContain("we can't accept your order *ORD-00001*: Out of stock.");
  });

  it("rejects with a typed reason", async () => {
    const shop = fakeShop();
    const o = await placeOrder(shop, "collect");
    await shop.tap(OWNER, `ord:rej:${o.id}`);
    await shop.pick(OWNER, `ord:rr:${o.id}:other`);
    await shop.say(OWNER, "Truck is broken until Monday");
    expect(shop.sentTo(CUSTOMER).at(-1)).toContain("Truck is broken until Monday");
  });

  it("works in words without AI, and refuses double handling", async () => {
    const shop = fakeShop();
    await placeOrder(shop, "collect");
    await shop.say(OWNER, "orders");
    expect(shop.lastText()).toContain("📦 *Open orders (1)*");
    expect(shop.lastText()).toContain("*ORD-00001* · Tumelo · P2,850.00 · 🏪 collect · waiting for approval");
    await shop.say(OWNER, "accept ord 1");
    expect(shop.orders[0].status).toBe("confirmed");
    await shop.say(OWNER, "accept ORD-00001");
    expect(shop.lastText()).toContain("⚠️ ORD-00001 is confirmed.");
    await shop.say(OWNER, "ord-1 ready");
    expect(shop.sentTo(CUSTOMER).at(-1)).toContain("is ready to collect at *Molefe Hardware*");
    await shop.say(OWNER, "ord-1 collected, paid orange money");
    expect(shop.sales[0]).toMatchObject({ method: "orange_money" });
  });

  it("parses order commands", () => {
    expect(parseCommand("accept ORD-00045 delivery 150")).toMatchObject({ intent: "order_action", order_action: "accept", amount: 150 });
    expect(parseCommand("reject ord 45 no stock")).toMatchObject({ intent: "order_action", order_action: "reject", reason: "no stock" });
    expect(parseCommand("ORD-45 out for delivery")).toMatchObject({ intent: "order_action", order_action: "out_for_delivery" });
    expect(normaliseOrderNo("ord 45")).toBe("ORD-00045");
  });
});

describe("purchase orders on WhatsApp", () => {
  it("owner/manager can mark a purchase order received; staff can't", async () => {
    const shop = fakeShop();
    await shop.say(OWNER, "received po 1");
    expect(shop.lastText()).toContain("✅ PO-00001 from Builders Depot received: 2 products added to stock");
    await shop.say(OWNER, "received PO-00009");
    expect(shop.lastText()).toContain("couldn't find purchase order *PO-00009*");
    await shop.say("26771000001", "received PO-00001");
    expect(shop.lastText()).toContain("Only an owner or manager");
  });
});

describe("drivers", () => {
  it("assign → driver picks up → delivered & paid → invoice to customer → photo proof → owner told", async () => {
    const { DRIVER } = await import("./fake-shop");
    const shop = fakeShop();
    const o = await placeOrder(shop);
    await shop.tap(OWNER, `ord:acc:${o.id}`);
    const btns = shop.last();
    expect(btns.type === "buttons" && btns.buttons.map((b) => b.title)).toEqual(["📦 Ready", "🚚 Assign driver", "✅ Delivered"]);

    await shop.tap(OWNER, `ord:drv:${o.id}`);
    expect(shop.last().type).toBe("list");
    await shop.pick(OWNER, `ord:drvset:${o.id}:u3`, "Thabo Driver");
    const job = shop.sentTo(DRIVER).at(-1)!;
    expect(job).toContain("🚚 *Delivery ORD-00001* for you");
    expect(job).toContain("📍 Tlokweng: Plot 9, somewhere");
    expect(job).toContain("https://maps.google.com/?q=Plot%209%2C%20somewhere");
    expect(job).toContain("💵 Collect *P3,000.00*");
    expect(shop.sentTo(CUSTOMER).at(-1)).toContain("*Thabo* will deliver your order *ORD-00001*");

    await shop.tap(DRIVER, `drv:pick:${o.id}`);
    expect(shop.sentTo(CUSTOMER).at(-1)).toContain("is on its way!");
    await shop.tap(DRIVER, `drv:done:${o.id}`);
    await shop.pick(DRIVER, `drv:paid:${o.id}:orange_money`, "Orange Money");
    expect(shop.sales[0]).toMatchObject({ method: "orange_money" });
    expect(shop.files.filter((f) => f.to === CUSTOMER).map((f) => f.filename)).toEqual(["INV-00001.pdf"]);
    expect(shop.sentTo(OWNER).at(-1)).toContain("✅ Thabo Driver delivered *ORD-00001*");
    await shop.say(DRIVER, { kind: "image", mediaId: "MEDIA123" });
    expect(shop.proofs.get(o.id)).toBe("MEDIA123");
    expect(shop.sentTo(DRIVER).at(-1)).toContain("Photo saved for ORD-00001");
  });

  it("drivers only see their own deliveries and can't act on others", async () => {
    const { DRIVER } = await import("./fake-shop");
    const shop = fakeShop();
    const o = await placeOrder(shop);
    await shop.say(DRIVER, "hi");
    expect(shop.lastText()).toContain("You have no deliveries right now");
    await shop.tap(DRIVER, `drv:pick:${o.id}`);
    expect(shop.lastText()).toContain("isn't assigned to you");
    await shop.say(DRIVER, "sold 2 cement cash"); // no back-office powers
    expect(shop.sales).toHaveLength(0);
  });
});

describe("online payment links", () => {
  it("order confirmations include a pay link; an order paid online completes without asking how it was paid", async () => {
    const shop = fakeShop({ payments: true });
    const o = await placeOrder(shop, "collect");
    await shop.tap(OWNER, `ord:acc:${o.id}`);
    expect(shop.sentTo(CUSTOMER).at(-1)).toContain("💳 Pay now online: https://pay.test/PAY-1");
    expect(shop.paymentLinks[0]).toMatchObject({ kind: "order", amount: 285000, targetId: o.id });

    shop.orders[0].paidOnline = true; // the gateway confirmed payment
    await shop.tap(OWNER, `ord:done:${o.id}`);
    expect(shop.sales[0]).toMatchObject({ method: "credit" }); // payment already on account → nets to zero
    expect(shop.lastText()).toContain("completed: invoice");
  });

  it("no gateway configured → no links", async () => {
    const shop = fakeShop();
    const o = await placeOrder(shop, "collect");
    await shop.tap(OWNER, `ord:acc:${o.id}`);
    expect(shop.sentTo(CUSTOMER).at(-1)).not.toContain("Pay now");
  });

  it("customers who owe get a pay link under “my balance”", async () => {
    const shop = fakeShop({ payments: true });
    shop.customers.push({ id: `wc-${CUSTOMER}`, name: "Tumelo", balance: 25000, creditLimit: 0 });
    await shop.say(CUSTOMER, "my balance");
    expect(shop.lastText()).toContain("You owe *P250.00*");
    expect(shop.lastText()).toContain("💳 Pay now online: https://pay.test/PAY-1");
  });
});
