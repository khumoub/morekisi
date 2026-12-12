import { MOBILE_MONEY, moneyMethods, type Country, type MoneyMethod } from "@/lib/countries";
/**
 * Counter sale screen: finding products by barcode / code / name, and the cart.
 * Pure functions, shared by the browser screen and the server action that saves the sale.
 */

export interface CounterProduct {
  id: string;
  name: string;
  sku: string | null;
  barcode: string | null;
  unit: string;
  price: number; // thebe, including VAT as on the shelf
  /** What trade customers pay, when the product has a trade price. */
  tradePrice?: number | null;
  available: number;
  trackStock: boolean;
}

export interface CartLine {
  productId: string;
  name: string;
  unit: string;
  /** The price charged for one. */
  price: number;
  /** The normal price for this customer (the shelf price, or the trade price for trade customers). */
  listPrice: number;
  qty: number;
}

export const COUNTER_METHODS = ["cash", "card", "eft", ...MOBILE_MONEY, "credit"] as const;
export type CounterMethod = MoneyMethod | "credit";

/** The buttons at the counter: cash, the country's mobile money, card, EFT, on account. */
export const counterMethods = (c: Country): CounterMethod[] => [...moneyMethods(c), "credit"];

/** What a scanner or a person typed, tidied: scanners can add spaces or a trailing newline. */
export function normaliseCode(raw: string): string {
  return raw.replace(/\s+/g, "").toLowerCase();
}

/** Exact match on barcode first, then on the shop's own code (SKU). */
export function findByCode(products: CounterProduct[], raw: string): CounterProduct | null {
  const code = normaliseCode(raw);
  if (code.length < 2) return null;
  return (
    products.find((p) => p.barcode && normaliseCode(p.barcode) === code) ??
    products.find((p) => p.sku && normaliseCode(p.sku) === code) ??
    // shelf labels sometimes drop the leading zero of an EAN-13 / UPC-A
    products.find((p) => p.barcode && /^\d+$/.test(code) && normaliseCode(p.barcode).replace(/^0+/, "") === code.replace(/^0+/, "")) ??
    null
  );
}

/** Products whose name or code contains every typed word. */
export function searchProducts(products: CounterProduct[], q: string, limit = 8): CounterProduct[] {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  return products
    .filter((p) => {
      const hay = `${p.name} ${p.sku ?? ""} ${p.barcode ?? ""}`.toLowerCase();
      return words.every((w) => hay.includes(w));
    })
    .slice(0, limit);
}

/** The normal price of a product: trade customers pay its trade price when it has one. Same rule as normal_price() in the database. */
export const normalPrice = (p: Pick<CounterProduct, "price" | "tradePrice">, trade: boolean) => (trade && p.tradePrice != null ? p.tradePrice : p.price);

export function addToCart(cart: CartLine[], p: CounterProduct, qty = 1, trade = false): CartLine[] {
  const i = cart.findIndex((l) => l.productId === p.id);
  const list = normalPrice(p, trade);
  if (i === -1) return [...cart, { productId: p.id, name: p.name, unit: p.unit, price: list, listPrice: list, qty }];
  return cart.map((l, j) => (j === i ? { ...l, qty: roundQty(l.qty + qty) } : l));
}

export function setQty(cart: CartLine[], productId: string, qty: number): CartLine[] {
  if (!Number.isFinite(qty) || qty <= 0) return cart.filter((l) => l.productId !== productId);
  return cart.map((l) => (l.productId === productId ? { ...l, qty: roundQty(qty) } : l));
}

/** After the customer changes: normal prices follow the customer; prices typed in by hand stay. */
export function repriceCart(cart: CartLine[], products: CounterProduct[], trade: boolean): CartLine[] {
  const by = new Map(products.map((p) => [p.id, p]));
  return cart.map((l) => {
    const p = by.get(l.productId);
    if (!p) return l;
    const list = normalPrice(p, trade);
    return { ...l, listPrice: list, price: l.price === l.listPrice ? list : l.price };
  });
}

export function setPrice(cart: CartLine[], productId: string, price: number): CartLine[] {
  if (!Number.isInteger(price) || price < 0) return cart;
  return cart.map((l) => (l.productId === productId ? { ...l, price } : l));
}

/** A percentage off every line's normal price (0 puts the normal prices back). */
export function discountCart(cart: CartLine[], percent: number): CartLine[] {
  if (!Number.isFinite(percent) || percent < 0 || percent > 100) return cart;
  return cart.map((l) => ({ ...l, price: Math.round((l.listPrice * (100 - percent)) / 100) }));
}

