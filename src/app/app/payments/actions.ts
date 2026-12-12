"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireRole } from "@/lib/auth/session";
import { adminClient } from "@/lib/db/server";
import { userClient } from "@/lib/db/user";
import { parsePula } from "@/lib/money";
import { notifyProofCustomer } from "@/lib/payments/proof-service";
import type { ActionResult } from "@/components/action-form";

const str = (form: FormData, key: string) => String(form.get(key) ?? "").trim();
const METHODS = ["orange_money", "myzaka", "smega", "eft", "card", "cash"] as const;
const KINDS = ["balance", "order", "layby", "booking", "job", "contribution", "group_loan"] as const;

async function ownProof(id: string) {
  const { current } = await requireRole("manager");
  const db = await userClient();
  const { data } = await db.from("payment_proofs").select("id, status").eq("business_id", current.businessId).eq("id", id).maybeSingle();
  return data ? { current, proof: data as { id: string; status: string } } : null;
}

/** Tells the customer, then shows the outcome on the page (the card is gone once it's checked). */
async function finish(businessId: string, proofId: string, done: "received" | "rejected"): Promise<never> {
  const sent = await notifyProofCustomer(businessId, proofId).catch((err) => (console.error("proof notice failed", err), false));
  revalidatePath("/app/payments");
  redirect(`/app/payments?done=${done}&told=${sent ? 1 : 0}`);
}

/** The money is in the account: record it against what it pays for. */
export async function confirmProof(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  const own = await ownProof(str(form, "id"));
  if (!own) return { error: "Payment not found." };
  const amount = parsePula(str(form, "amount"));
  if (!amount || amount <= 0) return { error: "Enter the amount you received, e.g. 350." };
  const method = str(form, "method") as (typeof METHODS)[number];
  if (!METHODS.includes(method)) return { error: "Choose how it was paid." };
  const [kind, targetId] = str(form, "for").split(":") as [(typeof KINDS)[number], string | undefined];
  if (!KINDS.includes(kind)) return { error: "Choose what it pays for." };
  const { error } = await adminClient().rpc("confirm_payment_proof", {
    p_proof: own.proof.id,
    p_user: own.current.userId,
    p_amount: amount,
    p_method: method,
    p_kind: kind,
    p_target: kind === "balance" ? null : targetId || null,
  });
  if (error) return { error: error.message };
  return finish(own.current.businessId, own.proof.id, "received");
}

export async function rejectProof(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  const own = await ownProof(str(form, "id"));
  if (!own) return { error: "Payment not found." };
  const { error } = await adminClient().rpc("reject_payment_proof", { p_proof: own.proof.id, p_user: own.current.userId, p_reason: str(form, "reason").slice(0, 200) || "not received" });
  if (error) return { error: error.message };
  return finish(own.current.businessId, own.proof.id, "rejected");
}
