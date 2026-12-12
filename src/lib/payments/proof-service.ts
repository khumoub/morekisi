import "server-only";
import { adminClient } from "@/lib/db/server";
import { supabaseRepo } from "@/lib/db/supabase-repo";
import { businessContacts } from "@/lib/whatsapp/business-messenger";
import { simulatorEnabled } from "@/lib/simulator";
import { proofDecisionMessage } from "./proof-messages";
import { currencyOf } from "@/lib/countries";

/** Tells the customer a person confirmed (or couldn't find) their payment. False when not sent. */
export async function notifyProofCustomer(businessId: string, proofId: string, now = new Date()): Promise<boolean> {
  const db = adminClient();
  const repo = supabaseRepo(db);
  const p = await repo.paymentProofById(businessId, proofId);
  if (!p?.customerWaId) return false;
  const [{ data: biz }, { data: convo }] = await Promise.all([
    db.from("businesses").select("name, country").eq("id", businessId).single(),
    db.from("conversations").select("last_inbound_at").eq("business_id", businessId).eq("wa_id", p.customerWaId).maybeSingle(),
  ]);
  const msg = proofDecisionMessage(p, biz?.name ?? "", (convo?.last_inbound_at as string | null) ?? null, now, simulatorEnabled(), currencyOf(biz?.country));
  if (!msg) return false;
  return (await businessContacts(businessId)).sendTo(p.customerWaId, msg);
}
