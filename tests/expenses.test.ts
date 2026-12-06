import { describe, expect, it } from "vitest";
import { parseCommand } from "@/lib/office";
import { parseExpenseDetails, receiptDate } from "@/lib/office/flows";
import { guessCategory } from "@/lib/expenses";
import { FakeAI, fakeShop, OWNER, STAFF } from "./fake-shop";

describe("expense parsing", () => {
  it("reads typed expenses without the AI", () => {
    expect(parseCommand("paid 350 for diesel, cash")).toMatchObject({ intent: "record_expense", amount: 350, description: "diesel", expense_category: "fuel", payment_method: "cash" });
    expect(parseCommand("spent P120 on airtime")).toMatchObject({ intent: "record_expense", amount: 120, description: "airtime", expense_category: "airtime", payment_method: null });
    expect(parseCommand("expense 4.5k rent eft")).toMatchObject({ intent: "record_expense", amount: 4500, description: "rent", expense_category: "rent", payment_method: "eft" });
    // "paid 500" alone could be a customer paying: not an expense
    expect(parseCommand("paid 500").intent).toBe("unclear");
    expect(parseCommand("paid 500 orange money").intent).toBe("unclear");
  });

  it("parses amount replies and guesses categories", () => {
    expect(parseExpenseDetails("350 diesel cash")).toEqual({ amount: 35000, description: "diesel", method: "cash" });
    expect(parseExpenseDetails("P1,200.50 paid by card")).toEqual({ amount: 120050, description: null, method: "card" });
    expect(parseExpenseDetails("diesel")).toBeNull();
    expect(guessCategory("Prepaid electricity BPC")).toBe("utilities");
    expect(guessCategory("casuals for offloading")).toBe("salaries");
    expect(guessCategory("lunch")).toBe("other");
  });

  it("only trusts plausible receipt dates", () => {
    expect(receiptDate("2026-11-03", "2026-11-11")).toBe("2026-11-03");
    expect(receiptDate("2026-12-03", "2026-11-11")).toBe("2026-11-11"); // future
    expect(receiptDate("2024-01-01", "2026-11-11")).toBe("2026-11-11"); // too old
    expect(receiptDate("03/11/2026", "2026-11-11")).toBe("2026-11-11");
  });
});

describe("recording expenses on WhatsApp", () => {
  it("typed: summary → confirm → saved, owner told when staff record it", async () => {
    const shop = fakeShop();
    await shop.say(STAFF, "paid 350 for diesel");
    const text = shop.lastText();
    expect(text).toContain("💸 *Expense: Diesel*");
    expect(text).toContain("Amount: *P350.00*");
    expect(text).toContain("Category: Fuel");
    expect(text).toContain("Date: 2026-11-11");
    expect(text).toContain("Paid with: Cash");
    expect(shop.expenses).toHaveLength(0);

    await shop.tap(STAFF, "pa:yes");
    expect(shop.expenses).toEqual([
      expect.objectContaining({ expenseNo: "EXP-00001", amount: 35000, category: "fuel", description: "Diesel", method: "cash", receiptId: null, date: "2026-11-11" }),
    ]);
    expect(shop.sentTo(STAFF).at(-1)).toContain("✅ Expense *EXP-00001* saved: P350.00 for diesel (Fuel).");
    expect(shop.sentTo(OWNER).at(-1)).toContain("recorded expense EXP-00001: P350.00, Diesel (Cash)");
  });

  it("uses the AI's reading of free text", async () => {
    const msg = "paid mr dintwe 4500 for the shop rent via bank";
    const ai = new FakeAI({ [msg]: { intent: "record_expense", amount: 4500, payment_method: "eft", description: "shop rent", expense_category: "rent", supplier: "Mr Dintwe" } });
    const shop = fakeShop({ ai });
    await shop.say(OWNER, msg);
    expect(shop.lastText()).toContain("Paid to: Mr Dintwe");
    await shop.say(OWNER, "yes");
    expect(shop.expenses[0]).toMatchObject({ amount: 450000, category: "rent", method: "eft", payee: "Mr Dintwe", description: "Shop rent" });
    expect(shop.sentTo(OWNER).some((t) => t.includes("recorded expense"))).toBe(false); // owners aren't alerted about their own
  });

  it("receipt photo read by the AI → summary with the slip's details", async () => {
    const ai = new FakeAI();
    ai.receipt = { is_receipt: true, merchant: "Engen Tlokweng", date: "2026-11-09", total: 612.4, vat: 75.2, category: "fuel", description: "Diesel 32 L" };
    const shop = fakeShop({ ai });
    await shop.say(STAFF, { kind: "image", mediaId: "img1", caption: "" });
    expect(ai.jsonCalls[0].image?.mimeType).toBe("image/jpeg");
    expect(shop.receipts).toHaveLength(1);
    const text = shop.lastText();
    expect(text).toContain("💸 *Expense: Diesel 32 L*");
    expect(text).toContain("Amount: *P612.40* (VAT P75.20)");
    expect(text).toContain("Paid to: Engen Tlokweng");
    expect(text).toContain("Date: 2026-11-09");
    expect(text).toContain("📎 Receipt photo attached");
    await shop.tap(STAFF, "pa:yes");
    expect(shop.expenses[0]).toMatchObject({ amount: 61240, vat: 7520, receiptId: "rc1", date: "2026-11-09" });
  });

  it("photo without a readable total (or without AI) asks for the amount", async () => {
    const shop = fakeShop(); // no AI
    await shop.say(STAFF, { kind: "image", mediaId: "img2", caption: "electricity" });
    expect(shop.lastText()).toContain("📸 Receipt saved. How much was it");
    await shop.say(STAFF, "200 card");
    const text = shop.lastText();
    expect(text).toContain("💸 *Expense: Electricity*");
    expect(text).toContain("Category: Electricity & water");
    expect(text).toContain("Paid with: Card");
    await shop.tap(STAFF, "pa:yes");
    expect(shop.expenses[0]).toMatchObject({ amount: 20000, method: "card", receiptId: "rc1", category: "utilities" });
  });

  it("rejects photos that aren't receipts, and copes with download failures", async () => {
    const ai = new FakeAI();
    ai.receipt = { is_receipt: false, merchant: null, date: null, total: null, vat: null, category: null, description: null };
    const shop = fakeShop({ ai });
    await shop.say(STAFF, { kind: "image", mediaId: "img3" });
    expect(shop.lastText()).toContain("doesn't look like a receipt");
    expect(shop.receipts).toHaveLength(0);
    await shop.say(STAFF, { kind: "image", mediaId: "missing" });
    expect(shop.lastText()).toContain("couldn't open that photo");
  });

  it("asks for details when the amount or purpose is missing", async () => {
    const msg = "record an expense";
    const shop = fakeShop({ ai: new FakeAI({ [msg]: { intent: "record_expense" } }) });
    await shop.say(STAFF, msg);
    expect(shop.lastText()).toContain("say how much and what it was for");
  });

  it("owner's report shows expenses and net profit; staff don't see them", async () => {
    const shop = fakeShop();
    await shop.say(OWNER, "paid 350 for diesel");
    await shop.tap(OWNER, "pa:yes");
    await shop.say(OWNER, "sales today");
    expect(shop.lastText()).toContain("Expenses: P350.00 (Fuel P350.00)");
    expect(shop.lastText()).toContain("Net profit: *P2,770.00*");
    await shop.say(STAFF, "sales today");
    expect(shop.lastText()).not.toContain("Expenses");
  });
});
