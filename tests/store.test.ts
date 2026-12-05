import { describe, expect, it } from "vitest";
import { parseStoreText } from "@/lib/store";
import { CUSTOMER, FakeAI, fakeShop, OWNER } from "./fake-shop";

describe("customers ordering on WhatsApp", () => {
  it("browse → product → quantity → cart → delivery to a listed area → place order → owner alerted", async () => {
    const shop = fakeShop();
    await shop.tap(CUSTOMER, "store:browse", "Browse products");
    await shop.pick(CUSTOMER, "prod:p1", "Cement 42.5N 50kg");
    expect(shop.lastText()).toContain("How many *Cement 42.5N 50kg* would you like? (P95.00 / bag, 54 in stock)");

    await shop.say(CUSTOMER, "30");
    expect(shop.lastText()).toContain("Added 30 × Cement 42.5N 50kg.");
    expect(shop.lastText()).toContain("30 × Cement 42.5N 50kg @ P95.00 = P2,850.00");
    expect(shop.lastText()).toContain("*Total P2,850.00*");

    await shop.tap(CUSTOMER, "co:start", "✅ Checkout");
    expect(shop.lastText()).toBe("How would you like to get your order?");
    await shop.tap(CUSTOMER, "co:delivery", "🚚 Delivery");
    expect(shop.last().type).toBe("list");
    await shop.pick(CUSTOMER, "area:0", "Tlokweng");
    expect(shop.last().type).toBe("location_request");
    await shop.loc(CUSTOMER, -24.67, 25.97, "Plot 5, Tlokweng");
    expect(shop.lastText()).toContain("🚚 Delivery to Tlokweng: Plot 5, Tlokweng");
    expect(shop.lastText()).toContain("Delivery fee: P150.00");
    expect(shop.lastText()).toContain("*Total P3,000.00*");

    await shop.tap(CUSTOMER, "co:place", "✅ Place order");
    expect(shop.orders).toHaveLength(1);
    expect(shop.orders[0]).toMatchObject({ orderNo: "ORD-00001", status: "pending_approval", deliveryArea: "Tlokweng", deliveryFee: 15000, total: 300000 });
    expect(shop.sentTo(CUSTOMER).at(-1)).toContain("Your order *ORD-00001* (P3,000.00) has been sent to *Molefe Hardware*");
    const alert = shop.sentTo(OWNER).at(-1)!;
    expect(alert).toContain("🔔 *New order ORD-00001*");
    expect(alert).toContain("30 × Cement 42.5N 50kg");
    expect(alert).toContain("Delivery to Tlokweng: Plot 5, Tlokweng (fee P150.00)");
    expect(shop.carts.get(`wc-${CUSTOMER}`)?.size ?? 0).toBe(0);
  });

  it("orders in words, collects from the shop", async () => {
    const shop = fakeShop();
    await shop.say(CUSTOMER, "add 2 rebar");
    expect(shop.lastText()).toContain("Added 2 × Rebar Y12 6m.");
    await shop.say(CUSTOMER, "checkout");
    await shop.tap(CUSTOMER, "co:collect", "🏪 Collect from shop");
    expect(shop.lastText()).toContain("🏪 Collection from the shop");
    expect(shop.lastText()).toContain("*Total P240.00*");
    await shop.tap(CUSTOMER, "co:place");
    expect(shop.orders[0]).toMatchObject({ fulfilment: "collection", deliveryFee: 0, total: 24000 });
  });

  it("asks which product when the name matches several, keeping the quantity", async () => {
    const shop = fakeShop();
    await shop.say(CUSTOMER, "add 10 cement");
    expect(shop.last().type).toBe("list");
    expect(shop.lastText()).toContain("Which *cement* would you like?");
    await shop.pick(CUSTOMER, "prod:p2", "Cement 32.5N 50kg");
    expect(shop.lastText()).toContain("Added 10 × Cement 32.5N 50kg.");
  });

  it("delivery to an area not on the list leaves the fee for staff", async () => {
    const shop = fakeShop();
    await shop.say(CUSTOMER, "add 1 rebar");
    await shop.tap(CUSTOMER, "co:start");
    await shop.tap(CUSTOMER, "co:delivery");
    await shop.pick(CUSTOMER, "area:other", "Somewhere else");
    await shop.say(CUSTOMER, "Plot 99, Kanye");
    expect(shop.lastText()).toContain("Delivery fee: the shop will confirm");
    expect(shop.lastText()).toContain("+ delivery");
    await shop.tap(CUSTOMER, "co:place");
    expect(shop.sentTo(OWNER).at(-1)).toContain("(fee not set)");
  });

  it("warns when the cart has more than is in stock", async () => {
    const shop = fakeShop();
    await shop.say(CUSTOMER, "add 30 rebar");
    expect(shop.lastText()).toContain("⚠️ Only 20 each of Rebar Y12 6m in stock; the shop will confirm.");
  });

  it("removes items, empties the cart, and handles an empty checkout", async () => {
    const ai = new FakeAI();
    ai.json = async () => ({ intent: "remove_from_cart", items: [{ product: "rebar", qty: null }], fulfilment: null, place: null, reply: null, language: "en" });
    const shop = fakeShop({ ai });
    await shop.say(CUSTOMER, "add 2 rebar");
    await shop.say(CUSTOMER, "take out the rebar please");
    expect(shop.lastText()).toContain("Removed Rebar Y12 6m.");
    expect(shop.lastText()).toContain("Your cart is empty");
    await shop.say(CUSTOMER, "checkout");
    expect(shop.lastText()).toContain("Your cart is empty");
  });

  it("shows order status and the customer's account", async () => {
    const shop = fakeShop();
    await shop.say(CUSTOMER, "add 1 rebar");
    await shop.tap(CUSTOMER, "co:start");
    await shop.tap(CUSTOMER, "co:collect");
    await shop.tap(CUSTOMER, "co:place");
    await shop.say(CUSTOMER, "where is my order");
    expect(shop.lastText()).toContain("*ORD-00001* · P120.00");
    expect(shop.lastText()).toContain("⏳ Waiting for the shop to confirm");
    await shop.say(CUSTOMER, "my balance");
    expect(shop.lastText()).toContain("INV-00001");
  });

  it("asking for a person hands over and alerts all staff", async () => {
    const shop = fakeShop();
    await shop.say(CUSTOMER, "can I talk to someone");
    expect(shop.sentTo(CUSTOMER).at(-1)).toContain("will reply to you here shortly");
    expect(shop.sentTo("26771000001").at(-1)).toContain("asked to talk to a person");
    expect(shop.conversations.get(CUSTOMER)?.mode).toBe("human");
  });

  it("auto-confirms when the shop turned approval off", async () => {
    const shop = fakeShop({ requireOrderApproval: false });
    await shop.say(CUSTOMER, "add 1 rebar");
    await shop.tap(CUSTOMER, "co:start");
    await shop.tap(CUSTOMER, "co:collect");
    await shop.tap(CUSTOMER, "co:place");
    expect(shop.sentTo(CUSTOMER).at(-1)).toContain("is confirmed");
    expect(shop.sentTo(OWNER).at(-1)).toContain("(auto-confirmed)");
  });

  it("uses the AI for messages the keyword rules don't catch", async () => {
    const ai = new FakeAI();
    ai.json = async () => ({ intent: "add_to_cart", items: [{ product: "Cement 42.5N 50kg", qty: 30 }], fulfilment: "delivery", place: "Tlokweng", reply: null, language: "en" });
    const shop = fakeShop({ ai });
    await shop.say(CUSTOMER, "ke batla di cement tse 30 tsa 42.5 di isiwe Tlokweng");
    expect(shop.lastText()).toContain("Added 30 × Cement 42.5N 50kg.");
  });
});

