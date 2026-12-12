/**
 * Proof of payment: turning what was read from a screenshot into something a person can confirm
 * with one tap. Works out what it pays for (an order, job, deposit, lay-bye or the account balance)
 * and lists anything suspicious. Pure, so it can be unit-tested.
 */
import { BWP, formatMoney } from "@/lib/money";
import type { Currency, MoneyMethod } from "@/lib/countries";
import type { ProofReading } from "@/lib/ai/payment-proof";
import { addDays } from "@/lib/bookings/slots";

export type ProofKind = "balance" | "order" | "layby" | "booking" | "job" | "contribution" | "group_loan";
export type ProofMethod = Exclude<MoneyMethod, "cash">;

export interface PaymentTarget {
  kind: ProofKind;
  targetId: string | null;
  label: string;
  due: number;
}

/** What the photo says, in Morekisi's terms (smallest currency unit, payment methods). */
export interface ProofFacts {
  amount: number | null;
  method: ProofMethod | null;
  reference: string | null;
  paidOn: string | null;
  paidTo: string | null;
  payer: string | null;
  successful: boolean | null;
  foreignCurrency: string | null;
}

/** Nothing read from the photo (no AI, or it failed). */
export const NO_FACTS: ProofFacts = { amount: null, method: null, reference: null, paidOn: null, paidTo: null, payer: null, successful: null, foreignCurrency: null };

const CHANNEL_METHOD: Record<string, ProofMethod | null> = {
  orange_money: "orange_money",
  myzaka: "myzaka",
  smega: "smega",
  mpesa: "mpesa",
  mtn_momo: "mtn_momo",
  airtel_money: "airtel_money",
  ecocash: "ecocash",
  ewallet: "ewallet",
  mobile_money: "mobile_money",
  bank_transfer: "eft",
  cash_deposit: "eft",
  card: "card",
  other: null,
};

const clean = (s: string | null, max: number) => {
  const t = s?.replace(/\s+/g, " ").trim();
  return t ? t.slice(0, max) : null;
};

/** What the photo says. Amounts in another currency than the shop's aren't used. */
export function proofFacts(r: ProofReading, cur: Currency = BWP): ProofFacts {
  const currency = r.currency?.trim() ?? null;
  const ours = new Set(cur.aliases.map((a) => a.replace(/[^a-z]/g, "")).filter(Boolean));
  const pula = !currency || ours.has(currency.toLowerCase().replace(/[^a-z]/g, ""));
  const amount = r.amount !== null && r.amount > 0 && r.amount < 10_000_000 && pula ? Math.round(r.amount * 100) : null;
  return {
    amount,
    method: r.channel ? CHANNEL_METHOD[r.channel] : null,
    reference: clean(r.reference, 80),
    paidOn: r.date && /^\d{4}-\d{2}-\d{2}$/.test(r.date) ? r.date : null,
    paidTo: clean(r.paid_to, 120),
    payer: clean(r.payer, 120),
    successful: r.successful,
    foreignCurrency: pula ? null : currency,
  };
}

const DOC = /\b(ORD|JC|BK|LB|LN)[-\s]?0*(\d{1,6})\b/i;

/** What the payment is most likely for, or null when a person has to choose. */
export function matchTarget(targets: PaymentTarget[], amount: number | null, text: string): PaymentTarget | null {
  // 1. The customer named it: "for ORD-12", "JC00003"
  const named = DOC.exec(text);
  if (named) {
    const no = `${named[1].toUpperCase()}-${named[2].padStart(5, "0")}`;
    const hit = targets.find((t) => t.label === no || t.label.startsWith(`${no} `));
    if (hit) return hit;
  }
  const things = targets.filter((t) => t.kind !== "balance");
  const balance = targets.find((t) => t.kind === "balance");
  // 2. The amount matches exactly one thing they owe
  if (amount !== null) {
    const exact = things.filter((t) => t.due === amount);
    if (exact.length === 1) return exact[0];
    if (exact.length === 0 && balance?.due === amount) return balance;
  }
  // 3. There's only one thing it could be
  if (things.length === 1 && !balance) return things[0];
  if (things.length === 0 && balance) return balance;
  return null;
}

