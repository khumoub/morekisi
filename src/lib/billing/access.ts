/** Whether a shop may use Morekisi right now, from its subscription columns. Pure, so it's easy to test. */

export const GRACE_DAYS = 7;
const DAY = 86_400_000;

export type SubscriptionStatus = "trial" | "active" | "suspended" | "cancelled";

export interface Subscription {
  plan: string;
  status: SubscriptionStatus;
  trialEndsAt: string | Date;
  paidUntil: string | Date | null;
}

export type AccessState = "trial" | "active" | "grace" | "expired" | "suspended" | "cancelled";

export interface Access {
  state: AccessState;
  /** Paused: the dashboard shows only the billing page and the bot stops working for the shop. */
  blocked: boolean;
  /** Whole days left of the trial / paid period / grace period (null when there's no end). */
  daysLeft: number | null;
  /** When the current trial or paid period ends (or ended). */
  endsAt: Date | null;
}

const daysUntil = (end: Date, now: Date) => Math.max(0, Math.ceil((end.getTime() - now.getTime()) / DAY));

export function accessFor(sub: Subscription, now: Date = new Date()): Access {
  if (sub.status === "suspended" || sub.status === "cancelled") {
    return { state: sub.status, blocked: true, daysLeft: null, endsAt: null };
  }
  if (sub.status === "trial") {
    const end = new Date(sub.trialEndsAt);
    return end > now
      ? { state: "trial", blocked: false, daysLeft: daysUntil(end, now), endsAt: end }
      : { state: "expired", blocked: true, daysLeft: 0, endsAt: end };
  }
  if (!sub.paidUntil) return { state: "active", blocked: false, daysLeft: null, endsAt: null };
  const end = new Date(sub.paidUntil);
  if (end > now) return { state: "active", blocked: false, daysLeft: daysUntil(end, now), endsAt: end };
  const graceEnd = new Date(end.getTime() + GRACE_DAYS * DAY);
  if (graceEnd > now) return { state: "grace", blocked: false, daysLeft: daysUntil(graceEnd, now), endsAt: end };
  return { state: "expired", blocked: true, daysLeft: 0, endsAt: end };
}

/** A one-line notice for the dashboard banner, or null when there's nothing to say. */
export function accessNotice(a: Access): string | null {
  const days = (n: number | null) => (n === 1 ? "1 day" : `${n} days`);
  switch (a.state) {
    case "trial":
      return `Free trial: ${days(a.daysLeft)} left.`;
    case "active":
      return a.daysLeft !== null && a.daysLeft <= 5 ? `Your subscription renews in ${days(a.daysLeft)}.` : null;
    case "grace":
      return `Your subscription has run out. Pay within ${days(a.daysLeft)} to keep using Morekisi.`;
    case "expired":
      return "Your free trial or subscription has ended.";
    case "suspended":
      return "This shop has been suspended.";
    case "cancelled":
      return "This shop's subscription was cancelled.";
  }
}

export interface Plan {
  code: string;
  name: string;
  priceThebe: number;
  maxStaff: number | null;
  maxBranches: number | null;
  maxProducts: number | null;
  aiCalls: number | null;
  /** WhatsApp messages the shop may send per month (null = unlimited). */
  messageAllowance: number | null;
  public: boolean;
}

export function planFromRow(r: {
  code: string;
  name: string;
  price_thebe: number;
  max_staff: number | null;
  max_branches: number | null;
  max_products: number | null;
  ai_calls: number | null;
  message_allowance?: number | null;
  public: boolean;
}): Plan {
  return {
    code: r.code,
    name: r.name,
    priceThebe: Number(r.price_thebe),
    maxStaff: r.max_staff,
    maxBranches: r.max_branches,
    maxProducts: r.max_products,
    aiCalls: r.ai_calls,
    messageAllowance: r.message_allowance ?? null,
    public: r.public,
  };
}

/** AI is allowed while the shop is under its monthly AI allowance. */
export const aiAllowed = (aiCallsThisMonth: number, limit: number | null) => limit === null || aiCallsThisMonth < limit;

/** Platform admins are listed by phone in PLATFORM_ADMIN_PHONES (comma separated, e.g. +26771234567). */
export function isPlatformAdmin(phone: string | null | undefined, list = process.env.PLATFORM_ADMIN_PHONES ?? ""): boolean {
  if (!phone) return false;
  const norm = (p: string) => p.replace(/[^\d]/g, "");
  const me = norm(phone);
  return me.length > 0 && list.split(",").map(norm).filter(Boolean).includes(me);
}
