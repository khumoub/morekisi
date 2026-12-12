import { describe, expect, it } from "vitest";
import { matchTarget, paidToShop, proofFacts, proofWarnings, NO_FACTS, type PaymentTarget } from "@/lib/payments/proof-match";
import { proofAlert, proofDecisionMessage, proofReceivedText } from "@/lib/payments/proof-messages";
import type { ProofInfo } from "@/lib/engine/types";
import { CUSTOMER, FakeAI, OWNER, STAFF, fakeShop } from "./fake-shop";

const NOW = new Date("2026-12-14T08:00:00Z");
const order: PaymentTarget = { kind: "order", targetId: "o1", label: "ORD-00012", due: 35000 };
const job: PaymentTarget = { kind: "job", targetId: "j1", label: "JC-00003 Fridge", due: 60000 };
const balance: PaymentTarget = { kind: "balance", targetId: null, label: "account balance", due: 20000 };

const READING = {
  is_payment_proof: true,
  successful: true,
  amount: 350,
  currency: "BWP",
  channel: "orange_money" as const,
  reference: "CI251214.0930.A1",
  date: "2026-12-14",
  paid_to: "NEO MOLEFE 71234567",
  payer: "LESEGO DUBE",
};

describe("matching a proof of payment", () => {
  it("uses the document number the customer wrote, then the amount, then the only thing owed", () => {
    expect(matchTarget([order, job], 60000, "paid for jc3")).toBe(job);
    expect(matchTarget([order, job, balance], 35000, "")).toBe(order);
    expect(matchTarget([order, job, balance], 20000, "")).toBe(balance);
    expect(matchTarget([order], 30000, "")).toBe(order); // only one thing: staff see the difference
    expect(matchTarget([order, job], 10000, "")).toBeNull(); // a person chooses
    expect(matchTarget([], 10000, "")).toBeNull();
  });

  it("reads amounts in Pula only, and maps the channel to a payment method", () => {
    expect(proofFacts(READING)).toMatchObject({ amount: 35000, method: "orange_money", reference: "CI251214.0930.A1", paidOn: "2026-12-14" });
    expect(proofFacts({ ...READING, channel: "bank_transfer", currency: "P" })).toMatchObject({ amount: 35000, method: "eft" });
    expect(proofFacts({ ...READING, currency: "ZAR" })).toMatchObject({ amount: null, foreignCurrency: "ZAR" });
  });

  it("knows whether it was paid to the business", () => {
    const details = "Orange Money 71 234 567 (Neo Molefe) · FNB 62012345678";
    expect(paidToShop("NEO MOLEFE 71234567", details, ["Demo Hardware"])).toBe(true);
    expect(paidToShop("26771234567", details, [])).toBe(true);
    expect(paidToShop("Acc ...345678", details, [])).toBe(true);
    expect(paidToShop("DEMO HARDWARE", null, ["Demo Hardware"])).toBe(true);
    expect(paidToShop("THABO KGOSI 72999888", details, ["Demo Hardware"])).toBe(false);
    expect(paidToShop("THABO KGOSI 72999888", null, ["Demo Hardware"])).toBeNull(); // no details: can't tell
  });

  it("warns about reused references and photos, failed or old payments, the wrong recipient and the wrong amount", () => {
    const facts = { ...proofFacts(READING), paidOn: "2026-12-01", successful: false, paidTo: "THABO 72999888", amount: 30000 };
    const w = proofWarnings({
      facts,
      target: order,
      today: "2026-12-14",
      paymentDetails: "Orange Money 71234567",
      shopNames: ["Demo Hardware"],
      sameReference: { createdAt: "2026-12-03T10:00:00Z", status: "confirmed", customerName: "Mpho" },
      samePhoto: { createdAt: "2026-12-03T10:00:00Z", status: "confirmed", customerName: "Mpho" },
    });
    expect(w).toEqual([
      "The same picture was sent before (3 Dec, Mpho, confirmed).",
      "Reference CI251214.0930.A1 was already sent on 3 Dec by Mpho (confirmed).",
      "The screenshot says the payment failed or is still pending.",
      "It's dated 2026-12-01, 13 days ago.",
      "It was paid to “THABO 72999888”, which isn't in your payment details.",
      "P300.00 is less than the P350.00 due on ORD-00012.",
    ]);
    expect(proofWarnings({ facts: proofFacts(READING), target: order, today: "2026-12-14", paymentDetails: "Orange Money 71234567", shopNames: [] })).toEqual([]);
    expect(proofWarnings({ facts: NO_FACTS, target: null, today: "2026-12-14", paymentDetails: null, shopNames: [] })).toEqual(["The amount couldn't be read."]);
  });
});

