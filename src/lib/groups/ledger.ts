/**
 * Savings groups (motshelo) and burial societies: the rules a committee applies by hand, written
 * down so everyone gets the same answer. Pure, so it can be unit-tested; the money itself is
 * always recorded in the database (supabase/migrations/0031_groups.sql).
 */
import { BWP, formatMoney } from "@/lib/money";
import type { Currency } from "@/lib/countries";
import { addDays, dayLabel } from "@/lib/bookings/slots";

export type GroupKind = "savings" | "burial" | "both";
export type SavingsModel = "accumulating" | "rotating";
export type MemberStatus = "active" | "suspended" | "left";

export type EntryKind =
  | "contribution"
  | "joining_fee"
  | "fine"
  | "loan_repayment"
  | "other_in"
  | "loan_out"
  | "payout"
  | "claim"
  | "share_out"
  | "other_out";

export const MONEY_IN: readonly EntryKind[] = ["contribution", "joining_fee", "fine", "loan_repayment", "other_in"];

export const ENTRY_LABEL: Record<EntryKind, string> = {
  contribution: "Contribution",
  joining_fee: "Joining fee",
  fine: "Fine",
  loan_repayment: "Loan repayment",
  other_in: "Other money in",
  loan_out: "Loan paid out",
  payout: "Payout",
  claim: "Funeral claim paid",
  share_out: "Share-out",
  other_out: "Other money out",
};

export interface GroupRules {
  kind: GroupKind;
  contribution: number;
  dueDay: number;
  joiningFee: number;
  model: SavingsModel;
  interestBp: number;
  cover: number;
  dependentCover: number;
  waitingMonths: number;
  arrearsAllowed: number;
  cycleStart: string | null;
}

export interface MemberPosition {
  memberId: string;
  customerId: string;
  name: string;
  phone: string | null;
  waId: string | null;
  memberNo: string;
  status: MemberStatus;
  joinedOn: string;
  rotationOrder: number | null;
  monthsDue: number;
  dues: number;
  contributed: number;
  /** Negative: paid ahead. */
  arrears: number;
  monthsBehind: number;
  monthly: number;
  cycleSaved: number;
  loanOwed: number;
  coveredFrom: string;
  covered: boolean;
}

export const hasSavings = (k: GroupKind) => k !== "burial";
export const hasBurial = (k: GroupKind) => k !== "savings";

/** The group's money in hand: everything in minus everything out. */
export function cashInHand(totals: { kind: string; total: number }[]): number {
  return totals.reduce((sum, t) => sum + ((MONEY_IN as readonly string[]).includes(t.kind) ? t.total : -t.total), 0);
}

/** Flat interest per month on the amount lent, the same sum as issue_group_loan. */
export function loanTotal(principal: number, interestBp: number, months: number): number {
  return principal + Math.round((principal * interestBp * months) / 10_000);
}

export const percent = (bp: number) => `${Number((bp / 100).toFixed(2))}%`;

/**
 * Accumulating motshelo, end of the cycle: the pool (savings plus the interest earned on loans) is
 * shared in proportion to what each member saved this cycle. Thebe are shared by largest remainder
 * so the shares add up to the pool exactly.
 */
export function shareOut<T extends { memberId: string; saved: number }>(members: T[], pool: number): (T & { share: number })[] {
  const saved = members.reduce((s, m) => s + Math.max(m.saved, 0), 0);
  if (saved <= 0 || pool <= 0) return members.map((m) => ({ ...m, share: 0 }));
  const raw = members.map((m) => (Math.max(m.saved, 0) * pool) / saved);
  const shares = raw.map(Math.floor);
  let left = pool - shares.reduce((a, b) => a + b, 0);
  const order = raw.map((r, i) => ({ i, rest: r - Math.floor(r) })).sort((a, b) => b.rest - a.rest || a.i - b.i);
  for (const { i } of order) {
    if (left <= 0) break;
    if (members[i].saved > 0) {
      shares[i]++;
      left--;
    }
  }
  return members.map((m, i) => ({ ...m, share: shares[i] }));
}

