import { describe, expect, it } from "vitest";
import { accessFor, accessNotice, aiAllowed, isPlatformAdmin } from "@/lib/billing/access";
import { usageMonth } from "@/lib/billing/usage";
import { CUSTOMER, FakeAI, fakeShop, OWNER, STAFF } from "./fake-shop";

const now = new Date("2026-12-07T10:00:00Z");
const days = (n: number) => new Date(now.getTime() + n * 86_400_000).toISOString();

describe("subscription access", () => {
  it("trial: open until it ends, then paused", () => {
    const live = accessFor({ plan: "trial", status: "trial", trialEndsAt: days(3.2), paidUntil: null }, now);
    expect(live).toMatchObject({ state: "trial", blocked: false, daysLeft: 4 });
    expect(accessNotice(live)).toBe("Free trial: 4 days left.");
    expect(accessFor({ plan: "trial", status: "trial", trialEndsAt: days(-1), paidUntil: null }, now)).toMatchObject({ state: "expired", blocked: true });
  });

  it("paid: active, then 7 days' grace, then paused", () => {
    expect(accessFor({ plan: "growth", status: "active", trialEndsAt: days(-30), paidUntil: days(20) }, now)).toMatchObject({ state: "active", blocked: false, daysLeft: 20 });
    const grace = accessFor({ plan: "growth", status: "active", trialEndsAt: days(-30), paidUntil: days(-2) }, now);
    expect(grace).toMatchObject({ state: "grace", blocked: false, daysLeft: 5 });
    expect(accessNotice(grace)).toContain("Pay within 5 days");
    expect(accessFor({ plan: "growth", status: "active", trialEndsAt: days(-30), paidUntil: days(-8) }, now)).toMatchObject({ state: "expired", blocked: true });
    expect(accessFor({ plan: "pro", status: "active", trialEndsAt: days(-30), paidUntil: null }, now)).toMatchObject({ state: "active", daysLeft: null });
    expect(accessNotice(accessFor({ plan: "pro", status: "active", trialEndsAt: days(-30), paidUntil: days(30) }, now))).toBeNull();
  });

  it("suspended and cancelled shops are paused whatever the dates", () => {
    expect(accessFor({ plan: "pro", status: "suspended", trialEndsAt: days(10), paidUntil: days(100) }, now).blocked).toBe(true);
    expect(accessFor({ plan: "pro", status: "cancelled", trialEndsAt: days(10), paidUntil: days(100) }, now).blocked).toBe(true);
  });

  it("AI allowance, platform admins and usage months", () => {
    expect(aiAllowed(299, 300)).toBe(true);
    expect(aiAllowed(300, 300)).toBe(false);
    expect(aiAllowed(10_000, null)).toBe(true);
    expect(isPlatformAdmin("+26771234567", "+267 7123 4567, +26770000000")).toBe(true);
    expect(isPlatformAdmin("26770000001", "+26771234567")).toBe(false);
    expect(isPlatformAdmin("+26771234567", "")).toBe(false);
    expect(isPlatformAdmin(null, "+26771234567")).toBe(false);
    // 23:30 UTC on 30 Nov is already December in Gaborone (UTC+2)
    expect(usageMonth(new Date("2026-11-30T23:30:00Z"))).toBe("2026-12-01");
  });
});

describe("the bot for a paused shop", () => {
  it("stays quiet to customers and keeps their messages", async () => {
    const shop = fakeShop({ paused: true });
    await shop.say(CUSTOMER, "hi, do you have cement?");
    expect(shop.sent).toHaveLength(0);
    expect(shop.conversations.size).toBe(1); // the chat is in the inbox for when the shop renews
  });

  it("tells staff why, and the owner where to renew", async () => {
    const shop = fakeShop({ paused: true });
    await shop.say(STAFF, "sales today");
    expect(shop.lastText()).toContain("ask the owner to renew");
    await shop.say(OWNER, "sales today");
    expect(shop.lastText()).toContain("/billing");
    expect(shop.sales).toHaveLength(0);
  });
});

describe("AI allowance", () => {
  it("counts each AI request", async () => {
    const msg = "I sold two bags of cement to a walk-in";
    const ai = new FakeAI({ [msg]: { intent: "record_sale", items: [{ product: "Cement 42.5N 50kg", qty: 2, unit_price: null }], payment_method: "cash" } });
    const shop = fakeShop({ ai });
    await shop.say(STAFF, msg);
    expect(ai.jsonCalls.length).toBeGreaterThan(0);
    expect(shop.usage.aiCalls).toBe(ai.jsonCalls.length + ai.textCalls.length);
  });

  it("falls back to simple commands once the month's allowance is used", async () => {
    const ai = new FakeAI();
    const shop = fakeShop({ ai, aiAllowed: false });
    await shop.say(STAFF, "stock cement");
    expect(shop.lastText()).toContain("Cement");
    await shop.say(STAFF, "please sell two bags of cement to the builder");
    expect(ai.jsonCalls).toHaveLength(0);
    expect(shop.usage.aiCalls).toBe(0);
  });
});
