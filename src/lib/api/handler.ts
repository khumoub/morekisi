import "server-only";
import { after } from "next/server";
import { adminClient } from "@/lib/db/server";
import { accessFor, type SubscriptionStatus } from "@/lib/billing/access";
import { country as countryOf, type Country } from "@/lib/countries";
import { toE164 } from "@/lib/phone";
import { dispatchWebhooks } from "@/lib/webhooks/dispatch";
import { bearerKey, hashApiKey, RATE_LIMIT, type Scope } from "./keys";
import { customerInput, listParams, paymentInput, productInput, saleInput, stockCountInput, UUID } from "./validate";

/**
 * The Morekisi API (/api/v1/...). Every request needs `Authorization: Bearer <key>`; the key
 * decides the shop and what may be done. Responses are JSON; errors are { error: { code, message } }.
 * Documentation: /developers.
 */

interface Ctx {
  keyId: string;
  businessId: string;
  businessName: string;
  userId: string;
  scopes: Scope[];
  country: Country;
  timezone: string;
  remaining: number;
}

type Handler = (ctx: Ctx, req: Request, params: string[]) => Promise<Response>;
interface Route {
  method: "GET" | "POST" | "PATCH";
  path: string[]; // ":id" matches an id
  scope: Scope | null;
  handler: Handler;
}

export const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers } });
export const apiError = (status: number, code: string, message: string, headers: Record<string, string> = {}) => json({ error: { code, message } }, status, headers);

const notFound = (what: string) => apiError(404, "not_found", `No ${what} with that id in this shop.`);

/** Errors raised by database functions are explanations meant for people ("lay-bye not found", "… is not stock-tracked"). */
function dbError(e: { message: string; code?: string }): Response {
  if (e.code === "23505") return apiError(409, "conflict", "Another record already has that value (e.g. the same code, barcode or phone number).");
  if (e.code === "P0001") return apiError(422, "rejected", e.message);
  console.error("api database error", e);
  return apiError(500, "server_error", "Something went wrong on our side. Try again; if it keeps happening, contact Morekisi support.");
}

async function body(req: Request): Promise<{ ok: true; value: unknown } | { ok: false; res: Response }> {
  if (!(req.headers.get("content-type") ?? "").includes("application/json")) return { ok: false, res: apiError(415, "unsupported_media_type", "Send JSON with Content-Type: application/json.") };
  const text = await req.text();
  if (text.length > 1_000_000) return { ok: false, res: apiError(413, "too_large", "The request is too large (1 MB at most).") };
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false, res: apiError(400, "invalid_json", "The body is not valid JSON.") };
  }
}

const invalid = (message: string) => apiError(400, "invalid_request", message);

/** Webhooks for what an API call just changed go out straight away instead of waiting for the next cron run. */
function kick() {
  const send = () => dispatchWebhooks({ budgetMs: 10_000 }).catch((e) => console.error("webhook dispatch failed", e));
  try {
    after(send);
  } catch {
    void send(); // called outside a Next.js request (tests, scripts)
  }
}

async function owned(table: string, id: string, businessId: string): Promise<boolean> {
  if (!UUID.test(id)) return false;
  const { data } = await adminClient().from(table).select("id").eq("id", id).eq("business_id", businessId).maybeSingle();
  return !!data;
}

async function one(fn: string, id: string): Promise<unknown> {
  const { data, error } = await adminClient().rpc(fn, { p_id: id });
  if (error) throw error;
  return data;
}

function listHandler(resource: string, filters: string[], prepare?: (f: Record<string, string | boolean>, ctx: Ctx) => string | null): Handler {
  return async (ctx, req) => {
    const p = listParams(new URL(req.url).searchParams, filters);
    if (!p.ok) return invalid(p.error);
    const problem = prepare?.(p.value.filters, ctx);
    if (problem) return invalid(problem);
    const { data, error } = await adminClient().rpc("api_list", { p_business: ctx.businessId, p_resource: resource, p_limit: p.value.limit + 1, p_after: p.value.after, p_filters: p.value.filters });
    if (error) return dbError(error);
    const rows = (data ?? []) as { id: string }[];
    const page = rows.slice(0, p.value.limit);
    const hasMore = rows.length > p.value.limit;
    return json({ object: "list", data: page, has_more: hasMore, next_starting_after: hasMore ? page[page.length - 1].id : null });
  };
}

