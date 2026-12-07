import type { ReactNode } from "react";
import type { Plan } from "@/lib/billing/access";
import { formatPula } from "@/lib/money";

const limit = (n: number | null, what: string, one: string) =>
  n === null ? `Unlimited ${what}` : `${n.toLocaleString("en-BW")} ${n === 1 ? one : what}`;

/** The plan comparison used on the home page and the billing page. `action` renders a button per plan. */
export function PlanCards({ plans, current, action }: { plans: Plan[]; current?: string; action?: (p: Plan) => ReactNode }) {
  return (
    <div className="grid gap-4 sm:grid-cols-3">
      {plans.map((p) => (
        <div
          key={p.code}
          className={`flex flex-col rounded-xl border bg-white p-5 dark:bg-neutral-900 ${
            p.code === current ? "border-emerald-600 ring-1 ring-emerald-600" : "border-neutral-200 dark:border-neutral-800"
          }`}
        >
          <div className="flex items-center justify-between">
            <h3 className="font-semibold">{p.name}</h3>
            {p.code === current && <span className="text-xs font-medium text-emerald-700">Your plan</span>}
          </div>
          <p className="mt-2 text-2xl font-bold">
            {formatPula(p.priceThebe)}
            <span className="text-sm font-normal text-neutral-500"> / month</span>
          </p>
          <ul className="mt-3 flex-1 space-y-1 text-sm text-neutral-600 dark:text-neutral-400">
            <li>{limit(p.maxStaff, "people", "person")}</li>
            <li>{limit(p.maxBranches, "branches", "branch")}</li>
            <li>{limit(p.maxProducts, "products", "product")}</li>
            <li>{limit(p.aiCalls, "AI messages / month", "AI message / month")}</li>
            <li>{limit(p.messageAllowance, "WhatsApp messages sent / month", "WhatsApp message sent / month")}</li>
            <li>Own WhatsApp number, shop page, invoices</li>
          </ul>
          {action && <div className="mt-4">{action(p)}</div>}
        </div>
      ))}
    </div>
  );
}
