import { describe, expect, it } from "vitest";
import { COUNTRIES, country, countryOfPhone, currencyByCode, methodFromText, methodName, moneyMethods, walletList } from "@/lib/countries";
import { BWP, formatMoney, parseMoney } from "@/lib/money";
import { toE164 } from "@/lib/phone";
import { parseDeliveryAreas } from "@/lib/delivery-areas";
import { parseExpenseDetails } from "@/lib/office/flows";
import { proofFacts, proofWarnings } from "@/lib/payments/proof-match";
import { proofReceivedText } from "@/lib/payments/proof-messages";
import { proofInstructions } from "@/lib/ai/payment-proof";
import { jobNotice } from "@/lib/jobs/notify";
import { FakeAI, fakeShop, STAFF } from "./fake-shop";

const { BW, NA, ZA, ZM, ZW, LS, SZ, KE, MW } = COUNTRIES;

describe("money in each currency", () => {
  it("formats with the local symbol", () => {
    expect(formatMoney(250000, BW.currency)).toBe("P2,500.00");
    expect(formatMoney(250000, NA.currency)).toBe("N$2,500.00");
    expect(formatMoney(250000, ZA.currency)).toBe("R2,500.00");
    expect(formatMoney(250000, ZM.currency)).toBe("K2,500.00");
    expect(formatMoney(250000, ZW.currency)).toBe("US$2,500.00");
    expect(formatMoney(250000, LS.currency)).toBe("M2,500.00");
    expect(formatMoney(250000, SZ.currency)).toBe("E2,500.00");
    expect(formatMoney(250000, KE.currency)).toBe("KSh 2,500.00");
    expect(formatMoney(-10000, MW.currency)).toBe("-MK 100.00");
  });

  it("parses what people type, with the local symbol or name", () => {
    expect(parseMoney("KSh 1,200", KE.currency)).toBe(120000);
    expect(parseMoney("1200 bob", KE.currency)).toBe(120000);
    expect(parseMoney("N$ 95", NA.currency)).toBe(9500);
    expect(parseMoney("R95.50", ZA.currency)).toBe(9550);
    expect(parseMoney("500 rand", ZA.currency)).toBe(50000);
    expect(parseMoney("K1.5k", ZM.currency)).toBe(150000);
    expect(parseMoney("$20", ZW.currency)).toBe(2000);
    expect(parseMoney("2,000 kwacha", MW.currency)).toBe(200000);
    // another country's symbol isn't an amount here
    expect(parseMoney("P95", KE.currency)).toBeNull();
    expect(parseMoney("KSh 95", BWP)).toBeNull();
  });

  it("finds currencies by code, with Pula for old records", () => {
    expect(currencyByCode("NAD")).toBe(NA.currency);
    expect(currencyByCode(undefined)).toBe(BWP);
    expect(country("XX")).toBe(BW);
  });
});

describe("phone numbers in each country", () => {
  it("adds the country's dialling code to local numbers", () => {
    expect(toE164("71 234 567", BW)).toBe("+26771234567");
    expect(toE164("082 123 4567", ZA)).toBe("+27821234567");
    expect(toE164("82 123 4567", ZA)).toBe("+27821234567");
    expect(toE164("0712 345 678", KE)).toBe("+254712345678");
    expect(toE164("081 234 5678", NA)).toBe("+264812345678");
    expect(toE164("0977 123 456", ZM)).toBe("+260977123456");
    expect(toE164("5812 3456", LS)).toBe("+26658123456");
    expect(toE164("7612 3456", SZ)).toBe("+26876123456");
    expect(toE164("0991 234 567", MW)).toBe("+265991234567");
  });

  it("keeps full international numbers as they are, whatever the shop's country", () => {
    expect(toE164("+267 71 234 567", KE)).toBe("+26771234567");
    expect(toE164("00254712345678", BW)).toBe("+254712345678");
    expect(toE164("12345", KE)).toBeNull();
  });

  it("guesses the country from a phone number", () => {
    expect(countryOfPhone("26771234567")?.code).toBe("BW");
    expect(countryOfPhone("+254712345678")?.code).toBe("KE");
    expect(countryOfPhone("+27821234567")?.code).toBe("ZA");
    expect(countryOfPhone("123")).toBeNull();
  });
});