/**
 * Rotating groups: who receives the next payout. The active member who has had the fewest payouts,
 * in the agreed order, so a member who joins late joins the end of the queue.
 */
export function nextInLine<T extends { memberId: string; rotationOrder: number | null; status: MemberStatus }>(
  members: T[],
  payouts: Record<string, number>,
): T | null {
  const active = members.filter((m) => m.status === "active");
  if (active.length === 0) return null;
  return [...active].sort(
    (a, b) => (payouts[a.memberId] ?? 0) - (payouts[b.memberId] ?? 0) || (a.rotationOrder ?? 1e9) - (b.rotationOrder ?? 1e9),
  )[0];
}

const addMonths = (date: string, n: number) => {
  const [y, m, d] = date.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1 + n, 1));
  const last = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate();
  return new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), Math.min(d, last))).toISOString().slice(0, 10);
};

export const coverAmount = (rules: Pick<GroupRules, "cover" | "dependentCover">, dependent: boolean) => (dependent ? rules.dependentCover : rules.cover);

/**
 * What the committee should know before approving a funeral claim. Warnings, not refusals: the
 * group's own constitution decides, and committees do make exceptions.
 */
export function claimWarnings(input: {
  rules: Pick<GroupRules, "kind" | "waitingMonths" | "arrearsAllowed">;
  member: Pick<MemberPosition, "status" | "joinedOn" | "monthsBehind" | "arrears">;
  dependent?: { name: string; addedOn: string; removedOn: string | null } | null;
  diedOn: string;
  currency?: Currency;
}): string[] {
  const { rules, member, dependent, diedOn } = input;
  const cur = input.currency ?? BWP;
  const out: string[] = [];
  if (!hasBurial(rules.kind)) out.push("This group doesn't have funeral cover in its rules.");
  if (member.status !== "active") out.push(`The member is ${member.status === "left" ? "no longer a member" : "suspended"}.`);
  const memberCover = addMonths(member.joinedOn, rules.waitingMonths);
  if (diedOn < member.joinedOn) out.push("They passed away before the member joined.");
  else if (diedOn < memberCover) out.push(`Still in the ${rules.waitingMonths}-month waiting period: covered from ${dayLabel(memberCover)}.`);
  if (dependent) {
    const from = addMonths(dependent.addedOn, rules.waitingMonths);
    if (dependent.removedOn && dependent.removedOn <= diedOn) out.push(`${dependent.name} was taken off the member's cover on ${dayLabel(dependent.removedOn)}.`);
    else if (diedOn < from) out.push(`${dependent.name} was added on ${dayLabel(dependent.addedOn)}: covered from ${dayLabel(from)}.`);
  }
  if (member.monthsBehind > rules.arrearsAllowed)
    out.push(`The member is ${member.monthsBehind} months behind (${formatMoney(member.arrears, cur)}); the rules allow ${rules.arrearsAllowed}.`);
  return out;
}

/** The next due date on or after today ("YYYY-MM-DD"). */
export function nextDueDate(today: string, dueDay: number): string {
  const [y, m, d] = today.split("-").map(Number);
  const here = `${y}-${String(m).padStart(2, "0")}-${String(dueDay).padStart(2, "0")}`;
  return d <= dueDay ? here : addMonths(here, 1);
}

/** This month's due date ("YYYY-MM-DD"). */
export function dueDateThisMonth(today: string, dueDay: number): string {
  return `${today.slice(0, 8)}${String(dueDay).padStart(2, "0")}`;
}

/**
 * Which reminder a member should get today, if any:
 * "before": up to two days before the next due date, unless they've already paid that month (or more) ahead;
 * "overdue": from five days after the last due date, once a month, while they're behind.
 */