function getHandler(table: string, fn: string, what: string): Handler {
  return async (ctx, _req, [id]) => {
    if (!(await owned(table, id, ctx.businessId))) return notFound(what);
    return json(await one(fn, id));
  };
}

const ROUTES: Route[] = [
  {
    method: "GET",
    path: ["shop"],
    scope: null,
    handler: async (ctx) =>
      json({ object: "shop", id: ctx.businessId, name: ctx.businessName, country: ctx.country.code, currency: ctx.country.currency.code, currency_minor_units: 2, timezone: ctx.timezone, scopes: ctx.scopes }),
  },

  // Products and stock
  { method: "GET", path: ["products"], scope: "products:read", handler: listHandler("products", ["active"]) },
  { method: "GET", path: ["products", ":id"], scope: "products:read", handler: getHandler("products", "api_product_json", "product") },
  {
    method: "POST",
    path: ["products"],
    scope: "products:write",
    handler: async (ctx, req) => {
      const b = await body(req);
      if (!b.ok) return b.res;
      const input = productInput(b.value, false);
      if (!input.ok) return invalid(input.error);
      const { data, error } = await adminClient()
        .from("products")
        .insert({ business_id: ctx.businessId, ...input.value })
        .select("id")
        .single();
      if (error) return dbError(error);
      kick();
      return json(await one("api_product_json", data.id), 201);
    },
  },
  {
    method: "PATCH",
    path: ["products", ":id"],
    scope: "products:write",
    handler: async (ctx, req, [id]) => {
      if (!(await owned("products", id, ctx.businessId))) return notFound("product");
      const b = await body(req);
      if (!b.ok) return b.res;
      const input = productInput(b.value, true);
      if (!input.ok) return invalid(input.error);
      const { error } = await adminClient().from("products").update(input.value).eq("id", id).eq("business_id", ctx.businessId);
      if (error) return dbError(error);
      kick();
      return json(await one("api_product_json", id));
    },
  },
  {
    method: "GET",
    path: ["stock"],
    scope: "products:read",
    handler: async (ctx) => {
      const { data, error } = await adminClient()
        .from("product_stock")
        .select("product_id, name, unit, on_hand, reserved, available, reorder_level, low_stock")
        .eq("business_id", ctx.businessId)
        .eq("track_stock", true)
        .order("name")
        .limit(10000);
      if (error) return dbError(error);
      return json({
        object: "list",
        data: (data ?? []).map((s) => ({ object: "stock", product_id: s.product_id, name: s.name, unit: s.unit, on_hand: Number(s.on_hand), reserved: Number(s.reserved), available: Number(s.available), reorder_level: Number(s.reorder_level), low: s.low_stock })),
        has_more: false,
        next_starting_after: null,
      });
    },
  },
  {
    method: "POST",
    path: ["stock", "counts"],
    scope: "stock:write",
    handler: async (ctx, req) => {
      const b = await body(req);
      if (!b.ok) return b.res;
      const input = stockCountInput(b.value);
      if (!input.ok) return invalid(input.error);
      const { data, error } = await adminClient()
        .rpc("apply_stock_count", { p_business: ctx.businessId, p_user: ctx.userId, p_items: input.value.items, p_channel: "dashboard", p_approved_by: ctx.userId, p_branch: input.value.branchId })
        .single();
      if (error) return dbError(error.message.includes("not found") ? { ...error, code: "P0001" } : error);
      const c = data as { id: string; count_no: string; lines: number; lines_changed: number; variance_value: number; branch_id: string; created_at: string };
      kick();
      return json({ object: "stock_count", id: c.id, number: c.count_no, lines: c.lines, lines_changed: c.lines_changed, branch_id: c.branch_id, created_at: c.created_at }, 201);
    },
  },

  // Customers
  {
    method: "GET",
    path: ["customers"],
    scope: "customers:read",
    handler: listHandler("customers", ["phone", "from", "to"], (f, ctx) => {
      if (typeof f.phone !== "string") return null;
      const e164 = toE164(f.phone, ctx.country);
      if (!e164) return '"phone" is not a valid phone number.';
      f.phone = e164;
      return null;
    }),
  },
  { method: "GET", path: ["customers", ":id"], scope: "customers:read", handler: getHandler("customers", "api_customer_json", "customer") },
  {
    method: "POST",
    path: ["customers"],
    scope: "customers:write",
    handler: async (ctx, req) => {
      const b = await body(req);
      if (!b.ok) return b.res;
      const input = customerInput(b.value, false, ctx.country);
      if (!input.ok) return invalid(input.error);
      const { data, error } = await adminClient()
        .from("customers")
        .insert({ business_id: ctx.businessId, source: "api", ...input.value })
        .select("id")
        .single();
      if (error) return error.code === "23505" ? apiError(409, "conflict", "A customer with that phone number already exists. Find them with GET /customers?phone=…") : dbError(error);
      kick();
      return json(await one("api_customer_json", data.id), 201);
    },
  },
  {
    method: "PATCH",
    path: ["customers", ":id"],
    scope: "customers:write",
    handler: async (ctx, req, [id]) => {
      if (!(await owned("customers", id, ctx.businessId))) return notFound("customer");
      const b = await body(req);
      if (!b.ok) return b.res;
      const input = customerInput(b.value, true, ctx.country);
      if (!input.ok) return invalid(input.error);
      const { error } = await adminClient().from("customers").update(input.value).eq("id", id).eq("business_id", ctx.businessId);
      if (error) return error.code === "23505" ? apiError(409, "conflict", "Another customer already has that phone number.") : dbError(error);
      kick();
      return json(await one("api_customer_json", id));
    },
  },

  // Sales
  { method: "GET", path: ["sales"], scope: "sales:read", handler: listHandler("sales", ["from", "to", "customer_id"]) },
  { method: "GET", path: ["sales", ":id"], scope: "sales:read", handler: getHandler("sales", "api_sale_json", "sale") },
  {
    method: "POST",
    path: ["sales"],
    scope: "sales:write",
    handler: async (ctx, req) => {
      const b = await body(req);
      if (!b.ok) return b.res;
      const input = saleInput(b.value);
      if (!input.ok) return invalid(input.error);
      const s = input.value;
      const db = adminClient();
      const ids = s.items.map((i) => i.productId);
      const { data: products } = await db.from("products").select("id, active").eq("business_id", ctx.businessId).in("id", ids);
      if ((products ?? []).length !== ids.length) return apiError(422, "rejected", "Some product_id values are not products of this shop.");
      if (products!.some((p) => !p.active)) return apiError(422, "rejected", "A product in the sale is switched off (active: false).");
      if (s.customerId && !(await owned("customers", s.customerId, ctx.businessId))) return apiError(422, "rejected", "customer_id is not a customer of this shop.");
      const { data, error } = await db
        .rpc("create_sale_once", {
          p_business: ctx.businessId,
          p_user: ctx.userId,
          p_customer: s.customerId,
          p_method: s.method,
          p_items: s.items.map((i) => ({ product_id: i.productId, qty: i.qty, ...(i.unitPrice !== undefined && { unit_price: i.unitPrice }) })),
          p_client_ref: s.reference,
          p_sold_at: s.soldAt,
        })
        .single();
      if (error) return dbError(error.code ? error : { ...error, code: "P0001" });
      const { sale, already } = data as { sale: { id: string; business_id: string }; already: boolean };
      if (sale.business_id !== ctx.businessId) return apiError(409, "conflict", "That reference was already used.");
      if (!already) kick();
      return json(await one("api_sale_json", sale.id), already ? 200 : 201);
    },
  },

  // Payments
  { method: "GET", path: ["payments"], scope: "payments:read", handler: listHandler("payments", ["from", "to", "customer_id"]) },
  { method: "GET", path: ["payments", ":id"], scope: "payments:read", handler: getHandler("payments", "api_payment_json", "payment") },
  {
    method: "POST",
    path: ["payments"],
    scope: "payments:write",
    handler: async (ctx, req) => {
      const b = await body(req);
      if (!b.ok) return b.res;
      const input = paymentInput(b.value, ctx.country);
      if (!input.ok) return invalid(input.error);
      const p = input.value;
      if (!(await owned("customers", p.customerId, ctx.businessId))) return apiError(422, "rejected", "customer_id is not a customer of this shop.");
      const { data, error } = await adminClient()
        .rpc("record_payment", { p_business: ctx.businessId, p_user: ctx.userId, p_customer: p.customerId, p_amount: p.amount, p_method: p.method, p_reference: p.reference })
        .single();
      if (error) return dbError(error);
      kick();
      return json(await one("api_payment_json", (data as { id: string }).id), 201);
    },
  },

  // Orders
  { method: "GET", path: ["orders"], scope: "orders:read", handler: listHandler("orders", ["status", "from", "to"]) },
  { method: "GET", path: ["orders", ":id"], scope: "orders:read", handler: getHandler("orders", "api_order_json", "order") },
];

