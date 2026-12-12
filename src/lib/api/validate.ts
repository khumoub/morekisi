import { moneyMethods, type Country } from "@/lib/countries";
import { counterSaleProblem } from "@/lib/counter";
import { toE164, toWaId } from "@/lib/phone";

/**
 * Checks for what other systems send to the API. Pure functions: each returns the database fields
 * to write, or a message saying what is wrong (sent back as a 400 / 422 error).
 * Amounts are integers in the currency's minor unit (thebe for pula), as everywhere in the API.
 */

export type Checked<T> = { ok: true; value: T } | { ok: false; error: string };
const bad = (error: string): { ok: false; error: string } => ({ ok: false, error });

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isAmount = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 1e13;

function text(body: Record<string, unknown>, key: string, max: number, opts: { required?: boolean; nullable?: boolean } = {}): Checked<string | null | undefined> {
  const v = body[key];
  if (v === undefined) return opts.required ? bad(`"${key}" is required.`) : { ok: true, value: undefined };
  if (v === null || v === "") return opts.required ? bad(`"${key}" is required.`) : { ok: true, value: null };
  if (typeof v !== "string") return bad(`"${key}" must be text.`);
  const t = v.trim();
  if (opts.required && !t) return bad(`"${key}" is required.`);
  if (t.length > max) return bad(`"${key}" can be at most ${max} characters.`);
  return { ok: true, value: t || null };
}

function unknownKeys(body: Record<string, unknown>, allowed: string[]): string | null {
  const extra = Object.keys(body).filter((k) => !allowed.includes(k));
  return extra.length ? `Unknown field${extra.length > 1 ? "s" : ""}: ${extra.join(", ")}.` : null;
}

// ---------------------------------------------------------------------------------------------

const PRODUCT_FIELDS = ["name", "sku", "barcode", "unit", "price", "trade_price", "cost_price", "reorder_level", "active", "show_in_shop", "track_stock", "description"];

/** A product to add (`partial` false: name and price needed) or the fields to change. */
export function productInput(body: unknown, partial: boolean): Checked<Record<string, unknown>> {
  if (!isObj(body)) return bad("Send a JSON object.");
  const extra = unknownKeys(body, PRODUCT_FIELDS);
  if (extra) return bad(extra);
  const out: Record<string, unknown> = {};
  const name = text(body, "name", 120, { required: !partial });
  if (!name.ok) return name;
  if (name.value !== undefined) {
    if (name.value === null) return bad('"name" is required.');
    out.name = name.value;
  }
  for (const [key, max] of [
    ["sku", 40],
    ["description", 2000],
  ] as const) {
    const t = text(body, key, max);
    if (!t.ok) return t;
    if (t.value !== undefined) out[key] = t.value;
  }
  const barcode = text(body, "barcode", 40);
  if (!barcode.ok) return barcode;
  if (barcode.value !== undefined) {
    if (barcode.value !== null && !/^[0-9A-Za-z-]{4,40}$/.test(barcode.value.replace(/\s+/g, ""))) return bad('"barcode" must be 4 to 40 letters, digits or dashes.');
    out.barcode = barcode.value?.replace(/\s+/g, "") ?? null;
  }
  const unit = text(body, "unit", 20);
  if (!unit.ok) return unit;
  if (unit.value) out.unit = unit.value.toLowerCase();
  else if (!partial) out.unit = "each";

  if (body.price !== undefined || !partial) {
    if (!isAmount(body.price)) return bad('"price" must be a whole number of thebe (cents), 0 or more, e.g. 9500 for 95.00.');
    out.sell_price = body.price;
  }
  for (const [key, col] of [
    ["trade_price", "trade_price"],
    ["cost_price", "cost_price"],
  ] as const) {
    if (body[key] === undefined) continue;
    if (body[key] !== null && !isAmount(body[key])) return bad(`"${key}" must be a whole number of thebe (cents), 0 or more, or null.`);
    if (key === "cost_price" && body[key] === null) continue; // cost stays as it is
    out[col] = body[key];
  }
  if (body.reorder_level !== undefined) {
    const r = body.reorder_level;
    if (typeof r !== "number" || !Number.isFinite(r) || r < 0 || r > 1e9) return bad('"reorder_level" must be a number, 0 or more.');
    out.reorder_level = r;
  }
  for (const key of ["active", "show_in_shop", "track_stock"]) {
    if (body[key] === undefined) continue;
    if (typeof body[key] !== "boolean") return bad(`"${key}" must be true or false.`);
    out[key] = body[key];
  }
  if (partial && Object.keys(out).length === 0) return bad("Nothing to change.");
  return { ok: true, value: out };
}

