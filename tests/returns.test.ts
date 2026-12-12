import { describe, expect, it } from "vitest";
import { defaultRefund, refundMethods, returnLines } from "@/lib/returns";
import { country } from "@/lib/countries";

const LINES = [
  { id: 11, description: "Cement", qty: 10, returnableQty: 7 },
  { id: 12, description: "Paint", qty: 2, returnableQty: 1 },
];
const form = (f: Record<string, string>) => (k: string) => f[k] ?? null;

describe("reading a return", () => {
  it("takes the lines with a quantity, restock as ticked", () => {
    expect(returnLines(LINES, form({ qty_11: "3", restock_11: "on", qty_12: "1" }))).toEqual({
      lines: [
        { item_id: 11, qty: 3, restock: true },
        { item_id: 12, qty: 1, restock: false },
      ],
    });
  });
  it("accepts decimal commas and skips empty or zero lines", () => {
    expect(returnLines(LINES, form({ qty_11: "2,5", restock_11: "on", qty_12: "0" }))).toEqual({ lines: [{ item_id: 11, qty: 2.5, restock: true }] });
  });
  it("refuses more than is left, nonsense, or nothing", () => {
    expect(returnLines(LINES, form({ qty_11: "8" }))).toEqual({ error: "Only 7 of Cement can still be returned." });
    expect(returnLines(LINES, form({ qty_12: "two" }))).toEqual({ error: '"two" is not a quantity (Paint).' });
    expect(returnLines(LINES, form({}))).toEqual({ error: "Enter how many of each item came back." });
  });
});

describe("refund methods", () => {
  it("the account only when there is a customer", () => {
    expect(refundMethods(country("BW"), false)).not.toContain("credit");
    expect(refundMethods(country("BW"), true)).toContain("credit");
    expect(refundMethods(country("KE"), false)).toContain("mpesa");
  });
  it("suggests the way they paid", () => {
    expect(defaultRefund("credit", country("BW"), true)).toBe("credit");
    expect(defaultRefund("orange_money", country("BW"), false)).toBe("orange_money");
    expect(defaultRefund("layby", country("BW"), true)).toBe("cash");
  });
});
