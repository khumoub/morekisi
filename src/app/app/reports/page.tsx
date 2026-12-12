import Link from "next/link";
import { requireRole } from "@/lib/auth/session";
import { adminClient } from "@/lib/db/server";
import { methodName } from "@/lib/countries";
import { netProfit } from "@/lib/expenses";
import { formatMoney } from "@/lib/money";
import type { Currency } from "@/lib/countries";
import { PERIOD_LABEL, periodRange, type Period } from "@/lib/periods";
import { debtorAgeing, periodReport } from "@/lib/reports/data";
import { localDate } from "@/lib/office/flows";
import { summarisePayables, toOpenBill } from "@/lib/payables";
import { buttonClass, Card, Notice, PageHeader } from "@/components/ui";
import { sendSummaryNow } from "./actions";

export const metadata = { title: "Reports · Morekisi" };

const PERIODS: Period[] = ["today", "yesterday", "this_week", "last_week", "this_month", "last_month"];

function Stat({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <Card>
      <p className="text-sm text-neutral-500">{label}</p>
      <p className="mt-1 text-2xl font-semibold tabular-nums">{value}</p>
      {note && <p className="text-xs text-neutral-500">{note}</p>}
    </Card>
  );
}

/** One series (sales per day): no legend; the title names it. Hover shows the exact value; the table below has every number. */
function SalesByDay({ days, cur }: { days: { date: string; revenue: number; count: number }[]; cur: Currency }) {
  const max = Math.max(...days.map((d) => d.revenue), 1);
  const label = (iso: string) => new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
  return (
    <div>
      <div className="flex h-44 items-end gap-[2px] border-b border-neutral-200 dark:border-neutral-700" role="img" aria-label="Sales per day">
        {days.map((d) => (
          <div key={d.date} className="group relative flex h-full flex-1 items-end">
            <div
              className="w-full rounded-t-[4px] bg-[#257de0] dark:bg-[#338ced]"
              style={{ height: `${d.revenue ? Math.max((d.revenue / max) * 100, 1.5) : 0}%` }}
            />
            <div className="pointer-events-none absolute bottom-full left-1/2 z-10 mb-1 hidden -translate-x-1/2 whitespace-nowrap rounded-md bg-neutral-900 px-2 py-1 text-xs text-white group-hover:block dark:bg-neutral-100 dark:text-neutral-900">
              {label(d.date)}: {formatMoney(d.revenue, cur)} · {d.count} invoice{d.count === 1 ? "" : "s"}
            </div>
          </div>
        ))}
      </div>
      <div className="mt-1 flex justify-between text-xs text-neutral-500">
        <span>{label(days[0].date)}</span>
        <span>{label(days.at(-1)!.date)}</span>
      </div>
      <details className="mt-3 text-sm">
        <summary className="cursor-pointer text-neutral-500">Show as table</summary>
        <table className="mt-2 w-full">
          <tbody className="divide-y divide-neutral-100 dark:divide-neutral-800">
            {days.map((d) => (
              <tr key={d.date}>
                <td className="py-1">{label(d.date)}</td>
                <td className="py-1 text-right tabular-nums">{formatMoney(d.revenue, cur)}</td>
                <td className="py-1 text-right text-neutral-500">{d.count}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </div>
  );
}

function Rows({ rows }: { rows: { label: string; value: string; sub?: string }[] }) {
  if (rows.length === 0) return <p className="text-sm text-neutral-500">Nothing in this period.</p>;
  return (
    <ul className="divide-y divide-neutral-100 text-sm dark:divide-neutral-800">
      {rows.map((r) => (
        <li key={r.label} className="flex justify-between gap-3 py-2">
          <span>{r.label}</span>
          <span className="text-right tabular-nums">
            {r.value}
            {r.sub && <span className="block text-xs text-neutral-500">{r.sub}</span>}
          </span>
        </li>
      ))}
    </ul>
  );
}

export default async function ReportsPage({ searchParams }: { searchParams: Promise<{ period?: string; sent?: string }> }) {
  const { current } = await requireRole("manager");
  const cur = current.currency;
  const { period: raw, sent } = await searchParams;
  const period: Period = PERIODS.includes(raw as Period) ? (raw as Period) : "this_month";
  const { data: b } = await adminClient().from("businesses").select("timezone, vat_registered").eq("id", current.businessId).single();
  const tz = b?.timezone ?? current.timezone;
  const { from, to } = periodRange(period, new Date(), tz);
  const [r, ageing, bills] = await Promise.all([
    periodReport(current.businessId, from, to, tz),
    debtorAgeing(current.businessId, new Date()),
    adminClient().from("supplier_bill_balances").select("id, supplier_id, supplier_name, bill_no, bill_date, due_date, amount, outstanding").eq("business_id", current.businessId).gt("outstanding", 0).limit(5000),
  ]);
  const payables = summarisePayables((bills.data ?? []).map(toOpenBill), localDate(new Date(), tz));
  const margin = r.sales.revenue - r.sales.vat > 0 ? Math.round((r.sales.grossProfit / (r.sales.revenue - r.sales.vat)) * 100) : 0;

  return (
    <>
      <PageHeader
        title="Reports"
        description={`${PERIOD_LABEL[period]} at ${current.businessName}`}
        actions={
          <div className="flex flex-wrap gap-2">
          <Link href={`/app/reports/staff?period=${period}`} className={buttonClass("secondary")}>
            Staff hours &amp; commission
          </Link>
          <Link href="/app/reports/export" className={buttonClass("secondary")}>
            Accounting export
          </Link>
          {current.role === "owner" && (
            <Link href="/app/reports/lender" className={buttonClass("secondary")}>
              Report for a loan
            </Link>
          )}
          <form action={sendSummaryNow}>
            <button className={buttonClass("secondary")}>Send today&apos;s summary to owners</button>
          </form>
          </div>
        }
      />
      {sent !== undefined && (
        <div className="mb-4">
          <Notice tone={Number(sent) > 0 ? "success" : "error"}>
            {Number(sent) > 0 ? `Evening summary sent on WhatsApp to ${sent} owner${sent === "1" ? "" : "s"}.` : "No owner could be reached on WhatsApp."}
          </Notice>
        </div>
      )}

      <div className="mb-6 flex flex-wrap gap-1">
        {PERIODS.map((p) => (
          <Link
            key={p}
            href={`/app/reports?period=${p}`}
            className={`rounded-lg px-3 py-1.5 text-sm ${p === period ? "bg-emerald-700 text-white" : "bg-white text-neutral-700 ring-1 ring-neutral-200 hover:bg-neutral-50 dark:bg-neutral-900 dark:text-neutral-300 dark:ring-neutral-800"}`}
          >
            {PERIOD_LABEL[p]}
          </Link>
        ))}
      </div>

      <div className="mb-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <Stat label="Sales" value={formatMoney(r.sales.revenue, cur)} note={`${r.sales.count} invoice${r.sales.count === 1 ? "" : "s"} · average ${formatMoney(r.sales.count ? Math.round((r.sales.revenue + r.returns.total) / r.sales.count) : 0, cur)}${r.returns.count ? ` · after ${formatMoney(r.returns.total, cur)} returns` : ""}`} />
        <Stat label="Gross profit" value={formatMoney(r.sales.grossProfit, cur)} note={`${margin}% margin on sales excl. VAT${r.discounts.amount > 0 ? ` · ${formatMoney(r.discounts.amount, cur)} given in discounts` : ""}`} />
        <Stat label="Sold on credit" value={formatMoney(r.sales.credit, cur)} note={`Payments received: ${formatMoney(r.paymentsReceived, cur)}`} />
        <Stat label="Expenses" value={formatMoney(r.expenses.total, cur)} note={r.expenses.vat ? `incl. VAT ${formatMoney(r.expenses.vat, cur)}` : "Fuel, rent, wages…"} />
        <Stat label="Net profit" value={formatMoney(netProfit(r.sales.grossProfit, r.expenses, !!b?.vat_registered), cur)} note="Gross profit minus expenses" />
        <Stat label={b?.vat_registered ? "VAT collected" : "VAT"} value={formatMoney(r.sales.vat, cur)} note={b?.vat_registered ? "Included in sales" : "Not VAT registered"} />
      </div>

      <div className="grid gap-6 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <h2 className="mb-4 font-semibold">Sales per day</h2>
          <SalesByDay cur={cur} days={r.byDay} />
        </Card>
        <Card>
          <h2 className="mb-3 font-semibold">Best sellers</h2>
          <Rows rows={r.topProducts.map((t) => ({ label: t.name, value: formatMoney(t.revenue, cur), sub: `${t.qty} sold` }))} />
        </Card>
        <Card>
          <h2 className="mb-3 font-semibold">How customers paid</h2>
          <Rows rows={r.byMethod.map((m) => ({ label: methodName(m.method, current.country), value: formatMoney(m.revenue, cur), sub: `${m.count} invoice${m.count === 1 ? "" : "s"}` }))} />
        </Card>
        <Card>
          <h2 className="mb-3 font-semibold">Sales by staff</h2>
          <Rows rows={r.byStaff.map((s) => ({ label: s.name, value: formatMoney(s.revenue, cur), sub: `${s.count} invoice${s.count === 1 ? "" : "s"}` }))} />
        </Card>
        <Card>
          <h2 className="mb-3 font-semibold">Cash-ups</h2>
          {r.cashUps.length === 0 ? (
            <p className="text-sm text-neutral-500">No cash-ups in this period. Staff send “cash up: cash …, card …, orange money …” on WhatsApp.</p>
          ) : (
            <Rows
              rows={r.cashUps.map((c) => ({
                label: `${c.date}${c.by ? ` · ${c.by}` : ""}`,
                value: c.difference === 0 ? "✅ balanced" : c.difference < 0 ? `⚠️ ${formatMoney(-c.difference, cur)} short` : `⬆️ ${formatMoney(c.difference, cur)} over`,
                sub: `${formatMoney(c.declared, cur)} declared / ${formatMoney(c.expected, cur)} expected`,
              }))}
            />
          )}
        </Card>
        <Card className="lg:col-span-3">
          <div className="mb-3 flex items-baseline justify-between">
            <h2 className="font-semibold">Money owed to you (debtor ageing)</h2>
            <span className="text-sm text-neutral-500">Total {formatMoney(ageing.total, cur)}</span>
          </div>
          <div className="mb-4 grid gap-3 sm:grid-cols-4">
            {ageing.buckets.map((bk, i) => (
              <div key={bk.label} className={`rounded-lg p-3 ${i >= 2 && bk.amount > 0 ? "bg-amber-50 dark:bg-amber-950" : "bg-neutral-50 dark:bg-neutral-800"}`}>
                <p className="text-xs text-neutral-500">{bk.label}</p>
                <p className="text-lg font-semibold tabular-nums">{formatMoney(bk.amount, cur)}</p>
              </div>
            ))}
          </div>
          <Rows
            rows={ageing.customers.map((c) => ({ label: c.name, value: formatMoney(c.owed, cur), sub: `oldest unpaid: ${c.oldestDays} day${c.oldestDays === 1 ? "" : "s"}` }))}
          />
        </Card>
        <Card className="lg:col-span-3">
          <div className="mb-3 flex items-baseline justify-between">
            <h2 className="font-semibold">Money you owe suppliers</h2>
            <Link href="/app/payables" className="text-sm underline">
              Bills to pay
            </Link>
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            {(
              [
                ["Total owed", payables.owed, false],
                ["Past the due date", payables.overdue, payables.overdue > 0],
                ["Due in the next 7 days", payables.dueSoon, false],
              ] as const
            ).map(([label, amount, warn]) => (
              <div key={label} className={`rounded-lg p-3 ${warn ? "bg-amber-50 dark:bg-amber-950" : "bg-neutral-50 dark:bg-neutral-800"}`}>
                <p className="text-xs text-neutral-500">{label}</p>
                <p className="text-lg font-semibold tabular-nums">{formatMoney(amount, cur)}</p>
              </div>
            ))}
          </div>
        </Card>
      </div>
    </>
  );
}
