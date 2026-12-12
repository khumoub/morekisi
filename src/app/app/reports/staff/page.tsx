import Link from "next/link";
import { hasRole, requireRole } from "@/lib/auth/session";
import { adminClient } from "@/lib/db/server";
import { formatMoney } from "@/lib/money";
import { commission, duration, timeOfDay } from "@/lib/office/staff-time";
import { PERIOD_LABEL, periodRange, type Period } from "@/lib/periods";
import { buttonClass, Card, Input, Notice, PageHeader } from "@/components/ui";
import { clockOutFor, setCommission } from "./actions";

export const metadata = { title: "Staff · Reports · Morekisi" };

const PERIODS: Period[] = ["today", "yesterday", "this_week", "last_week", "this_month", "last_month"];

export default async function StaffReportPage({ searchParams }: { searchParams: Promise<{ period?: string; done?: string }> }) {
  const { current } = await requireRole("manager");
  const cur = current.currency;
  const { period: raw, done } = await searchParams;
  const period: Period = PERIODS.includes(raw as Period) ? (raw as Period) : "this_month";
  const db = adminClient();
  const { data: b } = await db.from("businesses").select("timezone").eq("id", current.businessId).single();
  const tz = b?.timezone ?? current.timezone;
  const now = new Date();
  const { from, to } = periodRange(period, now, tz);

  const [{ data: people }, { data: shifts }, { data: open }, { data: sales }] = await Promise.all([
    db.from("business_users").select("id, name, role, commission_bp").eq("business_id", current.businessId).eq("active", true).order("name"),
    db.from("shifts").select("user_id, clock_in, clock_out").eq("business_id", current.businessId).gte("clock_in", from.toISOString()).lt("clock_in", to.toISOString()),
    db.from("shifts").select("user_id, clock_in").eq("business_id", current.businessId).is("clock_out", null),
    db.from("sales").select("created_by, total, subtotal_excl, kind").eq("business_id", current.businessId).eq("status", "completed").gte("created_at", from.toISOString()).lt("created_at", to.toISOString()).limit(20000),
  ]);

  const rows = (people ?? []).map((p) => {
    const mine = (shifts ?? []).filter((s) => s.user_id === p.id);
    const ms = mine.reduce((t, s) => t + (new Date(s.clock_out ?? now).getTime() - new Date(s.clock_in).getTime()), 0);
    const days = new Set(mine.map((s) => new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(new Date(s.clock_in)))).size;
    const sold = (sales ?? []).filter((s) => s.created_by === p.id);
    const excl = sold.reduce((t, s) => t + Number(s.subtotal_excl), 0);
    return {
      ...p,
      days,
      ms,
      count: sold.filter((s) => s.kind !== "credit_note").length,
      total: sold.reduce((t, s) => t + Number(s.total), 0),
      excl,
      commission: commission(excl, p.commission_bp),
      openSince: (open ?? []).find((s) => s.user_id === p.id)?.clock_in ?? null,
    };
  });
  const isOwner = hasRole(current.role, "owner");
  const working = rows.filter((r) => r.openSince);

  return (
    <>
      <PageHeader
        title="Staff"
        description={`${PERIOD_LABEL[period]}: hours worked, sales and commission. Staff clock in and out on WhatsApp by sending “in” and “out”.`}
        actions={
          <Link href="/app/reports" className={buttonClass("secondary")}>
            ← Reports
          </Link>
        }
      />
      {done && (
        <div className="mb-4">
          <Notice tone={done.includes("⚠️") ? "error" : "success"}>{done}</Notice>
        </div>
      )}
      <div className="mb-6 flex flex-wrap gap-1">
        {PERIODS.map((p) => (
          <Link
            key={p}
            href={`/app/reports/staff?period=${p}`}
            className={`rounded-lg px-3 py-1.5 text-sm ${p === period ? "bg-emerald-700 text-white" : "bg-white text-neutral-700 ring-1 ring-neutral-200 hover:bg-neutral-50 dark:bg-neutral-900 dark:text-neutral-300 dark:ring-neutral-800"}`}
          >
            {PERIOD_LABEL[p]}
          </Link>
        ))}
      </div>

      <Card className="mb-6">
        <h2 className="mb-2 font-semibold">At work now</h2>
        {working.length === 0 ? (
          <p className="text-sm text-neutral-500">Nobody is clocked in.</p>
        ) : (
          <ul className="space-y-2">
            {working.map((w) => (
              <li key={w.id} className="flex flex-wrap items-center justify-between gap-2 text-sm">
                <span>
                  🟢 <strong>{w.name}</strong> since {timeOfDay(new Date(w.openSince!), tz)} ({duration(now.getTime() - new Date(w.openSince!).getTime())})
                </span>
                <form action={clockOutFor}>
                  <input type="hidden" name="id" value={w.id} />
                  <button className={buttonClass("secondary")}>Clock out (forgot)</button>
                </form>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card className="overflow-x-auto p-0">
        <table className="w-full text-sm">
          <thead className="text-left text-neutral-500">
            <tr className="border-b border-neutral-200 dark:border-neutral-800">
              <th className="p-3 font-medium">Name</th>
              <th className="p-3 text-right font-medium">Days</th>
              <th className="p-3 text-right font-medium">Hours</th>
              <th className="p-3 text-right font-medium">Sales</th>
              <th className="p-3 text-right font-medium">Excl. VAT</th>
              <th className="p-3 font-medium">Commission rate</th>
              <th className="p-3 text-right font-medium">Commission</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} className="border-b border-neutral-100 last:border-0 dark:border-neutral-800">
                <td className="p-3">
                  {r.name} <span className="text-xs text-neutral-500">{r.role}</span>
                </td>
                <td className="p-3 text-right tabular-nums">{r.days}</td>
                <td className="p-3 text-right tabular-nums">{r.ms ? duration(r.ms) : "—"}</td>
                <td className="p-3 text-right tabular-nums">
                  {formatMoney(r.total, cur)} <span className="text-xs text-neutral-500">({r.count})</span>
                </td>
                <td className="p-3 text-right tabular-nums">{formatMoney(r.excl, cur)}</td>
                <td className="p-3">
                  {isOwner ? (
                    <form action={setCommission} className="flex items-center gap-1">
                      <input type="hidden" name="id" value={r.id} />
                      <div className="w-20">
                        <Input name="pct" inputMode="decimal" defaultValue={String(r.commission_bp / 100)} aria-label={`Commission % for ${r.name}`} />
                      </div>
                      <span>%</span>
                      <button className="text-emerald-700 underline">Save</button>
                    </form>
                  ) : (
                    `${r.commission_bp / 100}%`
                  )}
                </td>
                <td className="p-3 text-right tabular-nums">{formatMoney(r.commission, cur)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
      <p className="mt-2 text-xs text-neutral-500">Commission is on completed sales each person recorded, excluding VAT. Voided sales don&apos;t count.</p>
    </>
  );
}