describe("keyword rules for customers", () => {
  it("recognises common phrases", () => {
    expect(parseStoreText("hi")?.intent).toBe("greeting");
    expect(parseStoreText("add 10 bags of cement")).toMatchObject({ intent: "add_to_cart", items: [{ product: "cement", qty: 10 }] });
    expect(parseStoreText("I need 3 sand")).toMatchObject({ intent: "add_to_cart", items: [{ product: "sand", qty: 3 }] });
    expect(parseStoreText("my cart")?.intent).toBe("view_cart");
    expect(parseStoreText("that's all")?.intent).toBe("checkout");
    expect(parseStoreText("where is my order?")?.intent).toBe("order_status");
    expect(parseStoreText("how much do I owe")?.intent).toBe("my_account");
    expect(parseStoreText("Plot 5, Tlokweng")).toBeNull();
  });
});

describe("public shop page links", () => {
  it("the pre-typed “add 1 <product>” message from the shop page goes straight into the cart", async () => {
    const shop = fakeShop();
    await shop.say(CUSTOMER, "add 1 Cement 42.5N 50kg");
    expect(shop.lastText()).toContain("Added 1 × Cement 42.5N 50kg.");
  });
});

describe("opting out", () => {
  it("STOP and START toggle reminders and promotions", async () => {
    const shop = fakeShop();
    await shop.say(CUSTOMER, "STOP");
    expect(shop.lastText()).toContain("won't send you reminders or promotions");
    expect(shop.optOuts.get(`wc-${CUSTOMER}`)).toBe(true);
    await shop.say(CUSTOMER, "start");
    expect(shop.optOuts.get(`wc-${CUSTOMER}`)).toBe(false);
  });
});
