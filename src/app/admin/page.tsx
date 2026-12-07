import Link from "next/link";
import { adminClient } from "@/lib/db/server";
import { accessFor, type AccessState, type SubscriptionStatus } from "@/lib/billing/access";
import { getPlans } from "@/lib/billing/data";
import { usageMonth } from "@/lib/billing/usage";
import { formatPula } from "@/lib/money";
import { Badge, Card, Input, PageHeader, Select } from "@/components/ui";

const STATE_TONE: Record<AccessState, "green" | "amber" | "red" | "neutral"> = {
  active: "green",
  trial: "amber",
  grace: "amber",
  expired: "red",
  suspended: "red",
  cancelled: "neutral",
};
const date = (d: string | Date) => new Date(d).toLocaleDateString("en-BW", { day: "numeric", month: "short", year: "numeric" });

export default async function AdminHome({ searchParams }: { searchParams: Promise<{ q?: string; state?: string }> }) {
  const { q = "", state = "" } = await searchParams;
  const db = adminClient();
  const [plans, { data: shops, error }, { data: owners }, { data: numbers }, { data: usage }, { data: claims }] = await Promise.all([
    getPlans(db),
    db.from("businesses").select("id, name, slug, plan, status, trial_ends_at, paid_until, created_at").order("created_at", { ascending: false }).limit(1000),
    db.from("business_users").select("business_id, name, phone").eq("role", "owner").eq("active", true),
    db.from("wa_accounts").select("business_id, display_phone").eq("active", true),
    db.from("usage_monthly").select("business_id, messages_in, messages_out, ai_calls").eq("month", usageMonth()),
    db.from("billing_events").select("business_id, kind, created_at").in("kind", ["payment_claimed", "payment"]).order("created_at", { ascending: false }).limit(2000),
  ]);
  if (error) throw new Error(error.message);
  const price = new Map(plans.map((p) => [p.code, p]));
  const ownerOf = new Map((owners ?? []).map((o) => [o.business_id, o]));
  const numberOf = new Map((numbers ?? []).map((n) => [n.business_id, n.display_phone]));
  const usageOf = new Map((usage ?? []).map((u) => [u.business_id, u]));
  // A claim is open when it's newer than the shop's last recorded payment
  const lastClaim = new Map<string, string>();
  const lastPayment = new Map<string, string>();
  for (const e of claims ?? []) {
    const m = e.kind === "payment" ? lastPayment : lastClaim;
    if (!m.has(e.business_id)) m.set(e.business_id, e.created_at);
  }
  const claimOpen = (id: string) => lastClaim.has(id) && (!lastPayment.has(id) || lastClaim.get(id)! > lastPayment.get(id)!);

  const rows = (shops ?? []).map((s) => ({
    ...s,
    access: accessFor({ plan: s.plan, status: s.status as SubscriptionStatus, trialEndsAt: s.trial_ends_at, paidUntil: s.paid_until }),
    owner: ownerOf.get(s.id),
    number: numberOf.get(s.id),
    usage: usageOf.get(s.id),
    claim: claimOpen(s.id),
  }));
  const count = (st: AccessState) => rows.filter((r) => r.access.state === st).length;
  const paying = rows.filter((r) => (r.access.state === "active" || r.access.state === "grace") && (price.get(r.plan)?.priceThebe ?? 0) > 0);
  const mrr = paying.reduce((sum, r) => sum + (price.get(r.plan)?.priceThebe ?? 0), 0);

  const needle = q.trim().toLowerCase();
  const shown = rows.filter(
    (r) =>
      (!state || (state === "claims" ? r.claim : r.access.state === state)) &&
      (!needle || r.name.toLowerCase().includes(needle) || r.slug?.includes(needle) || r.owner?.phone?.includes(needle) || r.owner?.name.toLowerCase().includes(needle)),
  );

  const stats = [
    { label: "Shops", value: rows.length },
    { label: "On trial", value: count("trial") },
    { label: "Paying", value: paying.length },
    { label: "Paused", value: count("expired") + count("suspended") },
    { label: "Monthly revenue", value: formatPula(mrr) },
    { label: "Payments to confirm", value: rows.filter((r) => r.claim).length },
  ];

  return (
    <>
      <PageHeader title="Shops" description="Every business on Morekisi. Open one to change its plan, record a payment, extend a trial or suspend it." />
      <div className="mb-6 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        {stats.map((s) => (
          <Card key={s.label}>
            <p className="text-xs text-neutral-500">{s.label}</p>
            <p className="mt-1 text-xl font-semibold tabular-nums">{s.value}</p>
          </Card>
        ))}
      </div>
      <form className="mb-4 flex flex-wrap gap-2">
        <div className="w-64">
          <Input name="q" defaultValue={q} placeholder="Shop, owner or phone" aria-label="Search" />
        </div>
        <div className="w-48">
          <Select name="state" defaultValue={state} aria-label="Status">
            <option value="">All statuses</option>
            <option value="claims">Payments to confirm</option>
            {(["trial", "active", "grace", "expired", "suspended", "cancelled"] as const).map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </Select>
        </div>
        <button className="rounded-lg border border-neutral-300 px-4 text-sm dark:border-neutral-700">Filter</button>
      </form>
      <Card className="overflow-x-auto p-0">
        <table className="w-full text-sm">
          <thead className="text-left text-xs uppercase text-neutral-500">
            <tr>
              <th className="px-4 py-2">Shop</th>
              <th className="px-4 py-2">Owner</th>
              <th className="px-4 py-2">Plan</th>
              <th className="px-4 py-2">Status</th>
              <th className="px-4 py-2">WhatsApp</th>
              <th className="px-4 py-2 text-right">Msgs / AI this month</th>
              <th className="px-4 py-2">Joined</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((r) => (
              <tr key={r.id} className="border-t border-neutral-100 dark:border-neutral-800">
                <td className="px-4 py-2">
                  <Link href={`/admin/${r.id}`} className="font-medium text-emerald-700 underline">
                    {r.name}
                  </Link>
                  {r.claim && (
                    <span className="ml-2">
                      <Badge tone="amber">payment reported</Badge>
                    </span>
                  )}
                </td>
                <td className="px-4 py-2">
                  {r.owner?.name}
                  <div className="text-xs text-neutral-500">{r.owner?.phone}</div>
                </td>
                <td className="px-4 py-2">{price.get(r.plan)?.name ?? r.plan}</td>
                <td className="px-4 py-2">
                  <Badge tone={STATE_TONE[r.access.state]}>{r.access.state}</Badge>
                  {r.access.daysLeft !== null && !r.access.blocked && <div className="text-xs text-neutral-500">{r.access.daysLeft} days left</div>}
                </td>
                <td className="px-4 py-2 text-xs">{r.number ?? <span className="text-neutral-400">not connected</span>}</td>
                <td className="px-4 py-2 text-right tabular-nums">
                  {(r.usage?.messages_in ?? 0) + (r.usage?.messages_out ?? 0)} / {r.usage?.ai_calls ?? 0}
                </td>
                <td className="px-4 py-2 text-neutral-500">{date(r.created_at)}</td>
              </tr>
            ))}
            {shown.length === 0 && (
              <tr>
                <td colSpan={7} className="px-4 py-6 text-center text-neutral-500">
                  No shops match.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </Card>
    </>
  );
}
