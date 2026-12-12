"use server";
import { ALL_MONEY_METHODS, type MoneyMethod } from "@/lib/countries";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireRole } from "@/lib/auth/session";
import { adminClient } from "@/lib/db/server";
import { userClient } from "@/lib/db/user";
import { findOrCreateCustomer } from "@/lib/customers/quick";
import { parseMoney } from "@/lib/money";
import { claimWarnings, coverAmount, type EntryKind } from "@/lib/groups/ledger";
import { groupOverview } from "@/lib/groups/data";
import type { ActionResult } from "@/components/action-form";

const str = (form: FormData, key: string) => String(form.get(key) ?? "").trim();
const DATE = /^\d{4}-\d{2}-\d{2}$/;
export type GroupMethod = MoneyMethod;
const METHODS = ALL_MONEY_METHODS;
/** What can be recorded by hand (loans, claims and share-outs have their own forms). */
const HAND_KINDS: readonly EntryKind[] = ["contribution", "joining_fee", "fine", "loan_repayment", "other_in", "payout", "other_out"];

const method = (form: FormData) => {
  const m = str(form, "method") as GroupMethod;
  return METHODS.includes(m) ? m : null;
};

/** A member of the signed-in user's group, or null. */
async function ownMember(id: string, minRole: "staff" | "manager" | "owner" = "manager") {
  const { current } = await requireRole(minRole);
  if (current.businessType !== "group" || !id) return null;
  const { data } = await adminClient().from("group_members").select("id, customer_id, status").eq("business_id", current.businessId).eq("id", id).maybeSingle();
  return data ? { current, member: data as { id: string; customer_id: string; status: string } } : null;
}

const refresh = (memberId?: string) => {
  revalidatePath("/app/members");
  revalidatePath("/app/members/book");
  if (memberId) revalidatePath(`/app/members/${memberId}`);
};

// ───────────────────────── Members ─────────────────────────

export async function addMember(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  const { current } = await requireRole("manager");
  const cur = current.currency;
  if (current.businessType !== "group") return { error: "This business is not a group." };
  const joined = str(form, "joined_on");
  if (joined && !DATE.test(joined)) return { error: "Choose the date they joined." };
  const customer = await findOrCreateCustomer(await userClient(), current.businessId, str(form, "name"), str(form, "phone"), current.country);
  if ("error" in customer) return { error: customer.error };

  const db = adminClient();
  const { data: member, error } = await db.rpc("add_group_member", { p_business: current.businessId, p_customer: customer.id, p_joined: joined || null, p_user: current.userId });
  if (error) return { error: error.message === "already a member" ? "They're already a member." : error.message };
  const fee = parseMoney(str(form, "joining_fee") || "0", cur);
  if (fee && fee > 0) {
    const { error: feeError } = await db.rpc("record_group_entry", {
      p_business: current.businessId,
      p_member: (member as { id: string }).id,
      p_kind: "joining_fee",
      p_amount: fee,
      p_method: method(form) ?? "cash",
      p_reference: null,
      p_date: joined || null,
      p_user: current.userId,
    });
    if (feeError) return { error: `Member added, but the joining fee wasn't recorded: ${feeError.message}` };
  }
  refresh();
  redirect(`/app/members/${(member as { id: string }).id}?added=1`);
}

export async function setMemberStatus(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  const own = await ownMember(str(form, "member_id"));
  if (!own) return { error: "Member not found." };
  const status = str(form, "status");
  if (!["active", "suspended", "left"].includes(status)) return { error: "Choose a status." };
  const { error } = await adminClient().rpc("set_group_member_status", { p_member: own.member.id, p_status: status });
  if (error) return { error: error.message };
  refresh(own.member.id);
  return { success: status === "active" ? "Member is active again." : status === "left" ? "Marked as having left the group." : "Member suspended." };
}

