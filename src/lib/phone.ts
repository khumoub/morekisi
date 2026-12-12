/**
 * WhatsApp identifies people by "wa_id": digits only, with the country code (e.g. "26771234567").
 * We store staff phones as E.164 ("+26771234567").
 */
import { COUNTRIES, type Country } from "./countries";

/**
 * Normalises user-typed or WhatsApp numbers to E.164. Local numbers get the business's country code:
 * "71 234 567" in Botswana, "082 123 4567" or "82 123 4567" in South Africa.
 */
export function toE164(input: string, c: Country = COUNTRIES.BW): string | null {
  let digits = input.replace(/[^\d+]/g, "");
  if (digits.startsWith("+")) digits = digits.slice(1);
  else if (digits.startsWith("00")) digits = digits.slice(2);
  else if (c.trunkZero && digits.startsWith("0") && digits.length === c.nationalDigits + 1) digits = c.dialCode + digits.slice(1);
  else if (digits.length === c.nationalDigits && !(c.trunkZero && digits.startsWith("0"))) digits = c.dialCode + digits;
  if (!/^\d{8,15}$/.test(digits)) return null;
  return `+${digits}`;
}

/** "+26771234567" → "26771234567" */
export function toWaId(e164: string): string {
  return e164.replace(/^\+/, "");
}
