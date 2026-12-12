/**
 * Country packs: everything that differs between the countries Morekisi works in: the currency,
 * phone numbers, time zone, VAT and the ways customers pay (mobile money).
 *
 * VAT rates are the standard rates at the time of writing and are only the default for a new
 * business: owners can change their rate in Settings when the law changes.
 * Pure and shared by the server, the dashboard and the WhatsApp bot.
 */

export type CountryCode = "BW" | "NA" | "ZA" | "ZM" | "ZW" | "LS" | "SZ" | "KE" | "MW";
export type CurrencyCode = "BWP" | "NAD" | "ZAR" | "ZMW" | "USD" | "LSL" | "SZL" | "KES" | "MWK";

/** Payment methods stored on sales and payments (the database enum, minus credit/layby/loyalty). */
export type MoneyMethod =
  | "cash"
  | "card"
  | "eft"
  | "orange_money"
  | "myzaka"
  | "smega"
  | "mpesa"
  | "mtn_momo"
  | "airtel_money"
  | "ecocash"
  | "ewallet"
  | "mobile_money";

export interface Currency {
  code: CurrencyCode;
  /** Shown before amounts: "P", "N$", "KSh". */
  symbol: string;
  /** What people call it, for AI prompts and messages: "Pula". */
  name: string;
  /** Words and symbols people type around amounts, lower case: "p", "pula", "bwp". */
  aliases: string[];
}

export interface Country {
  code: CountryCode;
  name: string;
  currency: Currency;
  /** International dialling code without "+". */
  dialCode: string;
  /** Digits in a phone number after the dialling code. */
  nationalDigits: number;
  /** Local numbers are written with a leading 0 (e.g. 082 123 4567). */
  trunkZero: boolean;
  /** An example local mobile number, for placeholders. */
  examplePhone: string;
  timezone: string;
  /** How messages to customers start: "Dumela", "Hello". */
  greeting: string;
  vatBp: number;
  /** The tax authority, for labels such as "VAT number (BURS)". */
  taxAuthority: string;
  /** Mobile money and other non-cash ways customers pay, most common first (cash, card and EFT always come too). */
  mobileMoney: MoneyMethod[];
  /** Local labels where a method has a local name. */
  methodNames?: Partial<Record<MoneyMethod, string>>;
}

const cur = (code: CurrencyCode, symbol: string, name: string, aliases: string[]): Currency => ({ code, symbol, name, aliases: [...new Set([symbol.toLowerCase(), code.toLowerCase(), ...aliases])] });

