import "server-only";
import { currencyOf } from "@/lib/countries";
import { adminClient } from "@/lib/db/server";
import { JOB_SELECT, loadJobs, supabaseRepo } from "@/lib/db/supabase-repo";
import { businessContacts } from "@/lib/whatsapp/business-messenger";
import { simulatorEnabled } from "@/lib/simulator";
import { jobNotice, jobToPay, type JobNotice } from "./notify";

export type JobNotifyResult = "sent" | "no_whatsapp" | "outside_window" | "failed";

/** Tells the customer about their job (received, quote, ready, cancelled). */
export async function notifyJobCustomer(businessId: string, jobId: string, kind: JobNotice, now = new Date()): Promise<JobNotifyResult> {
  const db = adminClient();
  const [{ data: row }, { data: biz }] = await Promise.all([
    db.from("job_cards").select(JOB_SELECT).eq("business_id", businessId).eq("id", jobId).maybeSingle(),
    db.from("businesses").select("name, country").eq("id", businessId).single(),
  ]);
  if (!row || !biz) return "failed";
  const [j] = await loadJobs(db, [row as Record<string, unknown>]);
  if (!j.customerWaId) return "no_whatsapp";
  const { data: convo } = await db.from("conversations").select("last_inbound_at").eq("business_id", businessId).eq("wa_id", j.customerWaId).maybeSingle();

  const due = jobToPay(j);
  const payUrl =
    kind === "ready" && due > 0
      ? await supabaseRepo(db)
          .createPaymentLink({ businessId, customerId: j.customerId, kind: "job", targetId: j.id, amount: due, description: `Job ${j.jobNo}: ${j.item}` })
          .catch((err) => (console.error("job pay link", err), null))
      : null;
  const msg = jobNotice(kind, j, biz.name, (convo?.last_inbound_at as string | null) ?? null, now, {
    template: process.env.WHATSAPP_JOB_TEMPLATE,
    free: simulatorEnabled(),
    payUrl,
    currency: currencyOf(biz.country),
  });
  if (!msg) return "outside_window";
  const contacts = await businessContacts(businessId);
  return (await contacts.sendTo(j.customerWaId, msg)) ? "sent" : "failed";
}
