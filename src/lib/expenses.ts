/** Expense categories (must match the check constraint in 0015_expenses.sql). */
export const EXPENSE_CATEGORIES = [
  "rent",
  "salaries",
  "transport",
  "fuel",
  "utilities",
  "airtime",
  "repairs",
  "supplies",
  "bank_charges",
  "marketing",
  "other",
] as const;

export type ExpenseCategory = (typeof EXPENSE_CATEGORIES)[number];

export const CATEGORY_LABEL: Record<ExpenseCategory, string> = {
  rent: "Rent",
  salaries: "Salaries & wages",
  transport: "Transport",
  fuel: "Fuel",
  utilities: "Electricity & water",
  airtime: "Airtime & data",
  repairs: "Repairs & maintenance",
  supplies: "Shop supplies",
  bank_charges: "Bank charges",
  marketing: "Marketing",
  other: "Other",
};

const GUESSES: [RegExp, ExpenseCategory][] = [
  [/\b(diesel|petrol|fuel|engen|puma|shell|total energies)\b/, "fuel"],
  [/\b(rent|lease)\b/, "rent"],
  [/\b(salar(y|ies)|wages?|pay ?roll|casuals?|piece ?job)\b/, "salaries"],
  [/\b(electricity|power|bpc|water|wuc|prepaid)\b/, "utilities"],
  [/\b(airtime|data|internet|wifi|mascom|orange|btc|bundle)\b/, "airtime"],
  [/\b(taxi|combi|transport|bus|courier|delivery|truck hire|bakkie hire)\b/, "transport"],
  [/\b(repairs?|fix(ed|ing)?|service|maintenance|mechanic|tyres?)\b/, "repairs"],
  [/\b(bank|charges?|fees?)\b/, "bank_charges"],
  [/\b(advert(s|ising)?|marketing|flyers?|radio|posters?|facebook)\b/, "marketing"],
  [/\b(clean(ing)?|stationery|paper|pens?|plastic bags?|tea|sugar|supplies)\b/, "supplies"],
];

/** Best guess from a description ("diesel for the bakkie" → fuel). */
export function guessCategory(description: string): ExpenseCategory {
  const t = description.toLowerCase();
  for (const [re, category] of GUESSES) if (re.test(t)) return category;
  return "other";
}

export function isCategory(value: unknown): value is ExpenseCategory {
  return typeof value === "string" && (EXPENSE_CATEGORIES as readonly string[]).includes(value);
}

/**
 * Net profit = gross profit (sales excl. VAT − cost) − expenses. A VAT-registered shop claims
 * the VAT on its expenses back, so only the amount excl. VAT is a cost; otherwise all of it is.
 */
export function netProfit(grossProfit: number, expenses: { total: number; vat: number }, vatRegistered: boolean): number {
  return grossProfit - (vatRegistered ? expenses.total - expenses.vat : expenses.total);
}