/** Finds the route for a method and path; `allowed` lists the methods the path takes (for 405). */
export function matchRoute(method: string, path: string[]): { route: Route; params: string[] } | { allowed: string[] } {
  const allowed: string[] = [];
  for (const r of ROUTES) {
    if (r.path.length !== path.length) continue;
    const params: string[] = [];
    if (!r.path.every((seg, i) => (seg === ":id" ? (params.push(path[i]), true) : seg === path[i]))) continue;
    if (r.method === method) return { route: r, params };
    allowed.push(r.method);
  }
  return { allowed };
}

/** Seconds until the next minute starts, when the rate limit resets. */
const secondsToNextMinute = () => 60 - new Date().getUTCSeconds();

export async function handleApi(req: Request, path: string[]): Promise<Response> {
  const m = matchRoute(req.method, path);
  if (!("route" in m)) {
    return m.allowed.length
      ? apiError(405, "method_not_allowed", `Use ${m.allowed.join(" or ")} for this address.`, { allow: m.allowed.join(", ") })
      : apiError(404, "not_found", "There is no such API address. See /developers for the list.");
  }

  const key = bearerKey(req.headers.get("authorization"));
  if (!key) return apiError(401, "unauthorized", "Send your API key as: Authorization: Bearer mk_live_…  (create keys in Morekisi under Settings → Integrations).");
  const { data, error } = await adminClient().rpc("api_authenticate", { p_hash: hashApiKey(key) });
  if (error) return dbError(error);
  const k = ((data ?? []) as {
    key_id: string;
    business_id: string;
    user_id: string;
    scopes: Scope[];
    hits: number;
    plan: string;
    status: SubscriptionStatus;
    trial_ends_at: string;
    paid_until: string | null;
    country: string;
    timezone: string;
    business_name: string;
  }[])[0];
  if (!k) return apiError(401, "unauthorized", "This API key is not valid or has been cancelled.");

  const rate = { "x-ratelimit-limit": String(RATE_LIMIT), "x-ratelimit-remaining": String(Math.max(0, RATE_LIMIT - k.hits)) };
  if (k.hits > RATE_LIMIT) return apiError(429, "rate_limited", `Too many requests: at most ${RATE_LIMIT} a minute per key.`, { ...rate, "retry-after": String(secondsToNextMinute()) });
  if (accessFor({ plan: k.plan, status: k.status, trialEndsAt: k.trial_ends_at, paidUntil: k.paid_until }).blocked) {
    return apiError(402, "subscription_inactive", "This shop's Morekisi subscription is not active. The owner can renew it under Plan & billing.", rate);
  }
  const { route, params } = m;
  if (route.scope && !k.scopes.includes(route.scope)) return apiError(403, "forbidden", `This key can't do that: it needs the "${route.scope}" permission. The owner can make a key with it under Settings → Integrations.`, rate);

  const ctx: Ctx = { keyId: k.key_id, businessId: k.business_id, businessName: k.business_name, userId: k.user_id, scopes: k.scopes, country: countryOf(k.country), timezone: k.timezone, remaining: RATE_LIMIT - k.hits };
  try {
    const res = await route.handler(ctx, req, params);
    for (const [h, v] of Object.entries(rate)) res.headers.set(h, v);
    return res;
  } catch (e) {
    return dbError(e as { message: string; code?: string });
  }
}