export const COUNTRIES: Record<CountryCode, Country> = {
  BW: {
    code: "BW",
    name: "Botswana",
    currency: cur("BWP", "P", "Pula", ["pula"]),
    dialCode: "267",
    nationalDigits: 8,
    trunkZero: false,
    examplePhone: "71 234 567",
    timezone: "Africa/Gaborone",
    greeting: "Dumela",
    vatBp: 1400,
    taxAuthority: "BURS",
    mobileMoney: ["orange_money", "myzaka", "smega"],
  },
  NA: {
    code: "NA",
    name: "Namibia",
    currency: cur("NAD", "N$", "Namibian dollar", ["nad", "n$", "dollar", "dollars"]),
    dialCode: "264",
    nationalDigits: 9,
    trunkZero: true,
    examplePhone: "081 234 5678",
    timezone: "Africa/Windhoek",
    greeting: "Hello",
    vatBp: 1500,
    taxAuthority: "NamRA",
    mobileMoney: ["ewallet", "mobile_money"],
    methodNames: { ewallet: "eWallet / EasyWallet", mobile_money: "MTC Maris" },
  },
  ZA: {
    code: "ZA",
    name: "South Africa",
    currency: cur("ZAR", "R", "Rand", ["rand", "zar"]),
    dialCode: "27",
    nationalDigits: 9,
    trunkZero: true,
    examplePhone: "082 123 4567",
    timezone: "Africa/Johannesburg",
    greeting: "Hello",
    vatBp: 1500,
    taxAuthority: "SARS",
    mobileMoney: ["ewallet", "mobile_money"],
    methodNames: { ewallet: "eWallet / cash send", mobile_money: "SnapScan / Zapper" },
  },
  ZM: {
    code: "ZM",
    name: "Zambia",
    currency: cur("ZMW", "K", "Kwacha", ["kwacha", "zmw"]),
    dialCode: "260",
    nationalDigits: 9,
    trunkZero: true,
    examplePhone: "097 123 4567",
    timezone: "Africa/Lusaka",
    greeting: "Hello",
    vatBp: 1600,
    taxAuthority: "ZRA",
    mobileMoney: ["mtn_momo", "airtel_money", "mobile_money"],
    methodNames: { mobile_money: "Zamtel Kwacha" },
  },
  ZW: {
    code: "ZW",
    name: "Zimbabwe",
    currency: cur("USD", "US$", "US dollar", ["usd", "us$", "$", "dollar", "dollars"]),
    dialCode: "263",
    nationalDigits: 9,
    trunkZero: true,
    examplePhone: "077 123 4567",
    timezone: "Africa/Harare",
    greeting: "Hello",
    vatBp: 1550,
    taxAuthority: "ZIMRA",
    mobileMoney: ["ecocash", "mobile_money"],
    methodNames: { mobile_money: "OneMoney" },
  },
  LS: {
    code: "LS",
    name: "Lesotho",
    currency: cur("LSL", "M", "Loti", ["maloti", "loti", "lsl"]),
    dialCode: "266",
    nationalDigits: 8,
    trunkZero: false,
    examplePhone: "5812 3456",
    timezone: "Africa/Maseru",
    greeting: "Lumela",
    vatBp: 1500,
    taxAuthority: "RSL",
    mobileMoney: ["mpesa", "ecocash"],
  },
  SZ: {
    code: "SZ",
    name: "Eswatini",
    currency: cur("SZL", "E", "Lilangeni", ["emalangeni", "lilangeni", "szl"]),
    dialCode: "268",
    nationalDigits: 8,
    trunkZero: false,
    examplePhone: "7612 3456",
    timezone: "Africa/Mbabane",
    greeting: "Sawubona",
    vatBp: 1500,
    taxAuthority: "ERS",
    mobileMoney: ["mtn_momo", "mobile_money"],
  },
  KE: {
    code: "KE",
    name: "Kenya",
    currency: cur("KES", "KSh", "Kenyan shilling", ["ksh", "kes", "shillings", "bob", "sh"]),
    dialCode: "254",
    nationalDigits: 9,
    trunkZero: true,
    examplePhone: "0712 345 678",
    timezone: "Africa/Nairobi",
    greeting: "Habari",
    vatBp: 1600,
    taxAuthority: "KRA",
    mobileMoney: ["mpesa", "airtel_money"],
  },
  MW: {
    code: "MW",
    name: "Malawi",
    currency: cur("MWK", "MK", "Kwacha", ["mk", "mwk", "kwacha"]),
    dialCode: "265",
    nationalDigits: 9,
    trunkZero: true,
    examplePhone: "099 123 4567",
    timezone: "Africa/Blantyre",
    greeting: "Hello",
    vatBp: 1750,
    taxAuthority: "MRA",
    mobileMoney: ["airtel_money", "mobile_money"],
    methodNames: { mobile_money: "TNM Mpamba" },
  },
};

export const COUNTRY_CODES = Object.keys(COUNTRIES) as CountryCode[];
export const DEFAULT_COUNTRY: CountryCode = "BW";

export function country(code: string | null | undefined): Country {
  return COUNTRIES[(code ?? DEFAULT_COUNTRY) as CountryCode] ?? COUNTRIES[DEFAULT_COUNTRY];
}

export const currencyOf = (code: string | null | undefined): Currency => country(code).currency;

/** A currency by its ISO code ("NAD"); Pula when unknown. */
export const currencyByCode = (code: string | null | undefined): Currency =>
  Object.values(COUNTRIES).find((c) => c.currency.code === code)?.currency ?? COUNTRIES[DEFAULT_COUNTRY].currency;

const BASE_LABEL: Record<MoneyMethod, string> = {
  cash: "Cash",
  card: "Card",
  eft: "Bank transfer (EFT)",
  orange_money: "Orange Money",
  myzaka: "MyZaka",
  smega: "Smega",
  mpesa: "M-Pesa",
  mtn_momo: "MTN MoMo",
  airtel_money: "Airtel Money",
  ecocash: "EcoCash",
  ewallet: "eWallet",
  mobile_money: "Other mobile money",
};