export function reminderDue(
  m: Pick<MemberPosition, "status" | "arrears" | "monthly"> & { remindedMonth: string | null; overdueRemindedMonth: string | null },
  today: string,
  dueDay: number,
): { kind: "before" | "overdue"; month: string; dueOn: string; amount: number } | null {
  if (m.status !== "active" || m.monthly <= 0) return null;
  const thisMonth = dueDateThisMonth(today, dueDay);
  const upcoming = today < thisMonth ? thisMonth : addMonths(thisMonth, 1);
  const last = today >= thisMonth ? thisMonth : addMonths(thisMonth, -1);
  const monthOf = (d: string) => `${d.slice(0, 7)}-01`;
  if (today >= addDays(upcoming, -2) && m.remindedMonth !== monthOf(upcoming)) {
    const amount = m.arrears + m.monthly; // what they'll owe once that month falls due
    if (amount > 0) return { kind: "before", month: monthOf(upcoming), dueOn: upcoming, amount };
  }
  if (today >= addDays(last, 5) && m.arrears > 0 && m.overdueRemindedMonth !== monthOf(last)) return { kind: "overdue", month: monthOf(last), dueOn: last, amount: m.arrears };
  return null;
}

export function reminderText(r: { kind: "before" | "overdue"; dueOn: string; amount: number }, cur: Currency = BWP): string {
  return r.kind === "before"
    ? `your contribution of ${formatMoney(r.amount, cur)} is due on ${dayLabel(r.dueOn)}.`
    : `you are behind with contributions: ${formatMoney(r.amount, cur)} is owed.`;
}

/** The member's position in a WhatsApp message. */
export function balanceText(
  groupName: string,
  rules: GroupRules,
  m: MemberPosition,
  extra: { loans: { loanNo: string; owed: number; dueOn: string }[]; dependants: number; today: string },
  cur: Currency = BWP,
): string {
  const lines = [`👥 *${groupName}*`, `${m.name} · member ${m.memberNo}`, ""];
  if (m.monthly > 0) lines.push(`Monthly contribution: ${formatMoney(m.monthly, cur)}, due on the ${ordinal(rules.dueDay)}`);
  lines.push(`Paid so far: ${formatMoney(m.contributed, cur)} (${m.monthsDue} month${m.monthsDue === 1 ? "" : "s"} due)`);
  if (m.arrears > 0) lines.push(`⚠️ *Owed: ${formatMoney(m.arrears, cur)}* (${m.monthsBehind} month${m.monthsBehind === 1 ? "" : "s"} behind)`);
  else if (m.arrears < 0) lines.push(`✅ Paid ${formatMoney(-m.arrears, cur)} ahead`);
  else lines.push("✅ Up to date");
  if (hasSavings(rules.kind) && rules.model === "accumulating") lines.push(`💰 Saved this cycle: ${formatMoney(m.cycleSaved, cur)}`);
  for (const l of extra.loans) lines.push(`💵 Loan ${l.loanNo}: ${formatMoney(l.owed, cur)} to repay by ${dayLabel(l.dueOn)}`);
  if (hasBurial(rules.kind)) {
    lines.push(
      m.covered
        ? `🕊️ Funeral cover: active (${formatMoney(rules.cover, cur)}${extra.dependants ? `; ${extra.dependants} dependant${extra.dependants === 1 ? "" : "s"}, ${formatMoney(rules.dependentCover, cur)} each` : ""})`
        : m.coveredFrom > extra.today
          ? `🕊️ Funeral cover starts on ${dayLabel(m.coveredFrom)}`
          : `🕊️ Funeral cover: *not active* until you're no more than ${rules.arrearsAllowed} month${rules.arrearsAllowed === 1 ? "" : "s"} behind`,
    );
  }
  return lines.join("\n");
}

export function ordinal(n: number): string {
  const s = n % 100 >= 11 && n % 100 <= 13 ? "th" : (["th", "st", "nd", "rd"][n % 10] ?? "th");
  return `${n}${s}`;
}
