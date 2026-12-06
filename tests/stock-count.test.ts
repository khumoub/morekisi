import { describe, expect, it } from "vitest";
import { parseCommand, parseCountItems } from "@/lib/office";
import { FakeAI, fakeShop, OWNER, STAFF } from "./fake-shop";

describe("count parsing", () => {
  it("reads counts without the AI", () => {
    expect(parseCommand("count: cement 42.5 48, rebar y12 25")).toMatchObject({
      intent: "stock_count",
      items: [
        { product: "cement 42.5", qty: 48 },
        { product: "rebar y12", qty: 25 },
      ],
    });
    expect(parseCommand("stock take 30 rebar and cement 32.5 x 0").items).toEqual([
      { product: "rebar", qty: 30, unit_price: null },
      { product: "cement 32.5", qty: 0, unit_price: null },
    ]);
    expect(parseCommand("stock count")).toMatchObject({ intent: "stock_count", items: [] });
  });

  it("doesn't mistake product sizes for counts", () => {
    expect(parseCountItems("rebar y12")).toBeNull();
    expect(parseCommand("count rebar y12").intent).toBe("unclear"); // goes to the AI instead
    expect(parseCommand("stock cement").intent).toBe("check_stock");
  });
});

describe("stock counts on WhatsApp", () => {
  it("owner: shows counted vs system, applies, reports the value at cost", async () => {
    const shop = fakeShop();
    await shop.say(OWNER, "count: cement 42.5 50, rebar y12 25");
    const text = shop.lastText();
    expect(text).toContain("📋 *Stock count*");
    expect(text).toContain("Cement 42.5N 50kg: counted 50, system 54 → *−4 bag*");
    expect(text).toContain("Rebar Y12 6m: counted 25, system 25 ✅"); // on hand includes reserved
    expect(text).toContain("Confirm to set this product to the counted numbers.");
    expect(shop.stockCounts).toHaveLength(0);

    await shop.tap(OWNER, "pa:yes");
    expect(shop.stockCounts[0]).toMatchObject({ countNo: "SC-00001", approvedBy: null, items: [{ productId: "p1", counted: 50 }, { productId: "p3", counted: 25 }] });
    expect(shop.products[0].onHand).toBe(50);
    const done = shop.lastText();
    expect(done).toContain("✅ Stock count *SC-00001* saved.");
    expect(done).toContain("• Cement 42.5N 50kg: −4 → 50");
    expect(done).toContain("Value of the difference at cost: *−P304.00*");
  });

  it("staff counts that change stock go to the owner; approval applies them, no cost shown to staff", async () => {
    const shop = fakeShop();
    await shop.say(STAFF, "count cement 42.5 60");
    expect(shop.lastText()).toContain("🔐 Needs the owner's approval: stock count by staff changes 1 product");
    await shop.tap(STAFF, "pa:yes");
    expect(shop.stockCounts).toHaveLength(0);
    const approval = shop.approvals[0];
    await shop.tap(OWNER, `appr:yes:${approval.id}`);
    expect(shop.stockCounts[0]).toMatchObject({ userId: "u1", approvedBy: "u2" });
    const staffMsgs = shop.sentTo(STAFF);
    expect(staffMsgs.some((t) => t.includes("SC-00001") && t.includes("+6 → 60"))).toBe(true);
    expect(staffMsgs.some((t) => t.includes("Value of the difference"))).toBe(false);
  });

  it("staff counts that match need no approval", async () => {
    const shop = fakeShop();
    await shop.say(STAFF, "count cement 42.5 54");
    expect(shop.lastText()).toContain("Everything matches");
    await shop.tap(STAFF, "pa:yes");
    expect(shop.lastText()).toContain("Everything matched the system");
  });

  it("refuses services and duplicates; the AI understands free wording", async () => {
    const shop = fakeShop();
    await shop.say(OWNER, "count delivery 3");
    expect(shop.lastText()).toContain("isn't stock-tracked");
    await shop.say(OWNER, "count: cement 42.5 3, cement 42.5n 50kg 4");
    expect(shop.lastText()).toContain("in the count twice");

    const msg = "re baleletse: disamente tsa 42.5 di 52";
    const ai = new FakeAI({ [msg]: { intent: "stock_count", items: [{ product: "Cement 42.5N 50kg", qty: 52, unit_price: null }], language: "tn" } });
    const withAi = fakeShop({ ai });
    await withAi.say(OWNER, msg);
    expect(withAi.lastText()).toContain("counted 52, system 54");
  });
});
