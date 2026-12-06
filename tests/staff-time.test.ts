import { describe, expect, it } from "vitest";
import { parseCommand } from "@/lib/office";
import { commission, duration } from "@/lib/office/staff-time";
import { FakeAI, fakeShop, OWNER, STAFF } from "./fake-shop";

describe("staff time", () => {
  it("parses clock and my-sales commands", () => {
    expect(parseCommand("In").intent).toBe("clock_in");
    expect(parseCommand("clocking in").intent).toBe("clock_in");
    expect(parseCommand("ke a tsamaya").intent).toBe("clock_out");
    expect(parseCommand("my sales this month")).toMatchObject({ intent: "my_sales", period: "this_month" });
    expect(parseCommand("my commission")).toMatchObject({ intent: "my_sales", period: "this_month" });
    expect(duration(9 * 3_600_000 + 7 * 60_000)).toBe("9h 07m");
    expect(commission(1_000_000, 250)).toBe(25_000);
  });

  it("clock in (once), sell, clock out with hours and the day's sales", async () => {
    const shop = fakeShop({ now: new Date("2026-11-11T05:58:00Z") }); // 07:58 in Gaborone
    await shop.say(STAFF, "in");
    expect(shop.lastText()).toContain("🕗 Clocked in at *07:58*. Have a good day, Kago!");
    shop.advance(30);
    await shop.say(STAFF, "clock in");
    expect(shop.lastText()).toContain("already clocked in since *07:58*");

    await shop.repo.createSale({ businessId: "b1", userId: "u1", customerId: null, method: "cash", items: [{ productId: "p1", qty: 2, unitPrice: null }] });
    shop.advance(9 * 60 + 7 - 30);
    await shop.say(STAFF, "out");
    const text = shop.lastText();
    expect(text).toContain("Clocked out at *17:05*: you worked *9h 07m* (since 07:58).");
    expect(text).toContain("Your sales today: P190.00 from 1 invoice.");
    expect(shop.shifts).toHaveLength(1);

    await shop.say(STAFF, "out");
    expect(shop.lastText()).toContain("You weren't clocked in");
  });

  it("my sales shows commission when the staff member earns it", async () => {
    const shop = fakeShop();
    await shop.repo.createSale({ businessId: "b1", userId: "u1", customerId: null, method: "cash", items: [{ productId: "p1", qty: 10, unitPrice: null }] });
    await shop.say(STAFF, "my sales");
    expect(shop.lastText()).toContain("📈 *Your sales: today*");
    expect(shop.lastText()).toContain("P950.00 from 1 invoice (P833.33 excl. VAT)");
    expect(shop.lastText()).toContain("Commission at 2.5%: *P20.83*");
    await shop.say(OWNER, "my sales");
    expect(shop.lastText()).not.toContain("Commission");
  });

  it("the AI understands other wording", async () => {
    const ai = new FakeAI({ "I'm at work now": { intent: "clock_in" } });
    const shop = fakeShop({ ai });
    await shop.say(STAFF, "I'm at work now");
    expect(shop.lastText()).toContain("Clocked in");
  });
});