const DAY_MS = 86_400_000;
const digits = (s: string) => s.replace(/\D/g, "");
const words = (s: string) => s.toLowerCase().match(/[a-z]{4,}/g) ?? [];
const IGNORED_WORDS = new Set(["orange", "money", "mascom", "myzaka", "smega", "bank", "account", "merchant", "payment", "transfer", "botswana", "limited", "trading", "enterprises", "pty"]);

/** Does "paid to" look like the business (its payment details or its name)? null when we can't tell. */
export function paidToShop(paidTo: string | null, paymentDetails: string | null, shopNames: string[]): boolean | null {
  if (!paidTo) return null;
  const known = [paymentDetails ?? "", ...shopNames].join(" ");
  const knownDigits = (paymentDetails ?? "").match(/\d[\d\s-]{5,}\d/g)?.map(digits) ?? [];
  const toDigits = paidTo.match(/\d[\d\s-]{2,}\d/g)?.map(digits) ?? []; // masked accounts show only the last digits
  // numbers: the last 6 digits match one of ours (screens often show 267 or mask the start)
  if (toDigits.some((d) => knownDigits.some((k) => k.slice(-6) === d.slice(-6) || (d.length >= 4 && k.endsWith(d))))) return true;
  const knownWords = new Set(words(known).filter((w) => !IGNORED_WORDS.has(w)));
  if (words(paidTo).some((w) => !IGNORED_WORDS.has(w) && knownWords.has(w))) return true;
  // only call it a mismatch when the business has said how it gets paid
  return paymentDetails?.trim() ? false : null;
}

export interface Earlier {
  createdAt: string;
  status: "pending" | "confirmed" | "rejected";
  customerName: string;
}

/** Everything a person should look at before confirming. */
export function proofWarnings(input: {
  facts: ProofFacts;
  target: PaymentTarget | null;
  today: string; // YYYY-MM-DD in the business's time zone
  paymentDetails: string | null;
  shopNames: string[];
  sameReference?: Earlier | null;
  samePhoto?: Earlier | null;
  currency?: Currency;
}): string[] {
  const { facts: f, target } = input;
  const cur = input.currency ?? BWP;
  const w: string[] = [];
  const when = (e: Earlier) => new Date(e.createdAt).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
  if (input.samePhoto) w.push(`The same picture was sent before (${when(input.samePhoto)}, ${input.samePhoto.customerName}, ${input.samePhoto.status}).`);
  if (input.sameReference) w.push(`Reference ${f.reference} was already sent on ${when(input.sameReference)} by ${input.sameReference.customerName} (${input.sameReference.status}).`);
  if (f.successful === false) w.push("The screenshot says the payment failed or is still pending.");
  if (f.foreignCurrency) w.push(`The amount is in ${f.foreignCurrency}, not ${cur.name}.`);
  else if (f.amount === null) w.push("The amount couldn't be read.");
  if (f.paidOn) {
    if (f.paidOn > input.today) w.push(`It's dated ${f.paidOn}, in the future.`);
    else if (f.paidOn < addDays(input.today, -3)) w.push(`It's dated ${f.paidOn}, ${Math.round((Date.parse(input.today) - Date.parse(f.paidOn)) / DAY_MS)} days ago.`);
  }
  if (paidToShop(f.paidTo, input.paymentDetails, input.shopNames) === false) w.push(`It was paid to “${f.paidTo}”, which isn't in your payment details.`);
  if (target && f.amount !== null && target.due !== f.amount) {
    w.push(f.amount < target.due ? `${formatMoney(f.amount, cur)} is less than the ${formatMoney(target.due, cur)} due on ${target.label}.` : `${formatMoney(f.amount, cur)} is more than the ${formatMoney(target.due, cur)} due on ${target.label}; the rest stays on the account.`);
  }
  return w;
}
