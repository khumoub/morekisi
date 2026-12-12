/**
 * Returns: reading the "what came back" form into credit note lines, and which refund methods fit
 * a sale. Pure, so it can be unit-tested; the database (create_credit_note) checks it all again.
 */
import { moneyMethods, type Country } from "@/lib/countries";

export interface ReturnableLine {
  id: number;
  description: string;
  qty: number;
  returnableQty: number;
}

export interface ReturnLine {
  item_id: number;
  qty: number;
  restock: boolean;
}

/** Reads qty_<id> and restock_<id> fields. Returns the lines, or an error message. */
export function returnLines(lines: ReturnableLine[], get: (name: string) => string | null): { lines: ReturnLine[] } | { error: string } {
  const out: ReturnLine[] = [];
  for (const l of lines) {
    const raw = (get(`qty_${l.id}`) ?? "").trim().replace(",", ".");
    if (!raw || raw === "0") continue;
    const qty = Number(raw);
    if (!Number.isFinite(qty) || qty < 0) return { error: `"${raw}" is not a quantity (${l.description}).` };
    if (qty > l.returnableQty) return { error: `Only ${l.returnableQty} of ${l.description} can still be returned.` };
    out.push({ item_id: l.id, qty, restock: get(`restock_${l.id}`) === "on" });
  }
  if (!out.length) return { error: "Enter how many of each item came back." };
  return { lines: out };
}

/** How the money can go back: the country's money methods, and the customer's account if there is a customer. */
export function refundMethods(country: Country, hasCustomer: boolean): string[] {
  return [...moneyMethods(country), ...(hasCustomer ? ["credit"] : [])];
}

/** The refund method to suggest: the way they paid (a credit sale goes back to the account). */
export function defaultRefund(saleMethod: string, country: Country, hasCustomer: boolean): string {
  const allowed = refundMethods(country, hasCustomer);
  return allowed.includes(saleMethod) ? saleMethod : "cash";
}
