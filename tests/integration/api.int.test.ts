/**
 * End-to-end: the public API (/api/v1) and webhooks against the local Docker stack.
 * Requests go through the real handler and database; webhooks go to a receiver on this machine.
 *
 *   docker compose up -d && npm run test:integration
 */
import { createServer, type Server } from "node:http";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const env = Object.fromEntries(
  readFileSync("docker/local.env", "utf8")
    .split("\n")
    .filter((l) => /^[A-Z_]+=/.test(l))
    .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]),
);
Object.assign(process.env, {
  NEXT_PUBLIC_SUPABASE_URL: process.env.SUPABASE_TEST_URL ?? "http://localhost:8000",
  SUPABASE_SERVICE_ROLE_KEY: env.SERVICE_ROLE_KEY,
  WHATSAPP_VERIFY_TOKEN: "test",
  WHATSAPP_APP_SECRET: "test",
  WEBHOOKS_ALLOW_PRIVATE: "1", // the receiver below listens on 127.0.0.1
});
const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, env.SERVICE_ROLE_KEY, { auth: { persistSession: false } });

const BIZ = "d0000000-0000-0000-0000-000000000001"; // seeded Demo Hardware
const CEMENT = "d3000000-0000-0000-0000-000000000001";
const run = Date.now();

const { handleApi, matchRoute } = await import("@/lib/api/handler");
const { generateApiKey, hashApiKey, keyPrefix } = await import("@/lib/api/keys");
const { verifySignature } = await import("@/lib/webhooks/events");
const { dispatchWebhooks } = await import("@/lib/webhooks/dispatch");

let fullKey = "";
let readKey = "";
const keyIds: string[] = [];
let endpointId = "";
let server: Server;
const received: { headers: Record<string, string | string[] | undefined>; body: string }[] = [];

