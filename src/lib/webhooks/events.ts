import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";

/** Events a shop can subscribe to. The database records them (migration 0037). */
export const EVENTS = [
  { id: "sale.created", label: "A sale is made (counter, WhatsApp, orders, API…)" },
  { id: "sale.voided", label: "A sale is voided" },
  { id: "return.created", label: "A credit note is issued for a return" },
  { id: "payment.received", label: "A customer pays towards their account" },
  { id: "order.created", label: "A WhatsApp or online shop order comes in" },
  { id: "order.updated", label: "An order's status changes" },
  { id: "customer.created", label: "A customer is added" },
  { id: "customer.updated", label: "A customer's details change" },
  { id: "product.created", label: "A product is added" },
  { id: "product.updated", label: "A product's name, code or price changes" },
  { id: "stock.changed", label: "Stock of a product goes up or down" },
  { id: "stock.low", label: "A product reaches its reorder level" },
] as const;
export type EventType = (typeof EVENTS)[number]["id"];
export const isEventType = (s: string): s is EventType => EVENTS.some((e) => e.id === s);

export const newWebhookSecret = () => "whsec_" + randomBytes(24).toString("hex");

/**
 * The signature header: `t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<body>" with the secret>`.
 * Receivers recompute it and reject old timestamps (we suggest 5 minutes) to stop replays.
 */
export function signatureHeader(secret: string, body: string, unixSeconds: number): string {
  const mac = createHmac("sha256", secret).update(`${unixSeconds}.${body}`, "utf8").digest("hex");
  return `t=${unixSeconds},v1=${mac}`;
}

/** What a receiver does (also used by our tests and shown in the docs). */
export function verifySignature(secret: string, body: string, header: string, nowSeconds: number, toleranceSeconds = 300): boolean {
  const parts = Object.fromEntries(header.split(",").map((p) => p.split("=", 2) as [string, string]));
  const t = Number(parts.t);
  if (!Number.isInteger(t) || !parts.v1 || Math.abs(nowSeconds - t) > toleranceSeconds) return false;
  const expected = Buffer.from(signatureHeader(secret, body, t).split("v1=")[1], "hex");
  const given = Buffer.from(parts.v1, "hex");
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/** Addresses webhooks must never be sent to: this machine, private networks, cloud metadata. */
export function isPrivateAddress(ip: string): boolean {
  const v = isIP(ip);
  if (v === 4) {
    const [a, b] = ip.split(".").map(Number);
    return (
      a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 198 && (b === 18 || b === 19)) || a >= 224
    );
  }
  if (v === 6) {
    const x = ip.toLowerCase();
    if (x === "::" || x === "::1") return true;
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(x);
    if (mapped) return isPrivateAddress(mapped[1]);
    return /^(fc|fd|fe8|fe9|fea|feb|ff)/.test(x) || x.startsWith("64:ff9b:") || x.startsWith("2001:db8");
  }
  return true; // not an address at all
}

/** Problems with a webhook address typed by an owner, or null. Private addresses can be allowed for local testing. */
export function webhookUrlProblem(raw: string, allowPrivate = false): string | null {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return "Enter the full address, starting with https://";
  }
  if (raw.length > 500) return "That address is too long.";
  if (u.username || u.password) return "Don't put a username or password in the address.";
  if (allowPrivate) return u.protocol === "https:" || u.protocol === "http:" ? null : "The address must start with https://";
  if (u.protocol !== "https:") return "The address must start with https:// so events are encrypted on the way.";
  const host = u.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) return "That address is not on the internet.";
  if (isIP(host) && isPrivateAddress(host)) return "That address is not on the internet.";
  return null;
}