export async function addDependent(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  const own = await ownMember(str(form, "member_id"));
  if (!own) return { error: "Member not found." };
  const name = str(form, "name").slice(0, 120);
  const relationship = str(form, "relationship").slice(0, 40);
  const added = str(form, "added_on");
  const born = str(form, "born_on");
  if (!name || !relationship) return { error: "Enter the dependant's name and how they're related." };
  if (added && !DATE.test(added)) return { error: "Choose the date they were added." };
  if (born && !DATE.test(born)) return { error: "Choose a valid date of birth." };
  const { error } = await adminClient()
    .from("group_dependents")
    .insert({ business_id: own.current.businessId, member_id: own.member.id, name, relationship, born_on: born || null, added_on: added || new Date().toISOString().slice(0, 10) });
  if (error) return { error: error.message };
  refresh(own.member.id);
  return { success: `${name} added.` };
}

export async function removeDependent(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  const own = await ownMember(str(form, "member_id"));
  if (!own) return { error: "Member not found." };
  const { error } = await adminClient()
    .from("group_dependents")
    .update({ removed_on: new Date().toISOString().slice(0, 10) })
    .eq("member_id", own.member.id)
    .eq("id", str(form, "dependent_id"))
    .is("removed_on", null);
  if (error) return { error: error.message };
  refresh(own.member.id);
  return { success: "Taken off the cover." };
}

// ───────────────────────── Money ─────────────────────────

export async function recordEntry(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  const { current } = await requireRole("manager");
  const cur = current.currency;
  if (current.businessType !== "group") return { error: "This business is not a group." };
  const memberId = str(form, "member_id") || null;
  if (memberId && !(await ownMember(memberId))) return { error: "Member not found." };
  const kind = str(form, "kind") as EntryKind;
  if (!HAND_KINDS.includes(kind)) return { error: "Choose what the money is for." };
  if (!memberId && !["other_in", "other_out"].includes(kind)) return { error: "Choose the member." };
  const amount = parseMoney(str(form, "amount"), cur);
  if (!amount || amount <= 0) return { error: "Enter the amount, e.g. 200." };
  const m = method(form);
  if (!m) return { error: "Choose how it was paid." };
  const date = str(form, "entry_date");
  if (date && !DATE.test(date)) return { error: "Choose a valid date." };
  const loanId = kind === "loan_repayment" ? str(form, "loan_id") : "";
  if (kind === "loan_repayment" && !loanId) return { error: "Choose the loan being repaid." };

  const { error } = await adminClient().rpc("record_group_entry", {
    p_business: current.businessId,
    p_member: memberId,
    p_kind: kind,
    p_amount: amount,
    p_method: m,
    p_reference: str(form, "reference").slice(0, 120) || null,
    p_date: date || null,
    p_user: current.userId,
    p_note: str(form, "note").slice(0, 300) || null,
    p_loan: loanId || null,
  });
  if (error) return { error: error.message };
  refresh(memberId ?? undefined);
  return { success: "Recorded." };
}

export async function voidEntry(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  const { current } = await requireRole("manager");
  const db = adminClient();
  const { data: e } = await db.from("group_entries").select("id, member_id").eq("business_id", current.businessId).eq("id", str(form, "entry_id")).maybeSingle();
  if (!e) return { error: "Entry not found." };
  const { error } = await db.rpc("void_group_entry", { p_entry: e.id, p_user: current.userId, p_reason: str(form, "reason").slice(0, 200) });
  if (error) return { error: error.message };
  refresh((e.member_id as string | null) ?? undefined);
  return { success: "Cancelled." };
}