describe("proof of payment messages", () => {
  const proof: ProofInfo = {
    id: "pop1", status: "pending", customerId: "c1", customerName: "Lesego Dube", customerWaId: CUSTOMER, amount: 35000, method: "orange_money",
    reference: "CI1", kind: "order", targetId: "o1", targetLabel: "ORD-00012", warnings: [], confirmedAmount: null, createdAt: NOW.toISOString(),
  };
  it("staff get one-tap buttons only when the amount, method and target are known", () => {
    expect(proofAlert(proof).buttons?.map((b) => b.id)).toEqual(["pop:ok:pop1", "pop:no:pop1"]);
    expect(proofAlert(proof).text).toContain("P350.00, Orange Money, ref CI1\nFor: ORD-00012");
    expect(proofAlert({ ...proof, amount: null }).buttons).toBeUndefined();
    expect(proofAlert({ ...proof, kind: null, targetLabel: null }).text).toContain("Payments to check");
  });
  it("the customer is thanked now and told the outcome later (inside the 24-hour window)", () => {
    expect(proofReceivedText(proof)).toBe("🧾 Thank you! We've received your proof of payment of *P350.00* for ORD-00012. We'll check it and confirm shortly.");
    const ok = proofDecisionMessage({ ...proof, status: "confirmed", confirmedAmount: 35000 }, "Demo Hardware", NOW.toISOString(), NOW);
    expect(ok?.type === "text" && ok.text).toContain("your payment of *P350.00* for ORD-00012 has been received");
    expect(proofDecisionMessage({ ...proof, status: "rejected" }, "Demo Hardware", NOW.toISOString(), NOW)?.type).toBe("buttons");
    expect(proofDecisionMessage({ ...proof, status: "confirmed" }, "Demo Hardware", "2026-12-10T08:00:00Z", NOW)).toBeNull();
  });
});

describe("proof of payment on WhatsApp", () => {
  const custId = `wc-${CUSTOMER}`;

  it("a screenshot is read, matched to the order, and the owner confirms it with one tap", async () => {
    const ai = new FakeAI();
    ai.proof = READING;
    const shop = fakeShop({ ai, now: NOW, paymentDetails: "Orange Money 71 234 567 (Neo Molefe)" });
    await shop.say(CUSTOMER, "hi");
    shop.paymentTargets.set(custId, [order, job]);
    await shop.say(CUSTOMER, { kind: "image", mediaId: "img-pop", caption: "" });
    expect(ai.jsonCalls.at(-1)?.schemaName).toBe("payment_proof");
    expect(shop.paymentProofs).toHaveLength(1);
    expect(shop.paymentProofs[0]).toMatchObject({ amount: 35000, method: "orange_money", kind: "order", targetId: "o1", warnings: [] });
    expect(shop.sentTo(CUSTOMER).at(-1)).toContain("We've received your proof of payment of *P350.00* for ORD-00012");
    expect(shop.sentTo(OWNER).at(-1)).toContain("🧾 *Payment to check*");
    expect(shop.sentTo(STAFF)).toHaveLength(0); // money is for owners and managers

    await shop.tap(STAFF, "pop:ok:pop1");
    expect(shop.lastText()).toContain("Only an owner or manager");
    await shop.tap(OWNER, "pop:ok:pop1");
    expect(shop.proofPayments).toEqual([{ proofId: "pop1", amount: 35000, method: "orange_money", kind: "order", targetId: "o1" }]);
    expect(shop.sentTo(OWNER).at(-1)).toContain("✅ Recorded P350.00 Orange Money");
    expect(shop.sentTo(CUSTOMER).at(-1)).toContain("has been received");
    await shop.tap(OWNER, "pop:no:pop1");
    expect(shop.lastText()).toContain("already been confirmed");
  });

  it("the same screenshot sent again is flagged; Not received tells the customer", async () => {
    const ai = new FakeAI();
    ai.proof = READING;
    const shop = fakeShop({ ai, now: NOW });
    await shop.say(CUSTOMER, "hi");
    shop.paymentTargets.set(custId, [order]);
    await shop.say(CUSTOMER, { kind: "image", mediaId: "img-pop" });
    await shop.say(CUSTOMER, { kind: "image", mediaId: "img-pop" });
    expect(shop.paymentProofs[1].warnings[0]).toMatch(/^The same picture was sent before/);
    expect(shop.paymentProofs[1].warnings[1]).toMatch(/^Reference CI251214.0930.A1 was already sent/);
    await shop.tap(OWNER, "pop:no:pop2");
    expect(shop.paymentProofs[1].status).toBe("rejected");
    expect(shop.sentTo(CUSTOMER).at(-1)).toContain("couldn't find your payment of P350.00");
  });

  it("without AI, a picture from someone who owes us goes to staff to read; other pictures don't", async () => {
    const shop = fakeShop({ now: NOW });
    await shop.say(CUSTOMER, { kind: "image", mediaId: "img-cat" });
    expect(shop.paymentProofs).toHaveLength(0);
    expect(shop.lastText()).toContain("Thanks for the picture");

    shop.paymentTargets.set(custId, [order]);
    await shop.say(CUSTOMER, { kind: "image", mediaId: "img-pop" });
    expect(shop.paymentProofs[0]).toMatchObject({ amount: null, kind: "order", warnings: ["Not read automatically: look at the picture for the amount and reference."] });
    expect(shop.sentTo(CUSTOMER).at(-1)).toContain("We've received your proof of payment for ORD-00012");
    expect(shop.sentTo(OWNER).at(-1)).toContain("Payments to check");
  });

  it("with AI, a photo that isn't a payment isn't treated as one", async () => {
    const shop = fakeShop({ ai: new FakeAI(), now: NOW });
    shop.paymentTargets.set(custId, [order]);
    await shop.say(CUSTOMER, { kind: "image", mediaId: "img-product", caption: "do you have this tile?" });
    expect(shop.paymentProofs).toHaveLength(0);
    expect(shop.lastText()).toContain("Someone from our team will have a look");
  });
});