async function call(method: string, path: string, body?: unknown, key = fullKey) {
  const req = new Request(`http://localhost/api/v1/${path}`, {
    method,
    headers: { ...(key && { authorization: `Bearer ${key}` }), ...(body !== undefined && { "content-type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const res = await handleApi(req, path.split("?")[0].split("/"));
  return { status: res.status, headers: res.headers, json: (await res.json()) as Record<string, any> }; // eslint-disable-line @typescript-eslint/no-explicit-any -- API responses are checked field by field
}

async function makeKey(scopes: string[]) {
  const { data: owner } = await db.from("business_users").select("id").eq("business_id", BIZ).eq("role", "owner").limit(1).single();
  const key = generateApiKey();
  const { data } = await db
    .from("api_keys")
    .insert({ business_id: BIZ, name: `int ${run}`, prefix: keyPrefix(key), key_hash: hashApiKey(key), scopes, created_by: owner!.id })
    .select("id")
    .single();
  keyIds.push(data!.id);
  return key;
}

beforeAll(async () => {
  server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      received.push({ headers: req.headers, body });
      res.writeHead(req.url === "/broken" ? 500 : 200).end("ok");
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  // other test receivers left in the dev database would only slow the run down
  await db.from("webhook_endpoints").update({ active: false }).eq("business_id", BIZ);
  const { data: ep } = await db
    .from("webhook_endpoints")
    .insert({ business_id: BIZ, url: `http://127.0.0.1:${port}/hook`, events: ["sale.created", "customer.created", "stock.changed"], secret: `whsec_int${run}` })
    .select("id")
    .single();
  endpointId = ep!.id;
  fullKey = await makeKey(["products:read", "products:write", "customers:read", "customers:write", "sales:read", "sales:write", "payments:read", "orders:read"]);
  readKey = await makeKey(["sales:read"]);
});

afterAll(async () => {
  await db.from("webhook_endpoints").delete().eq("id", endpointId);
  await db.from("api_keys").delete().in("id", keyIds);
  server.close();
});

describe("API", () => {
  it("routes requests and says which methods an address takes", () => {
    expect("route" in matchRoute("GET", ["sales", "abc"])).toBe(true);
    expect(matchRoute("DELETE", ["sales"])).toEqual({ allowed: ["GET", "POST"] });
    expect(matchRoute("GET", ["nothing"])).toEqual({ allowed: [] });
  });

  it("needs a valid key and the right permission", async () => {
    expect((await call("GET", "shop", undefined, "")).status).toBe(401);
    expect((await call("GET", "shop", undefined, "mk_live_" + "x".repeat(40))).status).toBe(401);
    const shop = await call("GET", "shop");
    expect(shop.json).toMatchObject({ object: "shop", id: BIZ, currency: "BWP" });
    expect(shop.headers.get("x-ratelimit-limit")).toBe("120");
    const denied = await call("GET", "customers", undefined, readKey);
    expect(denied.status).toBe(403);
    expect(denied.json.error.message).toContain("customers:read");
  });

  it("adds a customer and records a sale once, however many times it is sent", async () => {
    const phone = `7${String(run).slice(-7)}`;
    const c = await call("POST", "customers", { name: `API Customer ${run}`, phone, tags: ["POS"] });
    expect(c.status).toBe(201);
    expect(c.json).toMatchObject({ object: "customer", phone: `+267${phone}`, tags: ["pos"], source: "api", balance: 0 });
    expect((await call("POST", "customers", { name: "Again", phone })).status).toBe(409);
    const found = await call("GET", `customers?phone=${phone}`);
    expect(found.json.data.map((x: { id: string }) => x.id)).toEqual([c.json.id]);

    const sale = { reference: randomUUID(), payment_method: "credit", customer_id: c.json.id, items: [{ product_id: CEMENT, qty: 2, unit_price: 9000 }] };
    const first = await call("POST", "sales", sale);
    expect(first.status).toBe(201);
    expect(first.json).toMatchObject({ object: "sale", kind: "sale", total: 18000, reference: sale.reference, customer: { id: c.json.id } });
    expect(first.json.items[0]).toMatchObject({ product_id: CEMENT, qty: 2, unit_price: 9000, list_price: 9500 });
    const again = await call("POST", "sales", sale);
    expect(again.status).toBe(200);
    expect(again.json.id).toBe(first.json.id);
    expect((await call("GET", `customers/${c.json.id}`)).json.balance).toBe(18000);
    expect((await call("GET", `sales/${first.json.id}`, undefined, readKey)).json.number).toBe(first.json.number);

    // the shop's other system hears about it, signed
    await dispatchWebhooks({ budgetMs: 10_000 });
    const events = received.map((r) => ({ ...r, event: JSON.parse(r.body) }));
    const saleEvent = events.find((e) => e.event.type === "sale.created" && e.event.data.id === first.json.id);
    expect(saleEvent).toBeTruthy();
    expect(saleEvent!.event).toMatchObject({ object: "event", business_id: BIZ, currency: "BWP", data: { reference: sale.reference, total: 18000 } });
    expect(verifySignature(`whsec_int${run}`, saleEvent!.body, String(saleEvent!.headers["morekisi-signature"]), Math.floor(Date.now() / 1000))).toBe(true);
    expect(saleEvent!.headers["morekisi-event"]).toBe("sale.created");
    expect(events.some((e) => e.event.type === "customer.created" && e.event.data.id === c.json.id)).toBe(true);
    expect(events.some((e) => e.event.type === "stock.changed" && e.event.data.product_id === CEMENT && e.event.data.change === -2)).toBe(true);
    expect(events.filter((e) => e.event.type === "sale.created" && e.event.data.id === first.json.id)).toHaveLength(1);
  });

  it("checks what is sent and explains the problem", async () => {
    const bad = await call("POST", "products", { name: "Thing", price: "95.00" });
    expect(bad.status).toBe(400);
    expect(bad.json.error.code).toBe("invalid_request");
    expect((await call("POST", "sales", { reference: randomUUID(), payment_method: "cash", items: [{ product_id: randomUUID(), qty: 1 }] })).status).toBe(422);
    expect((await call("GET", `products/${randomUUID()}`)).status).toBe(404);
    expect((await call("PATCH", "products/not-an-id", { price: 1 })).status).toBe(404);
  });

  it("pages through lists", async () => {
    const p1 = await call("GET", "products?limit=2");
    expect(p1.json.data).toHaveLength(2);
    expect(p1.json.has_more).toBe(true);
    const p2 = await call("GET", `products?limit=2&starting_after=${p1.json.next_starting_after}`);
    expect(p2.json.data[0].id).not.toBe(p1.json.data[0].id);
    expect(p2.json.data[0].id).not.toBe(p1.json.data[1].id);
  });

  it("limits requests per minute and stops cancelled keys", async () => {
    const id = keyIds[1];
    const minute = Math.floor(Date.now() / 60_000) * 60_000; // this minute and the next, in case it ticks over
    await db.from("api_usage").upsert([0, 60_000].map((m) => ({ key_id: id, minute: new Date(minute + m).toISOString(), hits: 500 })));
    const limited = await call("GET", "sales", undefined, readKey);
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
    await db.from("api_keys").update({ revoked_at: new Date().toISOString() }).eq("id", id);
    expect((await call("GET", "sales", undefined, readKey)).status).toBe(401);
  });
});