// ---------------------------------------------------------------------------------------------

const CUSTOMER_FIELDS = ["name", "phone", "company", "tags", "trade", "credit_limit", "notes"];

export function customerInput(body: unknown, partial: boolean, country: Country): Checked<Record<string, unknown>> {
  if (!isObj(body)) return bad("Send a JSON object.");
  const extra = unknownKeys(body, CUSTOMER_FIELDS);
  if (extra) return bad(extra);
  const out: Record<string, unknown> = {};
  const name = text(body, "name", 120, { required: !partial });
  if (!name.ok) return name;
  if (name.value !== undefined) {
    if (name.value === null || name.value.length < 2) return bad('"name" must be at least 2 characters.');
    out.name = name.value;
  }
  const phone = text(body, "phone", 30);
  if (!phone.ok) return phone;
  if (phone.value !== undefined) {
    const e164 = phone.value ? toE164(phone.value, country) : null;
    if (phone.value && !e164) return bad(`"phone" is not a valid phone number, e.g. ${country.examplePhone} or +${country.dialCode}…`);
    out.phone = e164;
    out.wa_id = e164 ? toWaId(e164) : null;
  }
  for (const [key, max] of [
    ["company", 120],
    ["notes", 2000],
  ] as const) {
    const t = text(body, key, max);
    if (!t.ok) return t;
    if (t.value !== undefined) out[key] = t.value;
  }
  if (body.tags !== undefined) {
    if (!Array.isArray(body.tags) || body.tags.length > 20 || body.tags.some((t) => typeof t !== "string" || t.trim().length === 0 || t.length > 40)) {
      return bad('"tags" must be a list of up to 20 short words.');
    }
    out.tags = [...new Set((body.tags as string[]).map((t) => t.trim().toLowerCase()))];
  }
  if (body.trade !== undefined) {
    if (typeof body.trade !== "boolean") return bad('"trade" must be true or false.');
    out.trade = body.trade;
  }
  if (body.credit_limit !== undefined) {
    if (!isAmount(body.credit_limit)) return bad('"credit_limit" must be a whole number of thebe (cents), 0 or more (0 = no limit).');
    out.credit_limit = body.credit_limit;
  }
  if (partial && Object.keys(out).length === 0) return bad("Nothing to change.");
  return { ok: true, value: out };
}

// ---------------------------------------------------------------------------------------------

export interface SaleInput {
  items: { productId: string; qty: number; unitPrice?: number }[];
  method: string;
  customerId: string | null;
  reference: string;
  soldAt: string | null;
}

/** A sale sent by another system. `reference` (a UUID the sender makes) means sending it twice records it once. */
export function saleInput(body: unknown): Checked<SaleInput> {
  if (!isObj(body)) return bad("Send a JSON object.");
  const extra = unknownKeys(body, ["items", "payment_method", "customer_id", "reference", "sold_at"]);
  if (extra) return bad(extra);
  if (typeof body.reference !== "string" || !UUID.test(body.reference)) return bad('"reference" must be a UUID you make for this sale; sending the same reference again returns the sale already recorded.');
  if (body.customer_id != null && (typeof body.customer_id !== "string" || !UUID.test(body.customer_id))) return bad('"customer_id" must be a customer id.');
  if (!Array.isArray(body.items)) return bad('"items" must be a list of { product_id, qty, unit_price? }.');
  const items: SaleInput["items"] = [];
  for (const it of body.items) {
    if (!isObj(it)) return bad('Each item must be { product_id, qty, unit_price? }.');
    const ex = unknownKeys(it, ["product_id", "qty", "unit_price"]);
    if (ex) return bad(`In items: ${ex}`);
    if (it.unit_price != null && !isAmount(it.unit_price)) return bad('"unit_price" must be a whole number of thebe (cents), 0 or more.');
    items.push({ productId: it.product_id as string, qty: it.qty as number, ...(it.unit_price != null && { unitPrice: it.unit_price as number }) });
  }
  if (typeof body.sold_at === "string" && Date.parse(body.sold_at) > Date.now() + 5 * 60_000) return bad('"sold_at" can\'t be in the future.');
  const input: SaleInput = {
    items,
    method: typeof body.payment_method === "string" ? body.payment_method : "",
    customerId: (body.customer_id as string | null | undefined) ?? null,
    reference: body.reference,
    soldAt: (body.sold_at as string | null | undefined) ?? null,
  };
  const problem = counterSaleProblem({ items: input.items.map((i) => ({ productId: i.productId, qty: i.qty, unitPrice: i.unitPrice })), method: input.method, customerId: input.customerId, clientRef: input.reference, soldAt: input.soldAt });
  if (problem) {
    const api: Record<string, string> = {
      "Choose how the customer paid.": '"payment_method" must be one of: cash, card, eft, credit, or a mobile money method (e.g. orange_money).',
      "Choose the customer for a sale on account.": 'A sale with payment_method "credit" needs a "customer_id".',
      "A product appears twice.": "A product appears twice in items: add the quantities together.",
    };
    return bad(api[problem] ?? problem);
  }
  return { ok: true, value: input };
}

