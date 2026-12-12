import "server-only";
import { lookup } from "node:dns";
import http from "node:http";
import https from "node:https";
import type { LookupFunction } from "node:net";
import { adminClient } from "@/lib/db/server";
import { country } from "@/lib/countries";
import { isPrivateAddress, signatureHeader } from "./events";

/**
 * Sends webhook deliveries that are due (recorded by the database when things happen) and records
 * each result; the database schedules retries. Safe to run from several places at once.
 */

const TIMEOUT_MS = 10_000;

/** Only for local testing: lets webhooks go to http:// and private addresses. Never set it in production. */
export const allowPrivateWebhooks = () => process.env.WEBHOOKS_ALLOW_PRIVATE === "1" && process.env.NODE_ENV !== "production";

/**
 * Resolves the host and refuses private addresses. Node connects to the address returned here,
 * so a name that resolves differently a second time can't redirect the request inside our network.
 */
const safeLookup: LookupFunction = (hostname, options, callback) => {
  lookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return callback(err, "", 4);
    const list = addresses as unknown as { address: string; family: number }[];
    if (!allowPrivateWebhooks() && list.some((a) => isPrivateAddress(a.address))) {
      return callback(Object.assign(new Error("address is not on the public internet"), { code: "EPRIVATE" }), "", 4);
    }
    if ((options as { all?: boolean }).all) return (callback as unknown as (e: null, a: typeof list) => void)(null, list);
    callback(null, list[0].address, list[0].family);
  });
};

export interface PostResult {
  ok: boolean;
  status: number | null;
  error: string | null;
}

/** POSTs a JSON body. Redirects are not followed; 2xx counts as delivered. */
export function postJson(url: string, body: string, headers: Record<string, string>): Promise<PostResult> {
  return new Promise((resolve) => {
    let u: URL;
    try {
      u = new URL(url);
    } catch {
      return resolve({ ok: false, status: null, error: "invalid address" });
    }
    if (u.protocol !== "https:" && !(u.protocol === "http:" && allowPrivateWebhooks())) return resolve({ ok: false, status: null, error: "address must use https" });
    const mod = u.protocol === "https:" ? https : http;
    const req = mod.request(u, { method: "POST", headers: { ...headers, "content-length": Buffer.byteLength(body).toString() }, lookup: safeLookup, timeout: TIMEOUT_MS }, (res) => {
      const status = res.statusCode ?? 0;
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (chunk: string) => {
        if (text.length < 300) text += chunk;
      });
      res.on("end", () => resolve({ ok: status >= 200 && status < 300, status, error: status >= 200 && status < 300 ? null : `HTTP ${status}${text ? `: ${text.slice(0, 200)}` : ""}` }));
      res.on("error", (e) => resolve({ ok: false, status, error: e.message }));
    });
    req.on("timeout", () => req.destroy(new Error(`no answer within ${TIMEOUT_MS / 1000} seconds`)));
    req.on("error", (e) => resolve({ ok: false, status: null, error: e.message }));
    req.end(body);
  });
}

interface Claimed {
  delivery_id: number;
  attempts: number;
  endpoint_id: string;
  url: string;
  secret: string;
  event_id: string;
  event_type: string;
  event_data: unknown;
  event_created_at: string;
  business_id: string;
  country: string;
}

/** The body we send: the event with its data (the object as the API shows it). */
export function eventBody(e: { id: string; type: string; createdAt: string; businessId: string; currency: string; data: unknown }): string {
  return JSON.stringify({ id: e.id, object: "event", type: e.type, created_at: e.createdAt, business_id: e.businessId, currency: e.currency, data: e.data });
}

async function deliver(d: Claimed): Promise<boolean> {
  const body = eventBody({ id: d.event_id, type: d.event_type, createdAt: d.event_created_at, businessId: d.business_id, currency: country(d.country).currency.code, data: d.event_data });
  const r = await postJson(d.url, body, {
    "content-type": "application/json",
    "user-agent": "Morekisi-Webhooks/1.0",
    "morekisi-event": d.event_type,
    "morekisi-event-id": d.event_id,
    "morekisi-delivery": String(d.delivery_id),
    "morekisi-signature": signatureHeader(d.secret, body, Math.floor(Date.now() / 1000)),
  });
  const { error } = await adminClient().rpc("finish_webhook_delivery", { p_delivery: d.delivery_id, p_ok: r.ok, p_status: r.status, p_error: r.error });
  if (error) console.error("finish_webhook_delivery failed", d.delivery_id, error.message);
  return r.ok;
}

/** Sends what's due, a few at a time, for up to `budgetMs`. Returns how many were sent and failed. */
export async function dispatchWebhooks({ limit = 50, budgetMs = 45_000 }: { limit?: number; budgetMs?: number } = {}) {
  const started = Date.now();
  let sent = 0;
  let failed = 0;
  while (Date.now() - started < budgetMs) {
    const { data, error } = await adminClient().rpc("claim_webhook_deliveries", { p_limit: limit });
    if (error) {
      console.error("claim_webhook_deliveries failed", error.message);
      break;
    }
    const batch = (data ?? []) as Claimed[];
    for (let i = 0; i < batch.length; i += 5) {
      const results = await Promise.all(batch.slice(i, i + 5).map(deliver));
      sent += results.filter(Boolean).length;
      failed += results.filter((ok) => !ok).length;
    }
    if (batch.length < limit) break;
  }
  return { sent, failed };
}

/** Old usage counters and events (30 days) are removed by the cron job. */
export async function cleanUpWebhooks() {
  const db = adminClient();
  await db.from("api_usage").delete().lt("minute", new Date(Date.now() - 86_400_000).toISOString());
  await db.from("webhook_events").delete().lt("created_at", new Date(Date.now() - 30 * 86_400_000).toISOString());
}
