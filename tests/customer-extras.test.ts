import { describe, expect, it } from "vitest";
import { parseStoreText } from "@/lib/store";
import { backInStockMessage } from "@/lib/store/back-in-stock";
import { CUSTOMER, FakeAI, fakeShop, OWNER, STAFF } from "./fake-shop";

const RESTOCK = "received 20 cement 32.5 from builders depot";
const restockAi = () =>
  new FakeAI({ [RESTOCK]: { intent: "stock_in", items: [{ product: "Cement 32.5N 50kg", qty: 20, unit_price: null }], supplier: "Builders Depot" } });

function soldOut(shop: ReturnType<typeof fakeShop>) {
  const p = shop.products.find((x) => x.id === "p2")!;
  p.onHand = 0;
  p.available = 0;
}

describe("back-in-stock alerts", () => {
  it("customer asks to be told; stock arrives on WhatsApp; they get one message with an Order button", async () => {
    const shop = fakeShop({ ai: restockAi() });
    soldOut(shop);
    await shop.pick(CUSTOMER, "prod:p2", "Cement 32.5N 50kg");
    const card = shop.last();
    expect(shop.lastText()).toContain("❌ Out of stock right now.");
    expect(card.type === "buttons" && card.buttons.map((b) => b.id)).toEqual(["notify:p2", "add:p2", "store:browse"]);

    await shop.tap(CUSTOMER, "notify:p2");
    expect(shop.lastText()).toContain("We'll message you here as soon as *Cement 32.5N 50kg* is back in stock");
    await shop.tap(CUSTOMER, "notify:p2");
    expect(shop.lastText()).toContain("already on the list");
    expect(shop.stockAlerts).toHaveLength(1);

    await shop.say(STAFF, RESTOCK);
    await shop.tap(STAFF, "pa:yes");
    expect(shop.lastText()).toContain("🔔 Told 1 waiting customer it's back in stock.");
    const alert = shop.sent.find((m) => m.to === CUSTOMER && shop.textOf(m.msg).includes("Good news"))!;
    expect(shop.textOf(alert.msg)).toContain("🔔 Good news Tumelo! *Cement 32.5N 50kg* is back in stock at *Molefe Hardware*: P89.00 / bag.");
    expect(alert.msg.type === "buttons" && alert.msg.buttons[0].id).toBe("add:p2");

    // "Order now" goes straight to the quantity question
    await shop.tap(CUSTOMER, "add:p2", "🛒 Order now");
    expect(shop.lastText()).toContain("How many *Cement 32.5N 50kg* would you like?");

    // only once
    await shop.say(STAFF, RESTOCK);
    await shop.tap(STAFF, "pa:yes");
    expect(shop.lastText()).not.toContain("Told");
  });

  it("asking about an out-of-stock product in words offers the alert too", async () => {
    const shop = fakeShop();
    soldOut(shop);
    await shop.say(CUSTOMER, "do you have cement 32.5");
    expect(shop.lastText()).toContain("Out of stock right now");
    // ordering anyway still works (the shop confirms)
    await shop.tap(CUSTOMER, "add:p2");
    expect(shop.lastText()).toContain("out of stock, the shop will confirm");
  });

  it("outside WhatsApp's 24-hour window: template if configured, otherwise wait", () => {
    const now = new Date("2026-12-07T10:00:00Z");
    const a = { alertId: "a", customerId: "c", customerName: "Tumelo Kgosi", waId: "26772000002", productId: "p2", productName: "Cement 32.5N", unit: "bag", price: 8900 };
    expect(backInStockMessage({ ...a, lastInboundAt: "2026-12-07T08:00:00Z" }, "Molefe Hardware", now)?.type).toBe("buttons");
    expect(backInStockMessage({ ...a, lastInboundAt: "2026-12-05T08:00:00Z" }, "Molefe Hardware", now)).toBeNull();
    expect(backInStockMessage({ ...a, lastInboundAt: "2026-12-05T08:00:00Z" }, "Molefe Hardware", now, { template: "stock_back" })).toMatchObject({
      type: "template",
      name: "stock_back",
      components: [{ type: "body", parameters: [{ text: "Tumelo" }, { text: "Cement 32.5N" }, { text: "Molefe Hardware" }] }],
    });
  });
});

describe("same as last time", () => {
  it("puts the last order back in the cart at today's prices", async () => {
    const shop = fakeShop();
    await shop.say(CUSTOMER, "add 3 rebar");
    await shop.say(CUSTOMER, "add 10 cement 42.5");
    await shop.tap(CUSTOMER, "co:start");
    await shop.tap(CUSTOMER, "co:collect");
    await shop.tap(CUSTOMER, "co:place");
    shop.products.find((p) => p.id === "p3")!.price = 12500; // price went up since

    await shop.say(CUSTOMER, "same as last time please");
    const text = shop.lastText();
    expect(text).toContain("🔁 Same as your order *ORD-00001*");
    expect(text).toContain("3 × Rebar Y12 6m @ P125.00");
    expect(text).toContain("10 × Cement 42.5N 50kg @ P95.00");
  });

  it("recognises the usual phrasings and explains when there's nothing to repeat", async () => {
    for (const t of ["same as last time", "reorder", "repeat my last order", "the usual", "same again"]) expect(parseStoreText(t)?.intent).toBe("reorder");
    for (const t of ["where's my order?", "where is my delivery", "track my order", "is my order ready"]) expect(parseStoreText(t)?.intent).toBe("order_status");
    const shop = fakeShop();
    await shop.say(CUSTOMER, "reorder");
    expect(shop.lastText()).toContain("couldn't find an earlier order");
  });
});

describe("where's my order?", () => {
  it("shows the open order in full with what happens next, and offers to order the same", async () => {
    const shop = fakeShop();
    await shop.say(CUSTOMER, "add 2 rebar");
    await shop.tap(CUSTOMER, "co:start");
    await shop.tap(CUSTOMER, "co:collect");
    await shop.tap(CUSTOMER, "co:place");
    await shop.tap(OWNER, `ord:acc:${shop.orders[0].id}`, "✅ Accept");

    await shop.say(CUSTOMER, "where's my order?");
    const text = shop.lastText();
    expect(text).toContain("📦 *ORD-00001* · P240.00");
    expect(text).toContain("✅ Confirmed, being prepared");
    expect(text).toContain("2 × Rebar Y12 6m");
    expect(text).toContain("🏪 Collection from the shop");
    expect(text).toContain("We'll message you when it's ready to collect.");
    const m = shop.last();
    expect(m.type === "buttons" && m.buttons[0].id).toBe("store:reorder");
  });
});
