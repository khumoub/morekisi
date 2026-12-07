"use server";
import { redirect } from "next/navigation";
import { hasRole, loadSession } from "@/lib/auth/session";
import { adminClient } from "@/lib/db/server";
import { parsePula } from "@/lib/money";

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
  const amount = parsePula(str(form, "amount"));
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
