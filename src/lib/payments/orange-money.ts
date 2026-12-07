/**
 * Orange Money Web Payment API (Orange Developer: "Orange Money Web Payment / M Payment").
 *
 *   1. POST {api}/oauth/v3/token                         (Basic client_id:client_secret) → access_token
 *   2. POST {api}/orange-money-webpay/{country}/v1/webpayment  → payment_url, pay_token, notif_token
 *   3. The customer pays on Orange's page; Orange POSTs {status, notif_token, txnid} to notif_url
 *   4. POST {api}/orange-money-webpay/{country}/v1/transactionstatus {order_id, amount, pay_token}
 *      → status SUCCESS | INITIATED | PENDING | EXPIRED | FAILED
 *
 * Morekisi treats a payment as paid only after step 4 says SUCCESS. Country path and currency come
 * from settings (sandbox: "dev" and "OUV"); confirm Botswana's values with Orange when you sign up.
 * No "server-only" here so the logic can be tested with a fake fetch.
 */

export interface OrangeMoneyCredentials {
  clientId: string;
  clientSecret: string;
  merchantKey: string;
}

export interface OrangeMoneyConfig extends OrangeMoneyCredentials {
  apiBase: string;
  country: string;
  currency: string;
}

export type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body: string }) => Promise<{
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}>;

export type OrangeStatus = "SUCCESS" | "INITIATED" | "PENDING" | "EXPIRED" | "FAILED";

/** Platform settings (Morekisi's own merchant account and the API location) from the environment. */
export function orangeMoneySettings(env: Record<string, string | undefined> = process.env) {
  return {
    apiBase: (env.ORANGE_MONEY_API ?? "https://api.orange.com").replace(/\/$/, ""),
    country: env.ORANGE_MONEY_COUNTRY ?? "dev",
    currency: env.ORANGE_MONEY_CURRENCY ?? "OUV",
    platform:
      env.ORANGE_MONEY_CLIENT_ID && env.ORANGE_MONEY_CLIENT_SECRET && env.ORANGE_MONEY_MERCHANT_KEY
        ? { clientId: env.ORANGE_MONEY_CLIENT_ID, clientSecret: env.ORANGE_MONEY_CLIENT_SECRET, merchantKey: env.ORANGE_MONEY_MERCHANT_KEY }
        : null,
  };
}

/** Parses the credentials a shop saved (stored as JSON in Vault). */
export function parseCredentials(raw: string | null): OrangeMoneyCredentials | null {
  if (!raw) return null;
  try {
    const j = JSON.parse(raw) as Record<string, unknown>;
    const s = (k: string) => (typeof j[k] === "string" && (j[k] as string).trim() ? (j[k] as string).trim() : null);
    const clientId = s("client_id"), clientSecret = s("client_secret"), merchantKey = s("merchant_key");
    return clientId && clientSecret && merchantKey ? { clientId, clientSecret, merchantKey } : null;
  } catch {
    return null;
  }
}

/** Amounts go to Orange in Pula, not thebe. */
export const toOrangeAmount = (thebe: number) => Math.round(thebe) / 100;

const tokens = new Map<string, { token: string; expires: number }>();

async function accessToken(cfg: OrangeMoneyConfig, fetchImpl: FetchLike): Promise<string> {
  const hit = tokens.get(cfg.clientId);
  if (hit && hit.expires > Date.now()) return hit.token;
  const res = await fetchImpl(`${cfg.apiBase}/oauth/v3/token`, {
    method: "POST",
    headers: {
      Authorization: `Basic ${Buffer.from(`${cfg.clientId}:${cfg.clientSecret}`).toString("base64")}`,
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "application/json",
    },
    body: "grant_type=client_credentials",
  });
  const j = (await res.json().catch(() => ({}))) as { access_token?: string; expires_in?: number; error_description?: string };
  if (!res.ok || !j.access_token) throw new Error(`Orange Money sign-in failed (${res.status}${j.error_description ? `: ${j.error_description}` : ""}). Check the client ID and secret.`);
  tokens.set(cfg.clientId, { token: j.access_token, expires: Date.now() + Math.max(60, (j.expires_in ?? 3600) - 60) * 1000 });
  return j.access_token;
}

export function clearOrangeTokenCache() {
  tokens.clear();
}

async function call(cfg: OrangeMoneyConfig, fetchImpl: FetchLike, path: string, body: Record<string, unknown>) {
  const token = await accessToken(cfg, fetchImpl);
  const res = await fetchImpl(`${cfg.apiBase}/orange-money-webpay/${cfg.country}/v1/${path}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify(body),
  });
  const j = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { res, j };
}

export async function createWebPayment(
  cfg: OrangeMoneyConfig,
  p: { orderId: string; amount: number; returnUrl: string; cancelUrl: string; notifUrl: string; reference: string },
  fetchImpl: FetchLike = fetch as unknown as FetchLike,
): Promise<{ paymentUrl: string; payToken: string; notifToken: string }> {
  const { res, j } = await call(cfg, fetchImpl, "webpayment", {
    merchant_key: cfg.merchantKey,
    currency: cfg.currency,
    order_id: p.orderId,
    amount: toOrangeAmount(p.amount),
    return_url: p.returnUrl,
    cancel_url: p.cancelUrl,
    notif_url: p.notifUrl,
    lang: "en",
    reference: p.reference.slice(0, 30),
  });
  const paymentUrl = typeof j.payment_url === "string" ? j.payment_url : null;
  const payToken = typeof j.pay_token === "string" ? j.pay_token : null;
  const notifToken = typeof j.notif_token === "string" ? j.notif_token : null;
  if (!res.ok || !paymentUrl || !payToken || !notifToken) {
    throw new Error(`Orange Money didn't start the payment (${res.status}${typeof j.message === "string" ? `: ${j.message}` : ""}).`);
  }
  return { paymentUrl, payToken, notifToken };
}

export async function transactionStatus(
  cfg: OrangeMoneyConfig,
  p: { orderId: string; amount: number; payToken: string },
  fetchImpl: FetchLike = fetch as unknown as FetchLike,
): Promise<{ status: OrangeStatus | "UNKNOWN"; txnid: string | null }> {
  const { res, j } = await call(cfg, fetchImpl, "transactionstatus", { order_id: p.orderId, amount: toOrangeAmount(p.amount), pay_token: p.payToken });
  if (!res.ok) return { status: "UNKNOWN", txnid: null };
  const status = String(j.status ?? "").toUpperCase();
  return {
    status: (["SUCCESS", "INITIATED", "PENDING", "EXPIRED", "FAILED"].includes(status) ? status : "UNKNOWN") as OrangeStatus | "UNKNOWN",
    txnid: typeof j.txnid === "string" ? j.txnid : null,
  };
}

/** Orange's notification body: only the notif_token (which we match) and an optional status/txnid are used. */
export function parseNotification(body: unknown): { notifToken: string; status: string; txnid: string | null } | null {
  if (!body || typeof body !== "object") return null;
  const b = body as Record<string, unknown>;
  const notifToken = typeof b.notif_token === "string" ? b.notif_token : null;
  if (!notifToken) return null;
  return { notifToken, status: String(b.status ?? "").toUpperCase(), txnid: typeof b.txnid === "string" ? b.txnid : null };
}
