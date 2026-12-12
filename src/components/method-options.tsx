import { methodName, moneyMethods, type Country } from "@/lib/countries";

/**
 * The <option>s of a "how was it paid" select for a business's country: cash, its mobile money,
 * card, EFT, and optionally credit (on account).
 */
export function MethodOptions({ country, credit = false, prefix = "" }: { country: Country; credit?: boolean; prefix?: string }) {
  return (
    <>
      {moneyMethods(country).map((m) => (
        <option key={m} value={m}>
          {prefix}
          {prefix ? methodName(m, country).replace(/^[A-Z](?=[a-z])/, (c) => c.toLowerCase()) : methodName(m, country)}
        </option>
      ))}
      {credit && <option value="credit">On account (credit)</option>}
    </>
  );
}
