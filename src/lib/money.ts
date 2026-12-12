/**
 * Money is stored as integers in the currency's smallest unit (thebe, cents, ngwee…) everywhere:
 * 1 Pula = 100 thebe. These helpers are the only place that converts to and from display text, and
 * they always need the business's currency (src/lib/countries.ts).
 */
import { COUNTRIES, type Currency } from "./countries";

const formatter = new Intl.NumberFormat("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** Morekisi's own prices (plans and billing) are in Pula. */
export const BWP = COUNTRIES.BW.currency;

/** 250000 → "P2,500.00" / "N$2,500.00" / "KSh 2,500.00"; -10000 → "-P100.00". */
export function formatMoney(minor: number | bigint, currency: Currency): string {
  const n = Number(minor);
  const sign = n < 0 ? "-" : "";
  const gap = currency.symbol.length > 1 && /[a-z]$/i.test(currency.symbol) ? " " : "";
  return `${sign}${currency.symbol}${gap}${formatter.format(Math.abs(n) / 100)}`;
}

/** Morekisi's own prices: plans, billing and the admin pages. */
export const formatBwp = (thebe: number | bigint) => formatMoney(thebe, BWP);

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Parses what people type: "P2,500", "2500.50", "N$ 95", "KSh 1 200", "1.2k", "500 rand".
 * Returns the amount in the smallest unit, or null if the text isn't an amount.
 */
/** The currency's symbols and names as a regex alternation, longest first ("pula|bwp|p"). */
export function currencyWords(currency: Currency): string {
  return [...currency.aliases].sort((a, b) => b.length - a.length).map(escape).join("|");
}

export function parseMoney(text: string, currency: Currency): number | null {
  const words = currencyWords(currency);
  const cleaned = text
    .trim()
    .toLowerCase()
    .replace(new RegExp(`^(${words})\\s*`), "")
    // a trailing "k" is "thousand" ("1.5k"), even where K is the currency symbol (Zambian kwacha)
    .replace(new RegExp(`\\s*(${words.split("|").filter((w) => w !== "k").join("|") || "(?!)"})$`), "")
    .replace(/[\s,]/g, "");
  const match = /^(\d+(?:\.\d{1,2})?)(k)?$/.exec(cleaned);
  if (!match) return null;
  const value = Number(match[1]) * (match[2] ? 1000 : 1);
  return Math.round(value * 100);
}
