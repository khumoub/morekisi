import Link from "next/link";
import { notFound } from "next/navigation";
import { adminClient } from "@/lib/db/server";
import { accessFor, type SubscriptionStatus } from "@/lib/billing/access";
import { getMetaPricing, getPlans, getUsage } from "@/lib/billing/data";
import { estimateMetaCost, sentTotal } from "@/lib/billing/messages";
import { formatPula } from "@/lib/money";
import { Badge, buttonClass, Card, Field, Input, Notice, PageHeader, Select } from "@/components/ui";
import { adminExtendTrial, adminRecordPayment, adminSetPlan, adminSetStatus } from "../actions";

const date = (d: string | Date) => new Date(d).toLocaleString("en-BW", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });

export default async function AdminShop({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ done?: string }> }) {
  const { id } = await params;
  const { done } = await searchParams;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const db = adminClient();
  const { data: shop } = await db
    .from("businesses")
    .select("id, name, slug, phone, email, plan, status, trial_ends_at, paid_until, suspended_reason, created_at")
    .eq("id", id)
    .maybeSingle();
  if (!shop) notFound();
  const [plans, usage, pricing, { data: people }, { data: number }, { data: events }] = await Promise.all([
    getPlans(db),
    getUsage(db, id),
    getMetaPricing(db),
    db.from("business_users").select("id, name, phone, role, active").eq("business_id", id).order("role").order("name"),
    db.from("wa_accounts").select("display_phone, phone_number_id").eq("business_id", id).eq("active", true).maybeSingle(),
    db.from("billing_events").select("id, kind, amount, months, detail, by_label, created_at").eq("business_id", id).order("created_at", { ascending: false }).limit(50),
  ]);
  const access = accessFor({ plan: shop.plan, status: shop.status as SubscriptionStatus, trialEndsAt: shop.trial_ends_at, paidUntil: shop.paid_until });
  const plan = plans.find((p) => p.code === shop.plan)!;
  const hidden = <input type="hidden" name="business_id" value={id} />;

  return (
    <>
      <p className="mb-2 text-sm">
        <Link href="/admin" className="text-neutral-500 underline">
          ← All shops
        </Link>
      </p>
      <PageHeader title={shop.name} description={`/s/${shop.slug} · joined ${date(shop.created_at)}`} />
      {done && (
        <div className="mb-6">
          <Notice tone={done.startsWith("⚠️") ? "error" : "success"}>{done}</Notice>
        </div>
      )}
      <div className="grid gap-6 lg:grid-cols-3">
        <Card>
          <h2 className="mb-2 font-semibold">Subscription</h2>
          <dl className="space-y-1 text-sm">
            <div className="flex justify-between">
              <dt className="text-neutral-500">Plan</dt>
              <dd>{plan.name}</dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-neutral-500">Status</dt>
              <dd>
                <Badge tone={access.blocked ? "red" : access.state === "active" ? "green" : "amber"}>{access.state}</Badge>
              </dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-neutral-500">Trial ends</dt>
              <dd>{date(shop.trial_ends_at)}</dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-neutral-500">Paid until</dt>
              <dd>{shop.paid_until ? date(shop.paid_until) : "—"}</dd>
            </div>
            {shop.suspended_reason && (
              <div className="flex justify-between">
                <dt className="text-neutral-500">Reason</dt>
                <dd>{shop.suspended_reason}</dd>
              </div>
            )}
          </dl>
        </Card>
        <Card>
          <h2 className="mb-2 font-semibold">Usage</h2>
          <dl className="space-y-1 text-sm">
            {[
              ["People", usage.staff, plan.maxStaff],
              ["Branches", usage.branches, plan.maxBranches],
              ["Products", usage.products, plan.maxProducts],
              ["AI this month", usage.aiCalls, plan.aiCalls],
              ["WhatsApp sent this month", sentTotal(usage.sent), plan.messageAllowance],
              ["WhatsApp received", usage.messagesIn, null],
              ["  promotions / updates / replies", `${usage.sent.marketing} / ${usage.sent.utility} / ${usage.sent.service}`, null],
              ["Meta charges (est.)", formatPula(estimateMetaCost(usage.sent, pricing).thebe), null],
            ].map(([label, used, max]) => (
              <div key={String(label)} className="flex justify-between">
                <dt className="text-neutral-500">{label}</dt>
                <dd className="tabular-nums">
                  {used}
                  {max !== null && ` / ${max}`}
                </dd>
              </div>
            ))}
          </dl>
        </Card>
        <Card>
          <h2 className="mb-2 font-semibold">Contact</h2>
          <ul className="space-y-1 text-sm">
            {(people ?? [])
              .filter((p) => p.role === "owner")
              .map((p) => (
                <li key={p.id}>
                  {p.name} (owner) · {p.phone}
                </li>
              ))}
            {shop.phone && <li>Shop: {shop.phone}</li>}
            {shop.email && <li>{shop.email}</li>}
            <li>WhatsApp: {number ? `${number.display_phone}` : "not connected"}</li>
            <li className="text-neutral-500">{(people ?? []).filter((p) => p.active).length} active people</li>
          </ul>
        </Card>
      </div>

      <div className="mt-6 grid gap-6 lg:grid-cols-2">
        <Card>
          <h2 className="mb-3 font-semibold">Record a payment</h2>
          <form action={adminRecordPayment} className="grid gap-3 sm:grid-cols-3">
            {hidden}
            <Field label="Amount (P)">
              <Input name="amount" inputMode="decimal" defaultValue={(plan.priceThebe / 100).toFixed(2)} required />
            </Field>
            <Field label="Months">
              <Input name="months" type="number" min={1} max={24} defaultValue={1} required />
            </Field>
            <Field label="Reference">
              <Input name="reference" placeholder="OM 12345" />
            </Field>
            <div className="sm:col-span-3">
              <button className={buttonClass()}>Record payment</button>
            </div>
          </form>
        </Card>
        <Card>
          <h2 className="mb-3 font-semibold">Plan & trial</h2>
          <form action={adminSetPlan} className="mb-4 flex items-end gap-2">
            {hidden}
            <div className="flex-1">
              <Field label="Plan">
                <Select name="plan" defaultValue={shop.plan}>
                  {plans.map((p) => (
                    <option key={p.code} value={p.code}>
                      {p.name} ({formatPula(p.priceThebe)})
                    </option>
                  ))}
                </Select>
              </Field>
            </div>
            <button className={buttonClass("secondary")}>Change plan</button>
          </form>
          {shop.status === "trial" && (
            <form action={adminExtendTrial} className="flex items-end gap-2">
              {hidden}
              <div className="w-28">
                <Field label="Extra days">
                  <Input name="days" type="number" min={1} max={90} defaultValue={7} />
                </Field>
              </div>
              <button className={buttonClass("secondary")}>Extend trial</button>
            </form>
          )}
        </Card>
        <Card className="lg:col-span-2">
          <h2 className="mb-3 font-semibold">Suspend or reactivate</h2>
          {shop.status === "suspended" || shop.status === "cancelled" ? (
            <form action={adminSetStatus} className="flex items-end gap-2">
              {hidden}
              <input type="hidden" name="action" value="reactivate" />
              <button className={buttonClass()}>Reactivate</button>
            </form>
          ) : (
            <form action={adminSetStatus} className="flex flex-wrap items-end gap-2">
              {hidden}
              <div className="min-w-64 flex-1">
                <Field label="Reason (shown to the shop)">
                  <Input name="reason" placeholder="e.g. breach of terms" />
                </Field>
              </div>
              <button name="action" value="suspend" className={buttonClass("danger")}>
                Suspend
              </button>
              <button name="action" value="cancel" className={buttonClass("danger")}>
                Cancel subscription
              </button>
            </form>
          )}
          <p className="mt-2 text-xs text-neutral-500">A paused shop keeps all its data; its dashboard shows only the billing page and its WhatsApp bot stops answering.</p>
        </Card>
      </div>

      <Card className="mt-6">
        <h2 className="mb-3 font-semibold">History</h2>
        <table className="w-full text-sm">
          <tbody>
            {(events ?? []).map((e) => (
              <tr key={e.id} className="border-t border-neutral-100 dark:border-neutral-800">
                <td className="py-2 pr-3 text-neutral-500">{date(e.created_at)}</td>
                <td className="py-2 pr-3">{e.kind.replace("_", " ")}</td>
                <td className="py-2 pr-3">
                  {e.amount ? formatPula(e.amount) : ""}
                  {e.months ? ` · ${e.months} mo` : ""}
                </td>
                <td className="py-2 pr-3">{e.detail}</td>
                <td className="py-2 text-neutral-500">{e.by_label}</td>
              </tr>
            ))}
            {(events ?? []).length === 0 && (
              <tr>
                <td className="py-2 text-neutral-500">Nothing yet.</td>
              </tr>
            )}
          </tbody>
        </table>
      </Card>
    </>
  );
}
