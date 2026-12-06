import { describe, expect, it } from "vitest";
import { parseCommand } from "@/lib/office";
import { CUSTOMER, FakeAI, fakeShop, OWNER, STAFF } from "./fake-shop";

describe("loyalty points", () => {
  it("parses redeem commands", () => {
    expect(parseCommand("Kabelo redeems 200 points")).toMatchObject({ intent: "redeem_points", customer: "kabelo", amount: 200 });
    expect(parseCommand("redeem points for kabelo")).toMatchObject({ intent: "redeem_points", customer: "kabelo", amount: null });
  });

  it("staff redeem → summary → confirm → credit, customer told", async () => {
    const shop = fakeShop();
    await shop.say(STAFF, "kabelo redeems 200 points");
    const text = shop.lastText();
    expect(text).toContain("⭐ *Redeem points: Kabelo Molefe*");
    expect(text).toContain("Points: 340 → 140");
    expect(text).toContain("Credit to their account: *P20.00*");
    expect(text).toContain("Account: owes P650.00 → owes P630.00");
    await shop.tap(STAFF, "pa:yes");
    expect(shop.payments.at(-1)).toEqual({ customerId: "c1", amount: 2000, method: "loyalty" });
    expect(shop.sentTo(STAFF).at(-1)).toContain("✅ 200 points redeemed for *Kabelo Molefe*: P20.00 credited (RCPT-00042). 140 points left.");
    expect(shop.sentTo("26772000001").at(-1)).toContain("You used 200 loyalty points");
  });

  it("all points by default; refuses too few, too many or programme off", async () => {
    const shop = fakeShop();
    await shop.say(OWNER, "redeem points for kabelo");
    expect(shop.lastText()).toContain("Points: 340 → 0");
    await shop.say(OWNER, "cancel");
    await shop.say(OWNER, "kabelo redeems 500 points");
    expect(shop.lastText()).toContain("only has 340 points");
    await shop.say(OWNER, "kabelo redeems 50 points");
    expect(shop.lastText()).toContain("At least 100 points");
    await shop.say(OWNER, "tlotlo redeems 100 points");
    expect(shop.lastText()).toContain("has 0 points; at least 100 are needed");
    shop.loyalty.enabled = false;
    await shop.say(OWNER, "kabelo redeems 100 points");
    expect(shop.lastText()).toContain("loyalty programme is switched off");
  });

  it("balances and the customer's account show points", async () => {
    const ai = new FakeAI({ "kabelo balance": { intent: "customer_balance", customer: "kabelo" } });
    const withAi = fakeShop({ ai });
    await withAi.say(OWNER, "kabelo balance");
    expect(withAi.lastText()).toContain("*Kabelo Molefe*: owes P650.00 (limit P5,000.00) · ⭐ 340 points (P34.00)");
    const shop = fakeShop();
    await shop.say(CUSTOMER, "my points");
    expect(shop.lastText()).toContain("⭐ Loyalty points: *0* (worth P0.00). From 100 points you can use them.");
  });
});