/** How far below the normal price a price is, in basis points (0 when it isn't below). */
export function discountBp(listPrice: number, price: number): number {
  if (listPrice <= 0 || price >= listPrice) return 0;
  return Math.round(((listPrice - price) * 10000) / listPrice);
}

/** Lines discounted by more than the limit (basis points). */
export const overLimit = (cart: CartLine[], maxBp: number) => cart.filter((l) => discountBp(l.listPrice, l.price) > maxBp);

/** Money off the normal prices across the cart. */
export const cartDiscount = (cart: CartLine[]) => cart.reduce((t, l) => t + Math.max(0, Math.round(l.qty * l.listPrice) - lineTotal(l)), 0);

export const lineTotal = (l: CartLine) => Math.round(l.qty * l.price);
export const cartTotal = (cart: CartLine[]) => cart.reduce((t, l) => t + lineTotal(l), 0);
export const cartCount = (cart: CartLine[]) => cart.reduce((t, l) => t + l.qty, 0);

/** Lines asking for more than is in stock (only for products that track stock). */
export function shortages(cart: CartLine[], products: CounterProduct[]) {
  const by = new Map(products.map((p) => [p.id, p]));
  return cart.filter((l) => {
    const p = by.get(l.productId);
    return p?.trackStock && l.qty > p.available;
  });
}

/** Change to give back for a cash sale, or null when not enough was handed over. */
export function changeDue(total: number, tendered: number | null): number | null {
  if (tendered === null || tendered < total) return null;
  return tendered - total;
}

const roundQty = (n: number) => Math.round(n * 1000) / 1000;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface CounterSaleInput {
  /** unitPrice is sent only for prices changed at the till; otherwise the normal price is used. */
  items: { productId: string; qty: number; unitPrice?: number | null }[];
  method: string;
  customerId?: string | null;
  newCustomer?: { name: string; phone: string } | null;
  sendInvoice?: boolean;
  /** Made on the device for every sale, so sending it twice records it once. */
  clientRef: string;
  /** When the sale was made (ISO), for sales sent later from the offline queue. */
  soldAt?: string | null;
  /** The business the sale was made in: a queued sale is only sent while that business is open. */
  businessId?: string;
  /** The total the till showed, to spot prices that changed before an offline sale was sent. */
  shownTotal?: number;
}

/** Server-side checks before anything is written. Returns an error message, or null. */
export function counterSaleProblem(input: CounterSaleInput): string | null {
  if (!Array.isArray(input.items) || input.items.length === 0) return "Add at least one product.";
  if (input.items.length > 200) return "That's too many lines for one sale.";
  for (const i of input.items) {
    if (typeof i.productId !== "string" || !/^[0-9a-f-]{36}$/i.test(i.productId)) return "A product in the sale is not valid.";
    if (typeof i.qty !== "number" || !Number.isFinite(i.qty) || i.qty <= 0 || i.qty > 100_000) return "Quantities must be more than 0.";
    if (i.unitPrice != null && (typeof i.unitPrice !== "number" || !Number.isInteger(i.unitPrice) || i.unitPrice < 0 || i.unitPrice > 1e13)) return "A price in the sale is not valid.";
  }
  if (new Set(input.items.map((i) => i.productId)).size !== input.items.length) return "A product appears twice.";
  if (!(COUNTER_METHODS as readonly string[]).includes(input.method)) return "Choose how the customer paid.";
  const hasCustomer = !!input.customerId || !!input.newCustomer?.name.trim();
  if (input.method === "credit" && !hasCustomer) return "Choose the customer for a sale on account.";
  if (input.newCustomer && input.newCustomer.name.trim().length < 2) return "Enter the new customer's name.";
  if (typeof input.clientRef !== "string" || !UUID.test(input.clientRef)) return "This sale has no reference. Reload the page and try again.";
  if (input.soldAt != null && (typeof input.soldAt !== "string" || Number.isNaN(Date.parse(input.soldAt)))) return "The sale time is not valid.";
  return null;
}

/**
 * Staff may give discounts up to the shop's limit; owners and managers have none.
 * `normal` is each product's normal price for this customer, worked out by the server.
 */
export function discountLimitProblem(
  items: CounterSaleInput["items"],
  normal: Map<string, { name: string; price: number }>,
  maxBp: number | null,
  fmt: (minor: number) => string,
): string | null {
  if (maxBp === null) return null;
  for (const i of items) {
    const n = normal.get(i.productId);
    if (i.unitPrice == null || !n) continue;
    if (discountBp(n.price, i.unitPrice) > maxBp) return `${fmt(i.unitPrice)} for ${n.name} is more than ${maxBp / 100}% off ${fmt(n.price)}. Ask an owner or manager to make this sale.`;
  }
  return null;
}