// ---------------------------------------------------------------------------------------------

export function paymentInput(body: unknown, country: Country): Checked<{ customerId: string; amount: number; method: string; reference: string | null }> {
  if (!isObj(body)) return bad("Send a JSON object.");
  const extra = unknownKeys(body, ["customer_id", "amount", "method", "reference"]);
  if (extra) return bad(extra);
  if (typeof body.customer_id !== "string" || !UUID.test(body.customer_id)) return bad('"customer_id" is required.');
  if (!isAmount(body.amount) || body.amount === 0) return bad('"amount" must be a whole number of thebe (cents), more than 0.');
  const methods = moneyMethods(country) as string[];
  if (typeof body.method !== "string" || !methods.includes(body.method)) return bad(`"method" must be one of: ${methods.join(", ")}.`);
  const ref = text(body, "reference", 100);
  if (!ref.ok) return ref;
  return { ok: true, value: { customerId: body.customer_id, amount: body.amount, method: body.method, reference: ref.value ?? null } };
}

export function stockCountInput(body: unknown): Checked<{ items: { product_id: string; counted: number }[]; branchId: string | null }> {
  if (!isObj(body)) return bad("Send a JSON object.");
  const extra = unknownKeys(body, ["items", "branch_id"]);
  if (extra) return bad(extra);
  if (body.branch_id != null && (typeof body.branch_id !== "string" || !UUID.test(body.branch_id))) return bad('"branch_id" must be a branch id.');
  if (!Array.isArray(body.items) || body.items.length === 0 || body.items.length > 500) return bad('"items" must be a list of 1 to 500 { product_id, counted }.');
  const items: { product_id: string; counted: number }[] = [];
  for (const it of body.items) {
    if (!isObj(it) || typeof it.product_id !== "string" || !UUID.test(it.product_id)) return bad("Each item needs a product_id.");
    if (typeof it.counted !== "number" || !Number.isFinite(it.counted) || it.counted < 0 || it.counted > 1e9) return bad('"counted" must be a number, 0 or more.');
    items.push({ product_id: it.product_id, counted: it.counted });
  }
  if (new Set(items.map((i) => i.product_id)).size !== items.length) return bad("A product appears twice in items.");
  return { ok: true, value: { items, branchId: (body.branch_id as string | null | undefined) ?? null } };
}

// ---------------------------------------------------------------------------------------------

export interface ListParams {
  limit: number;
  after: string | null;
  filters: Record<string, string | boolean>;
}

/** ?limit=&starting_after=&from=&to= and the resource's own filters. */
export function listParams(q: URLSearchParams, allowed: string[]): Checked<ListParams> {
  const limit = q.get("limit") === null ? 50 : Number(q.get("limit"));
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) return bad('"limit" must be 1 to 100.');
  const after = q.get("starting_after");
  if (after !== null && !UUID.test(after)) return bad('"starting_after" must be the id of the last object on the previous page.');
  const filters: Record<string, string | boolean> = {};
  for (const [k, v] of q.entries()) {
    if (k === "limit" || k === "starting_after") continue;
    if (!allowed.includes(k)) return bad(`Unknown filter "${k}". This list takes: ${["limit", "starting_after", ...allowed].join(", ")}.`);
    if (k === "from" || k === "to") {
      if (Number.isNaN(Date.parse(v))) return bad(`"${k}" must be a date or time, e.g. 2026-12-01 or 2026-12-01T08:00:00+02:00.`);
      filters[k] = new Date(v).toISOString();
    } else if (k === "active") {
      if (v !== "true" && v !== "false") return bad('"active" must be true or false.');
      filters[k] = v === "true";
    } else if (k === "customer_id") {
      if (!UUID.test(v)) return bad('"customer_id" must be a customer id.');
      filters[k] = v;
    } else filters[k] = v;
  }
  return { ok: true, value: { limit, after, filters } };
}
