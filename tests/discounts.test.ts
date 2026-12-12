import { describe, expect, it } from "vitest";
import {
  addToCart,
  cartDiscount,
  cartTotal,
  counterSaleProblem,
  discountBp,
  discountCart,
  discountLimitProblem,
  normalPrice,
  overLimit,
  repriceCart,
  setPrice,
  type CounterProduct,
} from "@/lib/counter";

const CEMENT = "11111111-1111-1111-1111-111111111111";
const REBAR = "22222222-2222-2222-2222-222222222222";
const P: CounterProduct[] = [
  { id: CEMENT, name: "Cement 42.5N 50kg", sku: null, barcode: null, unit: "bag", price: 9500, tradePrice: 8800, available: 50, trackStock: true },
  { id: REBAR, name: "Rebar Y12 6m", sku: null, barcode: null, unit: "each", price: 12000, tradePrice: null, available: 30, trackStock: true },
];
const fmt = (m: number) => `P${(m / 100).toFixed(2)}`;

describe("trade prices at the counter", () => {
  it("uses the trade price only for trade customers and products that have one", () => {
    expect(normalPrice(P[0], false)).toBe(9500);
    expect(normalPrice(P[0], true)).toBe(8800);
    expect(normalPrice(P[1], true)).toBe(12000);
  });

  it("reprices the cart when a trade customer is chosen, keeping prices typed by hand", () => {
    let cart = addToCart(addToCart([], P[0], 10), P[1], 2);
    cart = setPrice(cart, REBAR, 11000);
    cart = repriceCart(cart, P, true);
    expect(cart.map((l) => [l.price, l.listPrice])).toEqual([
      [8800, 8800],
      [11000, 12000],
    ]);
    // back to a walk-in: the normal price comes back, the typed price stays
    cart = repriceCart(cart, P, false);
    expect(cart.map((l) => [l.price, l.listPrice])).toEqual([
      [9500, 9500],
      [11000, 12000],
    ]);
  });
});

describe("discounts at the counter", () => {
  it("takes a percentage off every line's normal price and adds up the money off", () => {
    const cart = discountCart(addToCart(addToCart([], P[0], 10), P[1], 1), 5);
    expect(cart.map((l) => l.price)).toEqual([9025, 11400]);
    expect(cartTotal(cart)).toBe(90250 + 11400);
    expect(cartDiscount(cart)).toBe(4750 + 600);
    expect(discountCart(cart, 0).map((l) => l.price)).toEqual([9500, 12000]);
    expect(discountCart(cart, 120)).toBe(cart); // nonsense is ignored
  });

  it("measures discounts in basis points and finds lines over the limit", () => {
    expect(discountBp(9500, 8550)).toBe(1000);
    expect(discountBp(9500, 9900)).toBe(0); // a higher price is not a discount
    const cart = setPrice(addToCart(addToCart([], P[0]), P[1]), CEMENT, 8000);
    expect(overLimit(cart, 1000).map((l) => l.name)).toEqual(["Cement 42.5N 50kg"]);
    expect(overLimit(cart, 2000)).toEqual([]);
  });

  it("lets the server refuse staff discounts above the shop's limit, measured from the customer's normal price", () => {
    const normal = new Map([[CEMENT, { name: "Cement 42.5N 50kg", price: 8800 }]]);
    const items = [{ productId: CEMENT, qty: 1, unitPrice: 7800 }];
    expect(discountLimitProblem(items, normal, 1000, fmt)).toBe("P78.00 for Cement 42.5N 50kg is more than 10% off P88.00. Ask an owner or manager to make this sale.");
    expect(discountLimitProblem(items, normal, 1500, fmt)).toBeNull();
    expect(discountLimitProblem(items, normal, null, fmt)).toBeNull(); // owners and managers
    expect(discountLimitProblem([{ productId: CEMENT, qty: 1 }], normal, 0, fmt)).toBeNull(); // normal price
  });

  it("checks prices sent from the till", () => {
    const base = { method: "cash", clientRef: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" };
    expect(counterSaleProblem({ ...base, items: [{ productId: CEMENT, qty: 1, unitPrice: 9000 }] })).toBeNull();
    expect(counterSaleProblem({ ...base, items: [{ productId: CEMENT, qty: 1, unitPrice: -1 }] })).toBe("A price in the sale is not valid.");
    expect(counterSaleProblem({ ...base, items: [{ productId: CEMENT, qty: 1, unitPrice: 90.5 }] })).toBe("A price in the sale is not valid.");
  });
});
