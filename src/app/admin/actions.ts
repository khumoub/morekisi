"use server";
import { redirect } from "next/navigation";
import { requirePlatformAdmin } from "@/lib/auth/admin";
import { adminClient } from "@/lib/db/server";
import { parseMoney, BWP } from "@/lib/money";

const str = (f: FormData, k: string) => String(f.get(k) ?? "").trim();
const back = (id: string, msg: string) => redirect(`/admin/${encodeURIComponent(id)}?done=${encodeURIComponent(msg)}`);

async function run(form: FormData, call: (id: string, by: string) => PromiseLike<{ error: { message: string } | null }>, ok: string) {
  const admin = await requirePlatformAdmin();
  const id = str(form, "business_id");
  const { error } = await call(id, admin.label);
  back(id, error ? `⚠️ ${error.message}` : ok);
}

export async function adminSetPlan(form: FormData) {
  await run(form, (id, by) => adminClient().rpc("set_plan", { p_business: id, p_plan: str(form, "plan"), p_by: by }), "Plan changed.");
}

export async function adminRecordPayment(form: FormData) {
  const amount = parseMoney(str(form, "amount"), BWP);
  const months = Number(str(form, "months"));
  await run(
    form,
    (id, by) =>
      amount && amount > 0
        ? adminClient().rpc("record_subscription_payment", { p_business: id, p_amount: amount, p_months: months, p_reference: str(form, "reference"), p_by: by })
        : Promise.resolve({ error: { message: "Enter the amount received." } }),
    "Payment recorded; the shop is active.",
  );
}

export async function adminExtendTrial(form: FormData) {
  await run(form, (id, by) => adminClient().rpc("extend_trial", { p_business: id, p_days: Number(str(form, "days")), p_by: by }), "Trial extended.");
}

export async function adminSetStatus(form: FormData) {
  const action = str(form, "action");
  await run(
    form,
    (id, by) => adminClient().rpc("set_business_status", { p_business: id, p_action: action, p_reason: str(form, "reason") || null, p_by: by }),
    action === "reactivate" ? "Shop reactivated." : action === "suspend" ? "Shop suspended." : "Subscription cancelled.",
  );
}

export async function adminSetPricing(form: FormData) {
  await requirePlatformAdmin();
  const num = (k: string, max: number) => {
    const n = Number(str(form, k));
    return Number.isFinite(n) && n >= 0 && n <= max ? n : null;
  };
  const fields = {
    market: str(form, "market").slice(0, 60) || "Rest of Africa",
    marketing_usd: num("marketing_usd", 1),
    utility_usd: num("utility_usd", 1),
    authentication_usd: num("authentication_usd", 1),
    free_service: num("free_service", 1_000_000),
    usd_to_bwp: num("usd_to_bwp", 1000),
  };
  if (Object.values(fields).some((v) => v === null) || !Number.isInteger(fields.free_service)) {
    redirect(`/admin?done=${encodeURIComponent("⚠️ Prices must be numbers (USD per message, e.g. 0.0259).")}`);
  }
  const { error } = await adminClient()
    .from("meta_pricing")
    .update({ ...fields, updated_at: new Date().toISOString() })
    .eq("id", 1);
  redirect(`/admin?done=${encodeURIComponent(error ? `⚠️ ${error.message}` : "Meta prices saved.")}`);
}
