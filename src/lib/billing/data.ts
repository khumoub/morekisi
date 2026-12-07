import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { planFromRow, type Plan } from "./access";
import { usageMonth } from "./usage";

export async function getPlans(db: SupabaseClient): Promise<Plan[]> {
  const { data, error } = await db.from("plans").select("*").order("sort");
  if (error) throw new Error(error.message);
  return (data ?? []).map(planFromRow);
}

export interface Usage {
  staff: number;
  branches: number;
  products: number;
  messagesIn: number;
  messagesOut: number;
  aiCalls: number;
}

/** What a shop uses now (people, branches, products) and this month (messages, AI). Service-role client. */
export async function getUsage(db: SupabaseClient, businessId: string): Promise<Usage> {
  const [{ data: counts, error }, { data: month }] = await Promise.all([
    db.rpc("plan_usage", { p_business: businessId }).single<{ staff: number; branches: number; products: number }>(),
    db.from("usage_monthly").select("messages_in, messages_out, ai_calls").eq("business_id", businessId).eq("month", usageMonth()).maybeSingle(),
  ]);
  if (error) throw new Error(error.message);
  return {
    staff: counts?.staff ?? 0,
    branches: counts?.branches ?? 0,
    products: counts?.products ?? 0,
    messagesIn: month?.messages_in ?? 0,
    messagesOut: month?.messages_out ?? 0,
    aiCalls: month?.ai_calls ?? 0,
  };
}

/** How customers pay the Morekisi subscription (bank / Orange Money details), from MOREKISI_BILLING_DETAILS. */
export const billingDetails = () =>
  process.env.MOREKISI_BILLING_DETAILS?.replace(/\\n/g, "\n") ||
  "Payment details haven't been set up yet. Contact Morekisi support to pay.";
