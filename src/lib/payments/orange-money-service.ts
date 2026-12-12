/**
 * Orange Money with the database: starting a payment (shop link or Morekisi subscription) and
 * confirming it. The Supabase client and fetch are passed in so this runs in routes, the engine
 * and tests alike.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  createWebPayment,
  orangeMoneySettings,
  parseCredentials,
  transactionStatus,
  type FetchLike,
  type OrangeMoneyConfig,
} from "./orange-money";

const appUrl = () => (process.env.APP_URL ?? "http://localhost:3000").replace(/\/$/, "");
const realFetch = (() => fetch) as unknown as () => FetchLike;

/** The shop's own Orange Money account, or Morekisi's (for subscriptions). Null when not set up. */
export async function orangeConfigFor(db: SupabaseClient, who: { businessId: string } | "platform"): Promise<OrangeMoneyConfig | null> {
  const s = orangeMoneySettings();
  const base = { apiBase: s.apiBase, country: s.country, currency: s.currency };
  if (who === "platform") return s.platform ? { ...base, ...s.platform } : null;
  const { data, error } = await db.rpc("payment_account_secret", { p_business: who.businessId, p_provider: "orange_money" });
  if (error) throw new Error(`payment_account_secret: ${error.message}`);
  const creds = parseCredentials((data as string | null) ?? null);
  return creds ? { ...base, ...creds } : null;
}

export interface StartPayment {
  businessId: string;
  kind: "balance" | "order" | "layby" | "subscription" | "booking" | "job" | "contribution" | "group_loan";
  customerId: string | null;
  targetId: string | null;
  amount: number; // thebe
  description: string;
  months?: number;
  reference: string; // shown on the customer's Orange Money statement (shop name)
}

export async function startOrangePayment(
  db: SupabaseClient,
  cfg: OrangeMoneyConfig,
  p: StartPayment,
  fetchImpl: FetchLike = realFetch(),
): Promise<{ ref: string; url: string }> {
  const ref = `${p.kind === "subscription" ? "SUB" : "PAY"}-${crypto.randomUUID().replace(/-/g, "").slice(0, 10).toUpperCase()}`;
  const started = await createWebPayment(
    cfg,
    {
      orderId: ref,
      amount: p.amount,
      returnUrl: `${appUrl()}/pay/${ref}`,
      cancelUrl: `${appUrl()}/pay/${ref}?cancelled=1`,
      notifUrl: `${appUrl()}/api/payments/webhook/orange_money`,
      reference: p.reference,
    },
    fetchImpl,
  );
  const { error } = await db.from("payment_requests").insert({
    business_id: p.businessId,
    ref,
    kind: p.kind,
    target_id: p.targetId,
    customer_id: p.customerId,
    amount: p.amount,
    description: p.description,
    months: p.months ?? null,
    provider: "orange_money",
    url: started.paymentUrl,
    pay_token: started.payToken,
    notif_token: started.notifToken,
  });
  if (error) throw new Error(`payment request: ${error.message}`);
  return { ref, url: started.paymentUrl };
}

export type ConfirmResult =
  | { state: "paid"; ref: string; txnid: string | null; already: boolean }
  | { state: "pending" | "failed" | "unknown"; ref: string | null };

/**
 * Asks Orange whether a payment went through. `where` is the notif_token from a notification (which
 * proves it's about a payment we started) or our own reference (return page, retries).
 */
export async function confirmOrangePayment(
  db: SupabaseClient,
  where: { notifToken: string } | { ref: string },
  fetchImpl: FetchLike = realFetch(),
): Promise<ConfirmResult> {
  let q = db.from("payment_requests").select("ref, business_id, kind, amount, status, pay_token, provider").eq("provider", "orange_money");
  q = "notifToken" in where ? q.eq("notif_token", where.notifToken) : q.eq("ref", where.ref);
  const { data: r } = await q.maybeSingle();
  if (!r) return { state: "unknown", ref: null };
  if (r.status === "paid") return { state: "paid", ref: r.ref, txnid: null, already: true };
  if (r.status === "cancelled") return { state: "failed", ref: r.ref };
  const cfg = await orangeConfigFor(db, r.kind === "subscription" ? "platform" : { businessId: r.business_id });
  if (!cfg || !r.pay_token) return { state: "unknown", ref: r.ref };
  const s = await transactionStatus(cfg, { orderId: r.ref, amount: Number(r.amount), payToken: r.pay_token }, fetchImpl);
  if (s.status === "SUCCESS") return { state: "paid", ref: r.ref, txnid: s.txnid, already: false };
  if (s.status === "FAILED" || s.status === "EXPIRED") {
    await db.from("payment_requests").update({ status: "cancelled" }).eq("ref", r.ref).eq("status", "pending");
    return { state: "failed", ref: r.ref };
  }
  return { state: s.status === "UNKNOWN" ? "unknown" : "pending", ref: r.ref };
}