export async function issueLoan(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  const own = await ownMember(str(form, "member_id"));
  if (!own) return { error: "Member not found." };
  const amount = parseMoney(str(form, "amount"), own.current.currency);
  if (!amount || amount <= 0) return { error: "Enter the amount to lend." };
  const months = Number(str(form, "months"));
  if (!Number.isInteger(months) || months < 1 || months > 24) return { error: "Choose 1 to 24 months." };
  const m = method(form);
  if (!m) return { error: "Choose how the money was given." };
  const { data, error } = await adminClient().rpc("issue_group_loan", {
    p_business: own.current.businessId,
    p_member: own.member.id,
    p_principal: amount,
    p_months: months,
    p_method: m,
    p_user: own.current.userId,
    p_note: str(form, "note").slice(0, 300) || null,
  });
  if (error) return { error: error.message };
  refresh(own.member.id);
  return { success: `Loan ${(data as { loan_no: string }).loan_no} recorded.` };
}

/** Rotating groups: this month's collection goes to the member whose turn it is. */
export async function recordPayout(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  form.set("kind", "payout");
  return recordEntry(_prev, form);
}

/** Accumulating groups: the end-of-cycle share-out, one amount per member. */
export async function recordShareOut(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  const { current } = await requireRole("owner");
  const cur = current.currency;
  if (current.businessType !== "group") return { error: "This business is not a group." };
  const m = method(form);
  if (!m) return { error: "Choose how the money is paid out." };
  const shares: { member: string; amount: number }[] = [];
  for (const [key, value] of form.entries()) {
    if (!key.startsWith("share_")) continue;
    const amount = parseMoney(String(value) || "0", cur);
    if (amount === null || amount < 0) return { error: "Each share must be an amount." };
    if (amount > 0) shares.push({ member: key.slice(6), amount });
  }
  if (shares.length === 0) return { error: "There's nothing to share out." };
  const { error } = await adminClient().rpc("record_share_out", { p_business: current.businessId, p_shares: shares, p_method: m, p_user: current.userId });
  if (error) return { error: error.message === "member not found" ? "One of the members isn't in this group." : error.message };
  refresh();
  redirect("/app/members/book?shared=1");
}

// ───────────────────────── Rules ─────────────────────────

export async function saveRules(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  const { current } = await requireRole("owner");
  const cur = current.currency;
  if (current.businessType !== "group") return { error: "This business is not a group." };
  const kind = str(form, "group_kind");
  if (!["savings", "burial", "both"].includes(kind)) return { error: "Choose what kind of group this is." };
  const contribution = parseMoney(str(form, "contribution") || "0", cur);
  if (contribution === null || contribution < 0) return { error: "Enter the monthly contribution, e.g. 200." };
  const dueDay = Number(str(form, "due_day"));
  if (!Number.isInteger(dueDay) || dueDay < 1 || dueDay > 28) return { error: "Contributions are due on a day from 1 to 28." };
  const joining = parseMoney(str(form, "joining_fee") || "0", cur);
  if (joining === null || joining < 0) return { error: "The joining fee must be an amount." };
  const model = str(form, "savings_model") || "accumulating";
  if (!["accumulating", "rotating"].includes(model)) return { error: "Choose how savings are paid out." };
  const rate = Number(str(form, "interest") || "0");
  if (!Number.isFinite(rate) || rate < 0 || rate > 100) return { error: "Loan interest must be between 0 and 100% a month." };
  const cover = parseMoney(str(form, "cover") || "0", cur);
  const depCover = parseMoney(str(form, "dependent_cover") || "0", cur);
  if (cover === null || depCover === null || cover < 0 || depCover < 0) return { error: "Funeral cover must be an amount." };
  const waiting = Number(str(form, "waiting_months") || "0");
  const arrears = Number(str(form, "arrears_allowed") || "0");
  if (!Number.isInteger(waiting) || waiting < 0 || waiting > 24) return { error: "The waiting period is 0 to 24 months." };
  if (!Number.isInteger(arrears) || arrears < 0 || arrears > 24) return { error: "Months members may be behind: 0 to 24." };

  const { error } = await adminClient().rpc("set_group_settings", {
    p_business: current.businessId,
    p_kind: kind,
    p_contribution: contribution,
    p_due_day: dueDay,
    p_joining_fee: joining,
    p_model: model,
    p_interest_bp: Math.round(rate * 100),
    p_cover: cover,
    p_dependent_cover: depCover,
    p_waiting: waiting,
    p_arrears: arrears,
  });
  if (error) return { error: error.message };
  refresh();
  revalidatePath("/app/members/settings");
  return { success: "Saved." };
}

