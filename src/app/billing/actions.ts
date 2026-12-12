"use server";
import { redirect } from "next/navigation";
import { hasRole, loadSession } from "@/lib/auth/session";
import { adminClient } from "@/lib/db/server";
import { parseMoney, BWP } from "@/lib/money";
import { orangeConfigFor, startOrangePayment } from "@/lib/payments/orange-money-service";

const back = (msg: string) => redirect(`/billing?done=${encodeURIComponent(msg)}`);
const str = (f: FormData, k: string) => String(f.get(k) ?? "").trim();

async function owner() {
  const session = await loadSession();
  if (!hasRole(session.current.role, "owner")) back("⚠️ Only the owner can change the plan.");
  return session.current;
}

export async function choosePlan(form: FormData): Promise<void> {
  const current = await owner();
  const plan = str(form, "plan");
  const { error } = await adminClient().rpc("set_plan", { p_business: current.businessId, p_plan: plan, p_by: `owner ${current.name}` });
  back(error ? `⚠️ ${error.message}` : "Plan changed. Pay below to start (or keep) your subscription.");
}

/** The owner says they've paid; a platform admin checks the money arrived and records the payment. */
export async function claimPayment(form: FormData): Promise<void> {
  const current = await owner();
  const amount = parseMoney(str(form, "amount"), BWP);
  const reference = str(form, "reference");
  if (!amount || amount <= 0) back("⚠️ Enter the amount you paid.");
  if (reference.length < 3) back("⚠️ Enter the payment reference so we can find your payment.");
  const { error } = await adminClient().from("billing_events").insert({
    business_id: current.businessId,
    kind: "payment_claimed",
    amount,
    detail: reference.slice(0, 200),
    by_label: `owner ${current.name}`,
  });
  back(error ? `⚠️ ${error.message}` : "Thanks! We'll confirm your payment shortly (usually the same working day).");
}

/** Pay the subscription now with Orange Money (Morekisi's merchant account). */
export async function payWithOrangeMoney(form: FormData): Promise<void> {
  const current = await owner();
  const months = Number(str(form, "months") || "1");
  if (![1, 3, 6, 12].includes(months)) back("⚠️ Choose 1, 3, 6 or 12 months.");
  const db = adminClient();
  const cfg = await orangeConfigFor(db, "platform");
  if (!cfg) back("⚠️ Orange Money payments aren't set up yet. Pay by the details below.");
  const { data: b } = await db.from("businesses").select("name, plan, plans(name, price_thebe)").eq("id", current.businessId).single();
  const plan = b?.plans as unknown as { name: string; price_thebe: number } | null;
  if (!b || !plan || b.plan === "trial" || Number(plan.price_thebe) <= 0) back("⚠️ Choose a paid plan first.");
  let url = "";
  try {
    ({ url } = await startOrangePayment(db, cfg!, {
      businessId: current.businessId,
      kind: "subscription",
      customerId: null,
      targetId: null,
      amount: Number(plan!.price_thebe) * months,
      months,
      description: `${plan!.name} plan, ${months} month${months === 1 ? "" : "s"}`,
      reference: "Morekisi",
    }));
  } catch (err) {
    console.error("subscription orange money", err);
    back("⚠️ Orange Money didn't respond. Try again in a minute, or pay by the details below.");
  }
  redirect(url);
}
