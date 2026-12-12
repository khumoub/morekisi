import { createHash, randomBytes } from "node:crypto";

/** What an API key may do. Reading products includes stock levels. */
export const SCOPES = [
  { id: "products:read", label: "Read products, prices and stock" },
  { id: "products:write", label: "Add and change products and prices" },
  { id: "stock:write", label: "Set stock levels (stock counts)" },
  { id: "customers:read", label: "Read customers and what they owe" },
  { id: "customers:write", label: "Add and change customers" },
  { id: "sales:read", label: "Read sales and returns" },
  { id: "sales:write", label: "Record sales" },
  { id: "payments:read", label: "Read customer payments" },
  { id: "payments:write", label: "Record customer payments" },
  { id: "orders:read", label: "Read WhatsApp and shop orders" },
] as const;
export type Scope = (typeof SCOPES)[number]["id"];
export const isScope = (s: string): s is Scope => SCOPES.some((x) => x.id === s);

/** Requests per minute for one key. */
export const RATE_LIMIT = 120;

const KEY_START = "mk_live_";
const ALPHABET = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";

/** A new key: "mk_live_" and 40 random letters and digits (about 238 bits). */
export function generateApiKey(): string {
  const bytes = randomBytes(40);
  let out = "";
  // 256 is divisible by 62 only roughly; reject the top bytes so every character is equally likely
  for (let i = 0; out.length < 40; i++) {
    const b = i < bytes.length ? bytes[i] : randomBytes(1)[0];
    if (b < 248) out += ALPHABET[b % 62];
  }
  return KEY_START + out;
}

export const hashApiKey = (key: string) => createHash("sha256").update(key, "utf8").digest("hex");

/** Shown in lists so the owner can tell keys apart: "mk_live_Ab3d…". */
export const keyPrefix = (key: string) => key.slice(0, KEY_START.length + 4);

/** The key from an `Authorization: Bearer …` header, or null. */
export function bearerKey(header: string | null): string | null {
  const m = /^Bearer\s+(mk_live_[A-Za-z0-9]{40})\s*$/.exec(header ?? "");
  return m ? m[1] : null;
}