// ───────────────────────── Funeral claims ─────────────────────────

export async function createClaim(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  const own = await ownMember(str(form, "member_id"));
  if (!own) return { error: "Choose the member." };
  const diedOn = str(form, "died_on");
  if (!DATE.test(diedOn)) return { error: "Enter the date they passed away." };
  const who = str(form, "deceased"); // "member" or a dependant's id
  const db = adminClient();
  const overview = await groupOverview(own.current.businessId);
  const position = overview.positions.find((p) => p.memberId === own.member.id)!;
  type Dependent = { id: string; name: string; added_on: string; removed_on: string | null };
  let dependent: Dependent | null = null;
  if (who !== "member") {
    const { data } = await db.from("group_dependents").select("id, name, added_on, removed_on").eq("member_id", own.member.id).eq("id", who).maybeSingle();
    if (!data) return { error: "Choose who passed away." };
    dependent = data as Dependent;
  }
  const amount = parseMoney(str(form, "amount"), own.current.currency) ?? coverAmount(overview.rules, !!dependent);
  if (!amount || amount <= 0) return { error: "Enter the amount to pay (set the cover amounts under Group rules)." };
  const warnings = claimWarnings({
    rules: overview.rules,
    member: position,
    dependent: dependent ? { name: dependent.name, addedOn: dependent.added_on, removedOn: dependent.removed_on } : null,
    diedOn,
    currency: own.current.currency,
  });
  const { data: claim, error } = await db.rpc("create_group_claim", {
    p_business: own.current.businessId,
    p_member: own.member.id,
    p_dependent: dependent?.id ?? null,
    p_died_on: diedOn,
    p_amount: amount,
    p_warnings: warnings,
    p_user: own.current.userId,
    p_note: str(form, "note").slice(0, 300) || null,
  });
  if (error) return { error: error.message };
  refresh(own.member.id);
  revalidatePath("/app/members/claims");
  redirect(`/app/members/claims?new=${(claim as { id: string }).id}`);
}

async function ownClaim(id: string, minRole: "manager" | "owner") {
  const { current } = await requireRole(minRole);
  const { data } = await adminClient().from("group_claims").select("id, member_id").eq("business_id", current.businessId).eq("id", id).maybeSingle();
  return data ? { current, claim: data as { id: string; member_id: string } } : null;
}

export async function decideClaim(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  const own = await ownClaim(str(form, "claim_id"), "owner");
  if (!own) return { error: "Claim not found." };
  const approve = str(form, "decision") === "approve";
  const { error } = await adminClient().rpc("decide_group_claim", { p_claim: own.claim.id, p_user: own.current.userId, p_approve: approve, p_reason: str(form, "reason").slice(0, 200) || null });
  if (error) return { error: error.message };
  revalidatePath("/app/members/claims");
  refresh(own.claim.member_id);
  // the buttons are gone once it's decided, so the result is shown on the page
  redirect(`/app/members/claims?done=${approve ? "approved" : "declined"}`);
}

export async function payClaim(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  const own = await ownClaim(str(form, "claim_id"), "manager");
  if (!own) return { error: "Claim not found." };
  const m = method(form);
  if (!m) return { error: "Choose how it was paid." };
  const { error } = await adminClient().rpc("pay_group_claim", { p_claim: own.claim.id, p_user: own.current.userId, p_method: m, p_reference: str(form, "reference").slice(0, 120) || null });
  if (error) return { error: error.message };
  revalidatePath("/app/members/claims");
  refresh(own.claim.member_id);
  redirect("/app/members/claims?done=paid");
}
