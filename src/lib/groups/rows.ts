/** Reading group rows from the database (shared by the WhatsApp repo and the dashboard). */
import type { GroupKind, GroupRules, MemberPosition, MemberStatus, SavingsModel } from "./ledger";

export const GROUP_RULE_COLS =
  "group_kind, group_due_day, group_joining_fee, group_savings_model, group_loan_interest_bp, group_cover, group_dependent_cover, group_waiting_months, group_arrears_allowed, group_cycle_start, timezone";

export interface Rate {
  from_month: string;
  amount: number;
}

/** The contribution in force in a month ("YYYY-MM-01"). */
export function rateFor(rates: Rate[], month: string): number {
  let best: Rate | null = null;
  for (const r of rates) if (r.from_month <= month && (!best || r.from_month > best.from_month)) best = r;
  return best ? Number(best.amount) : 0;
}

export function toRules(b: Record<string, unknown>, rates: Rate[], today: string): GroupRules {
  return {
    kind: ((b.group_kind as GroupKind | null) ?? "savings") as GroupKind,
    contribution: rateFor(rates, `${today.slice(0, 7)}-01`),
    dueDay: Number(b.group_due_day ?? 1),
    joiningFee: Number(b.group_joining_fee ?? 0),
    model: (b.group_savings_model as SavingsModel) ?? "accumulating",
    interestBp: Number(b.group_loan_interest_bp ?? 0),
    cover: Number(b.group_cover ?? 0),
    dependentCover: Number(b.group_dependent_cover ?? 0),
    waitingMonths: Number(b.group_waiting_months ?? 0),
    arrearsAllowed: Number(b.group_arrears_allowed ?? 0),
    cycleStart: (b.group_cycle_start as string | null) ?? null,
  };
}

export function toPosition(r: Record<string, unknown>): MemberPosition {
  return {
    memberId: r.member_id as string,
    customerId: r.customer_id as string,
    name: r.name as string,
    phone: (r.phone as string | null) ?? null,
    waId: (r.wa_id as string | null) ?? null,
    memberNo: r.member_no as string,
    status: r.status as MemberStatus,
    joinedOn: r.joined_on as string,
    rotationOrder: (r.rotation_order as number | null) ?? null,
    monthsDue: Number(r.months_due),
    dues: Number(r.dues),
    contributed: Number(r.contributed),
    arrears: Number(r.arrears),
    monthsBehind: Number(r.months_behind),
    monthly: Number(r.monthly),
    cycleSaved: Number(r.cycle_saved),
    loanOwed: Number(r.loan_owed),
    coveredFrom: r.covered_from as string,
    covered: Boolean(r.covered),
  };
}
