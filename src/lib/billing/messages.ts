/**
 * WhatsApp message allowances and Meta cost estimates. Pure, so they're easy to test.
 *
 * Meta (from 1 October 2026): marketing, utility and authentication templates each have a per-message
 * price; free-form replies inside the 24-hour window ("service") are free for the first `freeService`
 * per number per month, then charged at the utility price. Prices are per market (Botswana: Rest of Africa).
 */

export interface MessageCounts {
  service: number;
  marketing: number;
  utility: number;
  authentication: number;
}

export interface MetaPricing {
  market: string;
  marketingUsd: number;
  utilityUsd: number;
  authenticationUsd: number;
  freeService: number;
  usdToBwp: number;
  updatedAt?: string;
}

export interface CostLine {
  label: string;
  count: number;
  billable: number;
  usd: number;
}

export interface CostEstimate {
  lines: CostLine[];
  usd: number;
  /** In thebe, rounded. */
  thebe: number;
}

export function estimateMetaCost(c: MessageCounts, p: MetaPricing): CostEstimate {
  const paidService = Math.max(0, c.service - p.freeService);
  const lines: CostLine[] = [
    { label: "Replies in open chats (service)", count: c.service, billable: paidService, usd: paidService * p.utilityUsd },
    { label: "Updates and reminders (utility templates)", count: c.utility, billable: c.utility, usd: c.utility * p.utilityUsd },
    { label: "Promotions and stock alerts (marketing templates)", count: c.marketing, billable: c.marketing, usd: c.marketing * p.marketingUsd },
    { label: "Login codes (authentication templates)", count: c.authentication, billable: c.authentication, usd: c.authentication * p.authenticationUsd },
  ];
  const usd = lines.reduce((t, l) => t + l.usd, 0);
  return { lines, usd: Math.round(usd * 10000) / 10000, thebe: Math.round(usd * p.usdToBwp * 100) };
}

export const sentTotal = (c: MessageCounts) => c.service + c.marketing + c.utility + c.authentication;

export type AllowanceLevel = "ok" | "warn" | "over";

export interface AllowanceState {
  used: number;
  allowance: number | null;
  left: number | null;
  /** 0–100+, null when unlimited. */
  percent: number | null;
  level: AllowanceLevel;
}

export function allowanceState(used: number, allowance: number | null): AllowanceState {
  if (allowance === null) return { used, allowance, left: null, percent: null, level: "ok" };
  const percent = allowance === 0 ? 100 : Math.floor((used / allowance) * 100);
  return { used, allowance, left: Math.max(0, allowance - used), percent, level: used >= allowance ? "over" : percent >= 80 ? "warn" : "ok" };
}

/** Whether a promotion to `recipients` people may go out now; null = yes, otherwise why not. */
export function promotionBlocked(state: AllowanceState, recipients: number): string | null {
  if (state.allowance === null) return null;
  if (state.level === "over") {
    return `Your plan's ${state.allowance.toLocaleString("en")} WhatsApp messages for this month are used up, so promotions are paused until next month. Replies, order updates and reminders keep working. Upgrade your plan to send more.`;
  }
  if (state.left !== null && recipients > state.left) {
    return `This promotion would send ${recipients.toLocaleString("en")} messages but your plan has ${state.left.toLocaleString("en")} left this month. Choose a smaller group, or upgrade your plan.`;
  }
  return null;
}

/** Which warning (if any) to send now, given what was already sent this month. */
export function allowanceWarningDue(state: AllowanceState, warned: { at80: boolean; at100: boolean }): "80" | "100" | null {
  if (state.level === "over" && !warned.at100) return "100";
  if (state.level === "warn" && !warned.at80) return "80";
  return null;
}

export function allowanceWarningText(kind: "80" | "100", state: AllowanceState, shop: string): string {
  const n = state.allowance?.toLocaleString("en") ?? "";
  return kind === "100"
    ? `⚠️ *${shop}* has used all ${n} WhatsApp messages in its plan this month. Promotions are paused until next month; replies, order updates and reminders keep working. Upgrade your plan on the Morekisi dashboard (Plan & billing) to send more.`
    : `📊 *${shop}* has used ${state.percent}% of the ${n} WhatsApp messages in its plan this month (${state.left?.toLocaleString("en")} left). When they run out, promotions pause until next month.`;
}
