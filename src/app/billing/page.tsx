import Link from "next/link";
import { hasRole, loadSession } from "@/lib/auth/session";
import { adminClient } from "@/lib/db/server";
import { accessNotice, type Plan } from "@/lib/billing/access";
import { billingDetails, getMetaPricing, getPlans, getUsage } from "@/lib/billing/data";
import { allowanceState, estimateMetaCost, sentTotal } from "@/lib/billing/messages";
import { orangeMoneySettings } from "@/lib/payments/orange-money";
import { PlanCards } from "@/components/plan-cards";
import { Badge, buttonClass, Card, Field, Input, Notice, PageHeader } from "@/components/ui";
import { formatPula } from "@/lib/money";
import { switchBusiness, signOut } from "@/app/app/actions";
import { choosePlan, claimPayment, payWithOrangeMoney } from "./actions";

export const metadata = { title: "Plan & billing · Morekisi" };

const date = (d: string | Date) => new Date(d).toLocaleDateString("en-BW", { day: "numeric", month: "short", year: "numeric" });

const EVENT_LABEL: Record<string, string> = {
  plan_changed: "Plan changed",
  trial_extended: "Trial extended",
  payment: "Payment received",
  payment_claimed: "Payment reported",
  suspended: "Suspended",
  reactivated: "Reactivated",
  cancelled: "Cancelled",
};

function Meter({ label, used, max }: { label: string; used: number; max: number | null }) {
  const pct = max ? Math.min(100, Math.round((used / max) * 100)) : 0;
  return (
    <div>
      <div className="flex justify-between text-sm">
        <span>{label}</span>
        <span className="tabular-nums text-neutral-500">
          {used.toLocaleString("en-BW")} {max === null ? "(unlimited)" : `of ${max.toLocaleString("en-BW")}`}
        </span>
      </div>
      {max !== null && (
        <div className="mt-1 h-2 rounded-full bg-neutral-100 dark:bg-neutral-800">
          <div className={`h-2 rounded-full ${pct >= 90 ? "bg-red-500" : pct >= 75 ? "bg-amber-500" : "bg-emerald-600"}`} style={{ width: `${pct}%` }} />
        </div>
      )}
    </div>
  );
}

