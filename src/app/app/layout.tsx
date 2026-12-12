import Link from "next/link";
import type { ReactNode } from "react";
import { getSession, hasRole } from "@/lib/auth/session";
import { simulatorEnabled } from "@/lib/simulator";
import { accessNotice } from "@/lib/billing/access";
import { signOut, switchBusiness } from "./actions";
import { ServiceWorker } from "@/components/service-worker";
import { SignOutForm } from "@/components/sign-out-form";
import type { BusinessType, Role } from "@/lib/engine/types";

/** Everything about selling: hidden for savings groups and burial societies. */
const SELLS = ["retail", "services", "both"] as const;

type NavItem = { href: string; label: string; minRole: Role; types?: readonly BusinessType[]; labels?: Partial<Record<BusinessType, string>> };

const nav = [
  { href: "/app", label: "Home", minRole: "staff" },
  { href: "/app/inbox", label: "Inbox", minRole: "staff" },
  { href: "/app/bookings", label: "Bookings", minRole: "staff", types: ["services", "both"] },
  { href: "/app/jobs", label: "Jobs", minRole: "staff", types: ["services", "both"] },
  { href: "/app/orders", label: "Orders", minRole: "staff", types: ["retail", "both"] },
  { href: "/app/members", label: "Members", minRole: "staff", types: ["group"] },
  { href: "/app/members/book", label: "Group book", minRole: "staff", types: ["group"] },
  { href: "/app/members/claims", label: "Claims", minRole: "staff", types: ["group"] },
  { href: "/app/payments", label: "Payments to check", minRole: "manager" },
  { href: "/app/counter", label: "Counter", minRole: "staff", types: SELLS },
  { href: "/app/sales", label: "Sales", minRole: "staff", types: SELLS },
  { href: "/app/quotations", label: "Quotations", minRole: "staff", types: SELLS },
  { href: "/app/laybys", label: "Lay-byes", minRole: "staff", types: SELLS },
  { href: "/app/customers", label: "Customers", minRole: "staff", types: SELLS },
  { href: "/app/expenses", label: "Expenses", minRole: "staff", types: SELLS },
  { href: "/app/products", label: "Products", minRole: "staff", types: SELLS, labels: { services: "Services", both: "Products & services" } },
  { href: "/app/purchases", label: "Purchasing", minRole: "manager", types: SELLS },
  { href: "/app/payables", label: "Bills to pay", minRole: "manager", types: SELLS },
  { href: "/app/reports", label: "Reports", minRole: "manager", types: SELLS },
  { href: "/app/marketing", label: "Marketing", minRole: "manager", labels: { group: "Messages to members" } },
  { href: "/app/members/settings", label: "Group rules", minRole: "owner", types: ["group"] },
  { href: "/app/settings", label: "Shop settings", minRole: "owner", labels: { group: "Group details" } },
  { href: "/app/settings/staff", label: "Staff", minRole: "owner", labels: { group: "Committee" } },
  { href: "/app/settings/branches", label: "Branches", minRole: "owner", types: SELLS },
  { href: "/app/settings/whatsapp", label: "WhatsApp", minRole: "owner" },
  { href: "/app/settings/social", label: "Facebook & Instagram", minRole: "owner" },
  { href: "/app/settings/payments", label: "Online payments", minRole: "owner" },
  { href: "/app/settings/integrations", label: "Integrations", minRole: "owner" },
  { href: "/billing", label: "Plan & billing", minRole: "owner" },
] as const satisfies readonly NavItem[];

const simulatorLink = { href: "/app/simulator", label: "💬 Chat simulator", minRole: "staff" } as const;

export default async function DashboardLayout({ children }: { children: ReactNode }) {
  const session = await getSession();
  const { current, memberships } = session;
  const notice = accessNotice(current.access);

  return (
    <div className="min-h-screen bg-neutral-50 dark:bg-neutral-950">
      <header className="border-b border-neutral-200 bg-white dark:border-neutral-800 dark:bg-neutral-900">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-3">
          <div className="flex items-center gap-3">
            <Link href="/app" className="font-semibold text-emerald-700">
              Morekisi
            </Link>
            {memberships.length > 1 ? (
              <form action={switchBusiness} className="flex items-center gap-1">
                <select
                  name="business_id"
                  defaultValue={current.businessId}
                  className="rounded-md border border-neutral-300 bg-transparent px-2 py-1 text-sm dark:border-neutral-700"
                >
                  {memberships.map((m) => (
                    <option key={m.businessId} value={m.businessId}>
                      {m.businessName}
                    </option>
                  ))}
                </select>
                <button className="text-sm text-neutral-500 underline">Switch</button>
              </form>
            ) : (
              <span className="text-sm text-neutral-500">{current.businessName}</span>
            )}
          </div>
          <div className="flex items-center gap-3 text-sm">
            <span className="text-neutral-500">
              {current.name} · {current.role}
            </span>
            {hasRole(current.role, "owner") && (
              <Link href="/onboarding?another=1" className="text-neutral-500 underline">
                + New business
              </Link>
            )}
            <SignOutForm action={signOut} />
          </div>
        </div>
        <nav className="mx-auto flex max-w-6xl gap-1 overflow-x-auto px-4">
          {([...nav, ...(simulatorEnabled() ? [simulatorLink] : [])] as NavItem[])
            .filter((n) => hasRole(current.role, n.minRole) && (!n.types || n.types.includes(current.businessType)))
            .map((n) => (
              <Link
                key={n.href}
                href={n.href}
                className="whitespace-nowrap rounded-t-md px-3 py-2 text-sm text-neutral-600 hover:bg-neutral-100 hover:text-neutral-900 dark:text-neutral-400 dark:hover:bg-neutral-800"
              >
                {n.labels?.[current.businessType] ?? n.label}
              </Link>
            ))}
        </nav>
      </header>
      {notice && (
        <div
          className={`border-b px-4 py-2 text-center text-sm ${
            current.access.state === "grace"
              ? "border-red-200 bg-red-50 text-red-900 dark:border-red-900 dark:bg-red-950 dark:text-red-200"
              : "border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-200"
          }`}
        >
          {notice}{" "}
          {hasRole(current.role, "owner") && (
            <Link href="/billing" className="font-medium underline">
              {current.plan === "trial" ? "Choose a plan" : "Plan & billing"}
            </Link>
          )}
        </div>
      )}
      <main className="mx-auto max-w-6xl px-4 py-8">{children}</main>
      <ServiceWorker saveCounter={(SELLS as readonly BusinessType[]).includes(current.businessType)} />
    </div>
  );
}