/** Ways a sale is settled that aren't money changing hands. */
const OTHER_LABEL: Record<string, string> = { credit: "Credit (on account)", layby: "Lay-bye", loyalty: "Loyalty points" };

/** "M-Pesa", or the local name ("TNM Mpamba"). */
export function methodName(method: string, c?: Country): string {
  return c?.methodNames?.[method as MoneyMethod] ?? BASE_LABEL[method as MoneyMethod] ?? OTHER_LABEL[method] ?? method;
}

export const MOBILE_MONEY: readonly MoneyMethod[] = ["orange_money", "myzaka", "smega", "mpesa", "mtn_momo", "airtel_money", "ecocash", "ewallet", "mobile_money"];

/** The ways a customer can pay in this country, in the order to show them: cash, local mobile money, card, bank transfer. */
export function moneyMethods(c: Country): MoneyMethod[] {
  return ["cash", ...c.mobileMoney, "card", "eft"];
}

/** Words people type for each way of paying (regex sources, lower case). */
export const METHOD_WORDS: [string, MoneyMethod][] = [
  ["cash", "cash"],
  ["card|swipe", "card"],
  ["eft|transfer|bank", "eft"],
  ["orange money|orange|om", "orange_money"],
  ["myzaka|my zaka|mascom", "myzaka"],
  ["smega|btc", "smega"],
  ["m-?pesa", "mpesa"],
  ["mtn momo|momo|mtn", "mtn_momo"],
  ["airtel money|airtel", "airtel_money"],
  ["ecocash|eco cash", "ecocash"],
  ["e-?wallet|easy ?wallet|blue ?wallet", "ewallet"],
  ["mobile money|mpamba|maris|zamtel|one ?money|snapscan|zapper", "mobile_money"],
];

/** All the method words as one alternation, longest first, for use inside a regex group. */
export const METHOD_PATTERN = METHOD_WORDS.flatMap(([w]) => w.split("|"))
  .sort((a, b) => b.length - a.length)
  .join("|");

/** "paid by m-pesa" → "mpesa"; the first method word in the text, or null. */
export function methodFromText(text: string): MoneyMethod | null {
  const t = text.toLowerCase();
  let best: { at: number; method: MoneyMethod } | null = null;
  for (const [words, method] of METHOD_WORDS) {
    const m = new RegExp(`\\b(?:${words})\\b`).exec(t);
    if (m && (!best || m.index < best.at)) best = { at: m.index, method };
  }
  return best?.method ?? null;
}

/** Currency symbols typed before an amount ("P", "N$", "KSh", "US$", "R"), as a regex group. */
export const AMOUNT_PREFIX = "(?:[a-z]{1,3}\\$?|\\$)";
/** Currency names typed after an amount. */
export const AMOUNT_SUFFIX = "(?:pula|rand|kwacha|shillings?|bob|dollars?|maloti|loti|emalangeni|lilangeni)";

/** The country's mobile money names, most common first: ["Orange Money", "MyZaka", "Smega"]. */
export function walletNames(c: Country): string[] {
  return c.mobileMoney.map((m) => methodName(m, c));
}

/** "Orange Money, MyZaka or Smega". */
export function walletList(c: Country, joiner = "or"): string {
  const n = walletNames(c);
  return n.length > 1 ? `${n.slice(0, -1).join(", ")} ${joiner} ${n[n.length - 1]}` : (n[0] ?? "mobile money");
}

/** Every way of paying with money, in any country (what the database accepts). */
export const ALL_MONEY_METHODS: readonly MoneyMethod[] = ["cash", "card", "eft", ...MOBILE_MONEY];
/** The same plus credit (on account), for sales, orders, jobs and bookings. */
export const ALL_SALE_METHODS: readonly (MoneyMethod | "credit")[] = [...ALL_MONEY_METHODS, "credit"];

/** The country a phone number is from (by its dialling code), or null. "+26771234567" → Botswana. */
export function countryOfPhone(phone: string | null | undefined): Country | null {
  const digits = (phone ?? "").replace(/\D/g, "");
  return Object.values(COUNTRIES).find((c) => digits.startsWith(c.dialCode) && digits.length === c.dialCode.length + c.nationalDigits) ?? null;
}
