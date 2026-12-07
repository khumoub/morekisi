import { describe, expect, it } from "vitest";
import { allowanceState, allowanceWarningDue, allowanceWarningText, estimateMetaCost, promotionBlocked } from "@/lib/billing/messages";

const pricing = { market: "Rest of Africa", marketingUsd: 0.0259, utilityUsd: 0.0046, authenticationUsd: 0.0046, freeService: 1000, usdToBwp: 13.6 };

describe("Meta cost estimate", () => {
  it("first 1,000 replies in open chats are free, then the utility price; templates by category", () => {
    const e = estimateMetaCost({ service: 1500, marketing: 200, utility: 100, authentication: 0 }, pricing);
    expect(e.lines.map((l) => l.billable)).toEqual([500, 100, 200, 0]);
    // 500 × 0.0046 + 100 × 0.0046 + 200 × 0.0259 = 2.30 + 0.46 + 5.18 = 7.94 USD
    expect(e.usd).toBeCloseTo(7.94, 4);
    expect(e.thebe).toBe(Math.round(7.94 * 13.6 * 100)); // P107.98
  });

  it("a quiet month costs nothing", () => {
    expect(estimateMetaCost({ service: 800, marketing: 0, utility: 0, authentication: 0 }, pricing).thebe).toBe(0);
  });
});

describe("monthly WhatsApp allowance", () => {
  it("levels: ok, warn from 80%, over at the limit; unlimited plans never block", () => {
    expect(allowanceState(500, 1000)).toMatchObject({ level: "ok", left: 500, percent: 50 });
    expect(allowanceState(800, 1000)).toMatchObject({ level: "warn", left: 200 });
    expect(allowanceState(1000, 1000)).toMatchObject({ level: "over", left: 0 });
    expect(allowanceState(99999, null)).toMatchObject({ level: "ok", allowance: null });
  });

  it("only promotions stop: over the limit, or a send bigger than what's left", () => {
    expect(promotionBlocked(allowanceState(1000, 1000), 1)).toMatch(/paused until next month/);
    expect(promotionBlocked(allowanceState(900, 1000), 150)).toMatch(/would send 150 messages but your plan has 100 left/);
    expect(promotionBlocked(allowanceState(900, 1000), 100)).toBeNull();
    expect(promotionBlocked(allowanceState(5, null), 10_000)).toBeNull();
  });

  it("warns owners once at 80% and once at 100%", () => {
    expect(allowanceWarningDue(allowanceState(850, 1000), { at80: false, at100: false })).toBe("80");
    expect(allowanceWarningDue(allowanceState(850, 1000), { at80: true, at100: false })).toBeNull();
    expect(allowanceWarningDue(allowanceState(1000, 1000), { at80: true, at100: false })).toBe("100");
    expect(allowanceWarningDue(allowanceState(1200, 1000), { at80: false, at100: false })).toBe("100"); // jumped past 80
    expect(allowanceWarningDue(allowanceState(1200, 1000), { at80: true, at100: true })).toBeNull();
    expect(allowanceWarningText("80", allowanceState(850, 1000), "Demo Hardware")).toContain("85% of the 1,000 WhatsApp messages");
  });
});
