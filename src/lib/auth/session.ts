import "server-only";
import { cache } from "react";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { userClient } from "@/lib/db/user";
import type { Role } from "@/lib/engine/types";
import { hasRole } from "./roles";
import { accessFor, type Access, type SubscriptionStatus } from "@/lib/billing/access";
import type { BusinessType } from "@/lib/engine/types";

import { country, type Country, type Currency } from "@/lib/countries";

export const BUSINESS_COOKIE = "mk_business";

export interface Membership {
  businessId: string;
  businessName: string;
  userId: string; // business_users.id
  name: string;
  role: Role;
  plan: string;
  businessType: BusinessType;
  /** The business's country pack: currency, phone numbers, mobile money. */
  country: Country;
  currency: Currency;
  timezone: string;
  access: Access;
}

export interface Session {
  authUserId: string;
  phone: string | null;
  memberships: Membership[];
  current: Membership;
}

export { hasRole } from "./roles";

/**
 * The signed-in user and their shops, even when the current shop is paused (for the billing page).
 * Redirects to /login or /onboarding when needed. Cached per request.
 */
export const loadSession = cache(async (): Promise<Session> => {
  const db = await userClient();
  const {
    data: { user },
  } = await db.auth.getUser();
  if (!user) redirect("/login");

  const { data, error } = await db
    .from("business_users")
    .select("id, name, role, business_id, businesses(name, plan, status, trial_ends_at, paid_until, business_type, country, timezone)")
    .eq("auth_user_id", user.id)
    .eq("active", true);
  if (error) throw new Error(error.message);

  const memberships: Membership[] = (data ?? []).map((m) => {
    const b = m.businesses as unknown as {
      name: string;
      plan: string;
      status: SubscriptionStatus;
      trial_ends_at: string;
      paid_until: string | null;
      business_type: BusinessType;
      country: string;
      timezone: string;
    };
    return {
      businessId: m.business_id,
      businessName: b.name,
      userId: m.id,
      name: m.name,
      role: m.role as Role,
      plan: b.plan,
      businessType: b.business_type,
      country: country(b.country),
      currency: country(b.country).currency,
      timezone: b.timezone,
      access: accessFor({ plan: b.plan, status: b.status, trialEndsAt: b.trial_ends_at, paidUntil: b.paid_until }),
    };
  });
  if (memberships.length === 0) redirect("/onboarding");

  const chosen = (await cookies()).get(BUSINESS_COOKIE)?.value;
  const current = memberships.find((m) => m.businessId === chosen) ?? memberships[0];
  return { authUserId: user.id, phone: user.phone ?? null, memberships, current };
});

/** The session for the dashboard: a paused shop (trial over, unpaid, suspended) only gets the billing page. */
export const getSession = cache(async (): Promise<Session> => {
  const session = await loadSession();
  if (session.current.access.blocked) redirect("/billing");
  return session;
});

/** For pages and actions that need a minimum role in the current shop. */
export async function requireRole(atLeast: Role): Promise<Session> {
  const session = await getSession();
  if (!hasRole(session.current.role, atLeast)) redirect("/app?denied=1");
  return session;
}
