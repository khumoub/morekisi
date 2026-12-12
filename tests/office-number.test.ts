import { describe, expect, it } from "vitest";
import { isGreeting } from "@/lib/engine/handle";
import { productName } from "@/lib/office/flows";
import { CUSTOMER, FakeAI, fakeShop, OWNER, STAFF } from "./fake-shop";

const SALE = "sold 2 cement 42.5 cash";
const saleAI = (extra: ConstructorParameters<typeof FakeAI>[0] = {}) =>
  new FakeAI({ [SALE]: { intent: "record_sale", items: [{ product: "Cement 42.5N 50kg", qty: 2, unit_price: null }], payment_method: "cash" }, ...extra });

describe("the Morekisi office number", () => {
  it("tells people who aren't staff anywhere how to sign up", async () => {
    const shop = fakeShop();
    const { outcome } = await shop.office(CUSTOMER, "hello");
    expect(outcome).toBe("office_unknown");
    expect(shop.lastText()).toContain("isn't linked to a business yet");
    expect(shop.lastText()).toContain("/login");
  });

  it("knows the owner by their number before the shop connects its own: welcome first, then sales work as usual", async () => {
    const shop = fakeShop({ ai: saleAI(), ownNumber: false });
    const hi = await shop.office(OWNER, "Hi Morekisi");
    expect(hi.outcome).toBe("office");
    expect(shop.sent).toHaveLength(1); // only the welcome
    expect(shop.lastText()).toContain("This is Morekisi for *Molefe Hardware*");
    expect(shop.lastText()).toContain("sold 2 bread at P10 cash");
    expect(shop.sent[0].via).toBe("OFFICE_NUMBER");

    await shop.office(OWNER, SALE);
    expect(shop.lastText()).toContain("2 × Cement 42.5N 50kg @ P95.00 = P190.00");
    await shop.office(OWNER, { kind: "button", id: "pa:yes", title: "Yes" });
    expect(shop.sales).toHaveLength(1);
    expect(shop.sent.every((m) => m.via === "OFFICE_NUMBER")).toBe(true);
    expect(shop.sent.filter((m) => /This is Morekisi for/.test("text" in m.msg ? m.msg.text : ""))).toHaveLength(1); // welcomed once
  });

  it("a first message that isn't a greeting gets the welcome and is handled too", async () => {
    const shop = fakeShop({ ai: saleAI() });
    await shop.office(OWNER, SALE);
    expect(shop.textOf(shop.sent[0].msg)).toContain("This is Morekisi for");
    expect(shop.lastText()).toContain("2 × Cement 42.5N 50kg");
  });

  it("asks someone in several businesses which one, remembers it, and switches on request", async () => {
    const shop = fakeShop({ otherBusinesses: ["Molefe Salon"] });
    const first = await shop.office(OWNER, "hi");
    expect(first.outcome).toBe("office_choose");
    const list = shop.last();
    expect(list.type === "list" && list.sections[0].rows.map((r) => r.title)).toEqual(["Molefe Hardware", "Molefe Salon"]);
    await shop.office(OWNER, { kind: "list", id: "office:b2", title: "Molefe Salon" });
    expect(shop.lastText()).toContain("You're now working in *Molefe Salon*");
    expect(shop.officeChoices.get(OWNER)).toBe("b2");
    await shop.office(OWNER, "switch");
    expect(shop.last().type).toBe("list");
    // someone in one business is never asked
    await shop.office(STAFF, "hi");
    expect(shop.lastText()).toContain("This is Morekisi for *Molefe Hardware*");
  });

  it("sends messages to other people from the shop's own number when it has one", async () => {
    const msg = "sold 1 cement 42.5 at P50";
    const ai = new FakeAI({ [msg]: { intent: "record_sale", items: [{ product: "Cement 42.5N 50kg", qty: 1, unit_price: 50 }] } });
    const shop = fakeShop({ ai });
    await shop.office(STAFF, msg);
    expect(shop.lastText()).toContain("Needs the owner's approval");
    await shop.office(STAFF, { kind: "button", id: "pa:yes", title: "Yes" });
    const toOwner = shop.sent.filter((m) => m.to === OWNER);
    expect(toOwner.at(-1)!.via).toBe("SHOP_NUMBER");
    expect(shop.sent.filter((m) => m.to === STAFF).every((m) => m.via === "OFFICE_NUMBER")).toBe(true);
  });

  it("recognises greetings", () => {
    for (const t of ["hi", "Hello!", "Dumela", "hi morekisi", "Good morning", "Hi Morekisi"]) expect(isGreeting(t), t).toBe(true);
    for (const t of ["hi sold 2 bread", "sold 2 bread", "help"]) expect(isGreeting(t), t).toBe(false);
  });
});

describe("adding products from a WhatsApp sale", () => {
  const BREAD = "sold 2 bread at 10 cash";
  const ai = () =>
    new FakeAI({
      [BREAD]: { intent: "record_sale", items: [{ product: "bread", qty: 2, unit_price: 10 }], payment_method: "cash" },
      "sold 2 bread": { intent: "record_sale", items: [{ product: "bread", qty: 2, unit_price: null }] },
    });

  it("offers owners to add a new product at the price they said, then carries on with the sale", async () => {
    const shop = fakeShop({ ai: ai() });
    await shop.say(OWNER, BREAD);
    expect(shop.lastText()).toContain("*Bread* isn't in your products yet. Add it at P10.00 each and carry on?");
    await shop.tap(OWNER, "pa:add");
    expect(shop.products.at(-1)).toMatchObject({ name: "Bread", price: 1000, trackStock: false });
    expect(shop.textOf(shop.sent.at(-2)!.msg)).toContain("➕ Added *Bread* to your products at P10.00");
    expect(shop.lastText()).toContain("2 × Bread @ P10.00 = P20.00");
    await shop.tap(OWNER, "pa:yes");
    expect(shop.sales[0].items[0].productId).toBe(shop.products.at(-1)!.id);
  });

  it("tells owners to give a price, and staff to ask (they can't add products)", async () => {
    const shop = fakeShop({ ai: ai() });
    await shop.say(OWNER, "sold 2 bread");
    expect(shop.lastText()).toContain("send it again with the price, e.g. *sold 2 bread at P10*");
    await shop.say(STAFF, BREAD);
    expect(shop.lastText()).toContain("I couldn't find *bread*");
    expect(shop.products.some((p) => p.name === "Bread")).toBe(false);
  });

  it("cancelling adds nothing", async () => {
    const shop = fakeShop({ ai: ai() });
    await shop.say(OWNER, BREAD);
    await shop.tap(OWNER, "pa:no");
    expect(shop.lastText()).toContain("Cancelled");
    expect(shop.products.some((p) => p.name === "Bread")).toBe(false);
  });

  it("tidies the name", () => {
    expect(productName("  white   bread loaf ")).toBe("White bread loaf");
  });
});