export default async function BillingPage({ searchParams }: { searchParams: Promise<{ done?: string }> }) {
  const session = await loadSession();
  const { current, memberships } = session;
  const { done } = await searchParams;
  const db = adminClient();
  const [plans, usage, pricing, { data: events }] = await Promise.all([
    getPlans(db),
    getUsage(db, current.businessId),
    getMetaPricing(db),
    db.from("billing_events").select("id, kind, amount, months, detail, by_label, created_at").eq("business_id", current.businessId).order("created_at", { ascending: false }).limit(20),
  ]);
  const plan = plans.find((p) => p.code === current.plan)!;
  const isOwner = hasRole(current.role, "owner");
  const a = current.access;
  const notice = accessNotice(a);
  const choosable = plans.filter((p) => p.public);
  const messages = allowanceState(sentTotal(usage.sent), plan.messageAllowance);
  const cost = estimateMetaCost(usage.sent, pricing);

  return (
    <div className="min-h-screen bg-neutral-50 dark:bg-neutral-950">
      <header className="border-b border-neutral-200 bg-white dark:border-neutral-800 dark:bg-neutral-900">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-3 px-4 py-3">
          <div className="flex items-center gap-3">
            <Link href="/app" className="font-semibold text-emerald-700">
              Morekisi
            </Link>
            {memberships.length > 1 ? (
              <form action={switchBusiness} className="flex items-center gap-1">
                <select name="business_id" defaultValue={current.businessId} className="rounded-md border border-neutral-300 bg-transparent px-2 py-1 text-sm dark:border-neutral-700">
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
            {!a.blocked && (
              <Link href="/app" className="text-neutral-500 underline">
                Back to dashboard
              </Link>
            )}
            <form action={signOut}>
              <button className="text-neutral-500 underline">Sign out</button>
            </form>
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-5xl space-y-6 px-4 py-8">
        <PageHeader title="Plan & billing" description={`${current.businessName} is on the ${plan.name} plan.`} />
        {done && <Notice tone={done.startsWith("⚠️") ? "error" : "success"}>{done}</Notice>}
        {a.blocked ? (
          <Notice tone="error">
            <strong>{notice}</strong> Morekisi is paused for this shop: the dashboard is locked and the WhatsApp bot isn&apos;t answering.
            Customers&apos; messages are kept. All your data is safe and everything switches back on as soon as the subscription is paid.
            {!isOwner && " Please ask the owner to renew."}
          </Notice>
        ) : (
          notice && <Notice tone={a.state === "grace" ? "error" : "info"}>{notice}</Notice>
        )}

        <div className="grid gap-6 lg:grid-cols-3">
          <Card>
            <h2 className="mb-1 font-semibold">Subscription</h2>
            <dl className="space-y-1 text-sm">
              <div className="flex justify-between">
                <dt className="text-neutral-500">Plan</dt>
                <dd>{plan.name}</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-neutral-500">Status</dt>
                <dd>
                  <Badge tone={a.blocked ? "red" : a.state === "grace" || a.state === "trial" ? "amber" : "green"}>{a.state}</Badge>
                </dd>
              </div>
              {a.endsAt && (
                <div className="flex justify-between">
                  <dt className="text-neutral-500">{a.state === "trial" ? "Trial ends" : a.state === "expired" ? "Ended" : "Paid until"}</dt>
                  <dd>{date(a.endsAt)}</dd>
                </div>
              )}
              <div className="flex justify-between">
                <dt className="text-neutral-500">Price</dt>
                <dd>{plan.priceThebe ? `${formatPula(plan.priceThebe)} / month` : "Free"}</dd>
              </div>
            </dl>
          </Card>
          <Card className="lg:col-span-2">
            <h2 className="mb-3 font-semibold">Usage</h2>
            <div className="grid gap-3 sm:grid-cols-2">
              <Meter label="People" used={usage.staff} max={plan.maxStaff} />
              <Meter label="Branches" used={usage.branches} max={plan.maxBranches} />
              <Meter label="Products" used={usage.products} max={plan.maxProducts} />
              <Meter label="AI messages this month" used={usage.aiCalls} max={plan.aiCalls} />
              <Meter label="WhatsApp messages sent this month" used={messages.used} max={plan.messageAllowance} />
            </div>
            {messages.level === "over" && (
              <p className="mt-3 rounded-md bg-red-50 px-3 py-2 text-sm text-red-900 dark:bg-red-950 dark:text-red-200">
                This month&apos;s WhatsApp messages are used up, so promotions are paused until next month. Replies, order updates and reminders keep working.
              </p>
            )}
            <p className="mt-3 text-xs text-neutral-500">
              WhatsApp this month: {usage.messagesIn.toLocaleString("en-BW")} received, {messages.used.toLocaleString("en-BW")} sent
              {usage.socialIn + usage.socialOut > 0 && <> · Facebook &amp; Instagram: {(usage.socialIn + usage.socialOut).toLocaleString("en-BW")} messages (not counted)</>}. When the
              AI allowance runs out the bot still understands simple commands (e.g. &quot;stock cement&quot;, &quot;sales today&quot;). When the WhatsApp allowance runs out only
              promotions stop.
            </p>
          </Card>
          <Card className="lg:col-span-3">
            <h2 className="font-semibold">Meta&apos;s WhatsApp charges this month (estimate)</h2>
            <p className="mt-1 text-sm text-neutral-500">
              Meta charges per message sent, on top of your Morekisi plan. If the WhatsApp account is in your own name, Meta bills you directly; if it runs on the
              Morekisi account, this is included. Prices for {pricing.market}; the first {pricing.freeService.toLocaleString("en-BW")} replies in open chats each month are free.
            </p>
            <div className="mt-3 overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="text-left text-neutral-500">
                  <tr>
                    <th className="py-1 font-medium">Messages</th>
                    <th className="py-1 text-right font-medium">Sent</th>
                    <th className="py-1 text-right font-medium">Charged</th>
                    <th className="py-1 text-right font-medium">Estimate</th>
                  </tr>
                </thead>
                <tbody className="tabular-nums">
                  {cost.lines.map((l) => (
                    <tr key={l.label} className="border-t border-neutral-100 dark:border-neutral-800">
                      <td className="py-1.5">{l.label}</td>
                      <td className="py-1.5 text-right">{l.count.toLocaleString("en-BW")}</td>
                      <td className="py-1.5 text-right">{l.billable.toLocaleString("en-BW")}</td>
                      <td className="py-1.5 text-right">{formatPula(Math.round(l.usd * pricing.usdToBwp * 100))}</td>
                    </tr>
                  ))}
                  <tr className="border-t border-neutral-200 font-semibold dark:border-neutral-700">
                    <td className="py-1.5" colSpan={3}>
                      Total
                    </td>
                    <td className="py-1.5 text-right">
                      {formatPula(cost.thebe)} <span className="font-normal text-neutral-500">(${cost.usd.toFixed(2)})</span>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
            <p className="mt-2 text-xs text-neutral-500">An estimate from Morekisi&apos;s count; Meta&apos;s invoice is what counts. Promotions cost the most per message.</p>
          </Card>
        </div>

        <section>
          <h2 className="mb-3 font-semibold">{plan.code === "trial" ? "Choose a plan" : "Plans"}</h2>
          <PlanCards
            plans={choosable}
            current={current.plan}
            action={
              isOwner
                ? (p: Plan) =>
                    p.code === current.plan ? null : (
                      <form action={choosePlan}>
                        <input type="hidden" name="plan" value={p.code} />
                        <button className={`${buttonClass(plan.code === "trial" ? "primary" : "secondary")} w-full`}>
                          {plan.code === "trial" ? `Choose ${p.name}` : `Switch to ${p.name}`}
                        </button>
                      </form>
                    )
                : undefined
            }
          />
        </section>

        {isOwner && plan.code !== "trial" && orangeMoneySettings().platform && (
          <Card>
            <h2 className="font-semibold">Pay now with Orange Money</h2>
            <p className="mt-1 text-sm text-neutral-500">Your subscription switches on as soon as Orange confirms the payment.</p>
            <form action={payWithOrangeMoney} className="mt-3 flex flex-wrap gap-2">
              {[1, 3, 6, 12].map((m) => (
                <button key={m} name="months" value={m} className="rounded-lg bg-orange-500 px-4 py-2 text-sm font-medium text-white hover:bg-orange-600">
                  {m} month{m === 1 ? "" : "s"} · {formatPula(plan.priceThebe * m)}
                </button>
              ))}
            </form>
          </Card>
        )}
        {isOwner && plan.code !== "trial" && (
          <div className="grid gap-6 lg:grid-cols-2">
            <Card>
              <h2 className="mb-2 font-semibold">How to pay</h2>
              <p className="mb-2 text-sm text-neutral-600 dark:text-neutral-400">
                Pay {formatPula(plan.priceThebe)} per month ({plan.name}). Use <strong>{current.businessName}</strong> as the reference.
              </p>
              <pre className="whitespace-pre-wrap rounded-lg bg-neutral-100 p-3 font-sans text-sm dark:bg-neutral-800">{billingDetails()}</pre>
            </Card>
            <Card>
              <h2 className="mb-2 font-semibold">I&apos;ve paid</h2>
              <p className="mb-3 text-sm text-neutral-500">Tell us about your payment and we&apos;ll switch your subscription on once it arrives.</p>
              <form action={claimPayment} className="space-y-3">
                <Field label="Amount paid (P)">
                  <Input name="amount" inputMode="decimal" defaultValue={(plan.priceThebe / 100).toFixed(2)} required />
                </Field>
                <Field label="Payment reference">
                  <Input name="reference" placeholder="Orange Money / bank reference" required />
                </Field>
                <button className={buttonClass()}>Send</button>
              </form>
            </Card>
          </div>
        )}

        {(events ?? []).length > 0 && (
          <Card>
            <h2 className="mb-3 font-semibold">History</h2>
            <table className="w-full text-sm">
              <tbody>
                {(events ?? []).map((e) => (
                  <tr key={e.id} className="border-t border-neutral-100 dark:border-neutral-800">
                    <td className="py-2 pr-3 text-neutral-500">{date(e.created_at)}</td>
                    <td className="py-2 pr-3">{EVENT_LABEL[e.kind] ?? e.kind}</td>
                    <td className="py-2 pr-3">
                      {e.amount ? formatPula(e.amount) : ""}
                      {e.months ? ` · ${e.months} month${e.months > 1 ? "s" : ""}` : ""}
                    </td>
                    <td className="py-2 text-neutral-500">{e.detail}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
        )}
      </main>
    </div>
  );
}
