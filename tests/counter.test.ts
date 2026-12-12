import { describe, expect, it } from "vitest";
import {
  addToCart,
  cartTotal,
  changeDue,
  counterSaleProblem,
  findByCode,
  searchProducts,
  setQty,
  shortages,
  type CounterProduct,
} from "@/lib/counter";

const P: CounterProduct[] = [
  { id: "11111111-1111-1111-1111-111111111111", name: "Cement 42.5N 50kg", sku: "CEM425", barcode: "6001234567890", unit: "bag", price: 9500, available: 50, trackStock: true },
  { id: "22222222-2222-2222-2222-222222222222", name: "Rebar Y12 6m", sku: "REB12", barcode: null, unit: "each", price: 12000, available: 3, trackStock: true },
  { id: "33333333-3333-3333-3333-333333333333", name: "Cutting service", sku: null, barcode: "012345678905", unit: "cut", price: 500, available: 0, trackStock: false },
];

describe("finding products at the counter", () => {
  it("matches a scanned barcode, then the shop's own code, ignoring case and spaces", () => {
    expect(findByCode(P, "6001234567890\n")?.name).toBe("Cement 42.5N 50kg");
    expect(findByCode(P, " reb12 ")?.name).toBe("Rebar Y12 6m");
    expect(findByCode(P, "12345678905")?.name).toBe("Cutting service"); // leading zero dropped
    expect(findByCode(P, "999")).toBeNull();
    expect(findByCode(P, "")).toBeNull();
  });

  it("searches by every typed word", () => {
    expect(searchProducts(P, "rebar 6m").map((p) => p.sku)).toEqual(["REB12"]);
    expect(searchProducts(P, "cem")).toHaveLength(1);
    expect(searchProducts(P, "  ")).toEqual([]);
  });
});

describe("the counter cart", () => {
  it("adds, merges repeat scans, changes and removes lines, and totals", () => {
    let cart = addToCart([], P[0]);
    cart = addToCart(cart, P[0]); // scanned twice
    cart = addToCart(cart, P[1], 2);
    expect(cart.map((l) => [l.name, l.qty])).toEqual([
      ["Cement 42.5N 50kg", 2],
      ["Rebar Y12 6m", 2],
    ]);
    expect(cartTotal(cart)).toBe(2 * 9500 + 2 * 12000);
    cart = setQty(cart, P[1].id, 5);
    expect(shortages(cart, P).map((l) => l.name)).toEqual(["Rebar Y12 6m"]); // only 3 in stock
    cart = setQty(cart, P[1].id, 0);
    expect(cart).toHaveLength(1);
    // services never run short
    expect(shortages(addToCart([], P[2], 10), P)).toEqual([]);
  });

  it("works out change for cash", () => {
    expect(changeDue(18500, 20000)).toBe(1500);
    expect(changeDue(18500, 18500)).toBe(0);
    expect(changeDue(18500, 10000)).toBeNull();
    expect(changeDue(18500, null)).toBeNull();
  });
});

const REF = "6f1c2a52-8d0e-4b1a-9c3f-2e7d5a4b3c21";

describe("checking a counter sale before saving", () => {
  it("needs the sale's own reference and a real sale time", () => {
    const item = { productId: P[0].id, qty: 1 };
    expect(counterSaleProblem({ clientRef: "", items: [item], method: "cash" })).toMatch(/no reference/);
    expect(counterSaleProblem({ clientRef: "abc", items: [item], method: "cash" })).toMatch(/no reference/);
    expect(counterSaleProblem({ clientRef: REF, items: [item], method: "cash", soldAt: "yesterday-ish" })).toMatch(/time is not valid/);
    expect(counterSaleProblem({ clientRef: REF, items: [item], method: "cash", soldAt: "2026-12-12T08:15:00.000Z" })).toBeNull();
  });
  const item = { productId: P[0].id, qty: 1 };
  it("accepts a normal cash sale", () => {
    expect(counterSaleProblem({ clientRef: REF, items: [item], method: "cash" })).toBeNull();
  });
  it("refuses bad input", () => {
    expect(counterSaleProblem({ clientRef: REF, items: [], method: "cash" })).toMatch(/at least one/);
    expect(counterSaleProblem({ clientRef: REF, items: [{ ...item, qty: 0 }], method: "cash" })).toMatch(/more than 0/);
    expect(counterSaleProblem({ clientRef: REF, items: [{ productId: "x", qty: 1 }], method: "cash" })).toMatch(/not valid/);
    expect(counterSaleProblem({ clientRef: REF, items: [item, item], method: "cash" })).toMatch(/twice/);
    expect(counterSaleProblem({ clientRef: REF, items: [item], method: "bitcoin" })).toMatch(/how the customer paid/);
    expect(counterSaleProblem({ clientRef: REF, items: [item], method: "loyalty" })).toMatch(/how the customer paid/);
  });
  it("needs a customer for a sale on account", () => {
    expect(counterSaleProblem({ clientRef: REF, items: [item], method: "credit" })).toMatch(/customer/);
    expect(counterSaleProblem({ clientRef: REF, items: [item], method: "credit", customerId: "c1" })).toBeNull();
    expect(counterSaleProblem({ clientRef: REF, items: [item], method: "credit", newCustomer: { name: "Kabelo", phone: "" } })).toBeNull();
  });
});
