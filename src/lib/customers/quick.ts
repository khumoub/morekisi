import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { toE164, toWaId } from "@/lib/phone";
import { COUNTRIES, type Country } from "@/lib/countries";

/**
 * The customer a staff member typed in (name and/or phone) on a quick form like a walk-in booking
 * or a job card intake: found by phone, else by name when there's no phone, else created.
 */
export async function findOrCreateCustomer(
  db: SupabaseClient,
  businessId: string,
  rawName: string,
  rawPhone: string,
  country: Country = COUNTRIES.BW,
): Promise<{ id: string; phone: string | null } | { error: string }> {
  const name = rawName.trim().slice(0, 120);
  const phone = rawPhone.trim() ? toE164(rawPhone, country) : null;
  if (rawPhone.trim() && !phone) return { error: `"${rawPhone.trim()}" is not a phone number. Use e.g. ${country.examplePhone}.` };
  if (!name && !phone) return { error: "Enter the customer's name or phone number." };

  let found: { id: string } | null = null;
  if (phone) ({ data: found } = await db.from("customers").select("id").eq("business_id", businessId).eq("wa_id", toWaId(phone)).maybeSingle());
  if (!found && name && !phone) ({ data: found } = await db.from("customers").select("id").eq("business_id", businessId).ilike("name", name).limit(1).maybeSingle());
  if (found) return { id: found.id, phone };
  const { data, error } = await db
    .from("customers")
    .insert({ business_id: businessId, name: name || rawPhone.trim(), phone, wa_id: phone ? toWaId(phone) : null, source: "manual" })
    .select("id")
    .single();
  if (error) return { error: error.message };
  return { id: data.id, phone };
}
