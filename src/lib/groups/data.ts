import "server-only";
import { adminClient } from "@/lib/db/server";
import { localDate } from "@/lib/bookings/slots";
import { cashInHand, type GroupRules, type MemberPosition } from "./ledger";
import { GROUP_RULE_COLS, toPosition, toRules, type Rate } from "./rows";

export interface GroupOverview {
  name: string;
  timezone: string;
  today: string;
  rules: GroupRules;
  rates: Rate[];
  positions: MemberPosition[];
  cash: { kind: string; total: number }[];
  inHand: number;
}

/** Everything the dashboard needs about a group. Call only after requireRole(...) for this business. */
export async function groupOverview(businessId: string): Promise<GroupOverview> {
  const db = adminClient();
  const [biz, rates, positions, cash] = await Promise.all([
    db.from("businesses").select(`name, ${GROUP_RULE_COLS}`).eq("id", businessId).single(),
    db.from("group_rates").select("from_month, amount").eq("business_id", businessId).order("from_month"),
    db.rpc("group_positions", { p_business: businessId }),
    db.rpc("group_cash", { p_business: businessId }),
  ]);
  if (biz.error) throw new Error(biz.error.message);
  if (positions.error) throw new Error(positions.error.message);
  const today = localDate(new Date(), biz.data.timezone as string);
  const rateRows = ((rates.data ?? []) as Rate[]).map((r) => ({ from_month: r.from_month, amount: Number(r.amount) }));
  const cashRows = ((cash.data ?? []) as { kind: string; total: number }[]).map((c) => ({ kind: c.kind, total: Number(c.total) }));
  return {
    name: biz.data.name as string,
    timezone: biz.data.timezone as string,
    today,
    rules: toRules(biz.data, rateRows, today),
    rates: rateRows,
    positions: ((positions.data ?? []) as Record<string, unknown>[]).map(toPosition).sort((a, b) => a.memberNo.localeCompare(b.memberNo)),
    cash: cashRows,
    inHand: cashInHand(cashRows),
  };
}