describe("payment methods", () => {
  it("offers the country's mobile money between cash and card", () => {
    expect(moneyMethods(BW)).toEqual(["cash", "orange_money", "myzaka", "smega", "card", "eft"]);
    expect(moneyMethods(KE)).toEqual(["cash", "mpesa", "airtel_money", "card", "eft"]);
    expect(moneyMethods(ZW)).toEqual(["cash", "ecocash", "mobile_money", "card", "eft"]);
  });

  it("uses local names", () => {
    expect(methodName("mpesa", KE)).toBe("M-Pesa");
    expect(methodName("mobile_money", MW)).toBe("TNM Mpamba");
    expect(methodName("credit")).toBe("Credit (on account)");
    expect(walletList(BW)).toBe("Orange Money, MyZaka or Smega");
  });

  it("reads method words in typed messages", () => {
    expect(methodFromText("paid by m-pesa")).toBe("mpesa");
    expect(methodFromText("MoMo please")).toBe("mtn_momo");
    expect(methodFromText("ecocash")).toBe("ecocash");
    expect(methodFromText("om")).toBe("orange_money");
    expect(methodFromText("the usual")).toBeNull();
  });

  it("understands M-Pesa and local currency in expenses and cash-ups", async () => {
    expect(parseExpenseDetails("KSh 1,200 rent mpesa")).toEqual({ amount: 120000, description: "rent", method: "mpesa" });
    expect(parseExpenseDetails("N$350 diesel ewallet")).toEqual({ amount: 35000, description: "diesel", method: "ewallet" });
    const { parseTakings, parseCommand } = await import("@/lib/office");
    expect(parseTakings("cash 2,900 mpesa 1,500 airtel 200")).toEqual({ cash: 2900, card: null, mobile: 1700 });
    expect(parseCommand("LB-00003 paid 200 mpesa")).toMatchObject({ intent: "layby_payment", amount: 200, payment_method: "mpesa" });
    expect(parseCommand("ORD-00045 delivered, paid ecocash")).toMatchObject({ intent: "order_action", order_action: "delivered", payment_method: "ecocash" });
  });
});

describe("delivery areas in another currency", () => {
  it("accepts the local symbol", () => {
    expect(parseDeliveryAreas("Westlands = KSh 300\nKilimani 250\nCBD free", KE.currency)).toEqual({
      areas: [
        { name: "Westlands", fee: 30000 },
        { name: "Kilimani", fee: 25000 },
        { name: "CBD", fee: 0 },
      ],
      errors: [],
    });
  });
});

describe("proof of payment outside Botswana", () => {
  const reading = {
    is_payment_proof: true,
    successful: true,
    amount: 1500,
    currency: "KSh",
    channel: "mpesa" as const,
    reference: "SLK4H7Q2XB",
    date: "2026-12-14",
    paid_to: "MAMA MBOGA 0712345678",
    payer: null,
  };

  it("reads M-Pesa in shillings for a Kenyan shop", () => {
    expect(proofFacts(reading, KE.currency)).toMatchObject({ amount: 150000, method: "mpesa", foreignCurrency: null });
    expect(proofFacts({ ...reading, currency: "KES" }, KE.currency).amount).toBe(150000);
  });

  it("flags Pula in a Kenyan shop, and shillings in a Botswana one", () => {
    const facts = proofFacts({ ...reading, currency: "BWP" }, KE.currency);
    expect(facts).toMatchObject({ amount: null, foreignCurrency: "BWP" });
    expect(proofWarnings({ facts, target: null, today: "2026-12-14", paymentDetails: null, shopNames: [], currency: KE.currency })).toContain(
      "The amount is in BWP, not Kenyan shilling.",
    );
    expect(proofFacts(reading).foreignCurrency).toBe("KSh");
  });

  it("tells the customer in their currency", () => {
    expect(proofReceivedText({ amount: 150000, kind: "balance", targetLabel: null }, KE.currency)).toContain("*KSh 1,500.00*");
  });

  it("asks the AI about the country's wallets and banks", () => {
    const k = proofInstructions(KE);
    expect(k).toContain("in Kenya");
    expect(k).toContain("M-Pesa (mpesa)");
    expect(k).toContain("Equity");
    expect(k).not.toContain("Orange Money");
  });
});

describe("messages to customers in the shop's currency", () => {
  it("quotes a job in rand", () => {
    const now = new Date("2026-12-14T08:00:00Z");
    const msg = jobNotice(
      "quote",
      {
        id: "j1",
        jobNo: "JC-00001",
        item: "Toyota Hilux",
        itemRef: null,
        status: "quoted",
        customerName: "Thabo Nkosi",
        customerWaId: "27821234567",
        lines: [{ description: "Brake pads", qty: 1, unitPrice: 85000 }],
        total: 85000,
        paid: 0,
      } as unknown as Parameters<typeof jobNotice>[1],
      "Joburg Motors",
      now.toISOString(),
      now,
      { currency: ZA.currency },
    );
    expect(msg && "body" in msg ? msg.body : "").toContain("*Total: R850.00*");
  });
});

describe("the WhatsApp back office for a Kenyan shop", () => {
  it("greets staff with local examples and shows shillings", async () => {
    const shop = fakeShop({ country: KE, ai: new FakeAI({}) });
    await shop.say(STAFF, "help");
    const help = shop.lastText();
    expect(help).toContain("Habari");
    expect(help).toContain("KSh500 m-pesa");
    expect(help).not.toContain("orange money");
  });
});
