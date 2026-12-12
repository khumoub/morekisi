import Link from "next/link";
import { requireRole } from "@/lib/auth/session";
import { userClient } from "@/lib/db/user";
import { formatMoney } from "@/lib/money";
import { monthLabel } from "@/lib/reports/lender";
import { lenderReport, verifyUrl } from "@/lib/reports/lender-data";
import { Badge, buttonClass, Card, PageHeader } from "@/components/ui";
import { revokeReport } from "./actions";

export const metadata = { title: "Report for a loan · Morekisi" };

const pct = (n: number | null) => (n === null ? "—" : `${n}%`);

function Stat({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <Card>
      <p className="text-sm text-neutral-500">{label}</p>
      <p className="mt-1 text-xl font-semibold tabular-nums">{value}</p>
      {note && <p className="text-xs text-neutral-500">{note}</p>}
    </Card>
  );
}

export default async function LenderPage({ searchParams }: { searchParams: Promise<{ months?: string }> }) {
  const { current } = await requireRole("owner");
  const cur = current.currency;
  const months = (await searchParams).months === "6" ? 6 : 12;
  const db = await userClient();
  const [report, { data: shared }] = await Promise.all([
    lenderReport(current.businessId, months),
    db.from("business_reports").select("id, code, period_from, period_to, created_at, revoked_at").eq("business_id", current.businessId).order("created_at", { ascending: false }).limit(20),
  ]);
  const x = report.summary;

  return (
    <>
      <PageHeader
        title="Report for a loan"
        description={`A business performance report for a bank, microlender${current.country.code === "BW" ? " or CEDA" : " or development fund"}: your sales, profit, expenses, money in and out, customers, debtors and what you owe suppliers, month by month.`}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {[12, 6].map((m) => (
              <Link key={m} href={`/app/reports/lender?months=${m}`} className={`rounded-full px-3 py-1 text-sm ${m === months ? "bg-emerald-700 text-white" : "bg-neutral-100 dark:bg-neutral-800"}`}>
                Last {m} months
              </Link>
            ))}
            <form action="/app/reports/lender/pdf" method="post">
              <input type="hidden" name="months" value={months} />
              <button className={buttonClass()}>Download PDF</button>
            </form>
          </div>
        }
      />

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Stat label="Average monthly sales" value={x.avgMonthlyRevenue === null ? "—" : formatMoney(x.avgMonthlyRevenue, cur)} note={x.growthPct === null ? "Growth shows after 6 months of records" : `${x.growthPct >= 0 ? "+" : ""}${x.growthPct}% in the last 3 months`} />
        <Stat label="Gross margin" value={pct(x.grossMarginPct)} note={`Gross profit ${formatMoney(x.totals.grossProfit, cur)}`} />
        <Stat label="Net profit" value={formatMoney(x.totals.netProfit, cur)} note={`${pct(x.netMarginPct)} of sales · ${x.lossMonths} loss month${x.lossMonths === 1 ? "" : "s"}`} />
        <Stat label="Paid by card, mobile money or bank" value={pct(x.traceablePct)} note="Lenders can check these against statements" />
      </div>

      <Card className="mt-6 overflow-x-auto">
        <h2 className="mb-3 font-semibold">Month by month</h2>
        <table className="w-full min-w-[640px] text-sm">
          <thead>
            <tr className="border-b border-neutral-200 text-left text-xs text-neutral-500 dark:border-neutral-800">
              <th className="py-2">Month</th>
              <th className="py-2 text-right">Sales</th>
              <th className="py-2 text-right">Gross profit</th>
              <th className="py-2 text-right">Expenses</th>
              <th className="py-2 text-right">Net profit</th>
              <th className="py-2 text-right">Money in</th>
              <th className="py-2 text-right">Money out</th>
            </tr>
          </thead>
          <tbody>
            {x.months.map((m) => (
              <tr key={m.month} className="border-b border-neutral-100 dark:border-neutral-800">
                <td className="py-2">
                  {monthLabel(m.month)}
                  {m.partial && <span className="text-neutral-400"> (so far)</span>}
                </td>
                {m.recorded ? (
                  <>
                    <td className="py-2 text-right tabular-nums">{formatMoney(m.revenue, cur)}</td>
                    <td className="py-2 text-right tabular-nums">{formatMoney(m.grossProfit, cur)}</td>
                    <td className="py-2 text-right tabular-nums">{formatMoney(m.expenses, cur)}</td>
                    <td className={`py-2 text-right tabular-nums ${m.netProfit < 0 ? "text-red-700" : ""}`}>{formatMoney(m.netProfit, cur)}</td>
                    <td className="py-2 text-right tabular-nums">{formatMoney(m.moneyIn, cur)}</td>
                    <td className="py-2 text-right tabular-nums">{formatMoney(m.moneyOut, cur)}</td>
                  </>
                ) : (
                  <td colSpan={6} className="py-2 text-right text-neutral-400">
                    no records yet
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </Card>

      <div className="mt-6 grid gap-6 lg:grid-cols-2">
        <Card>
          <h2 className="mb-2 font-semibold">What a lender will read</h2>
          <ul className="list-disc space-y-1 pl-5 text-sm">
            {x.notes.map((n) => (
              <li key={n}>{n}</li>
            ))}
          </ul>
          <p className="mt-3 text-xs text-neutral-500">
            The more you record in Morekisi (every sale, expense and stock delivery), the stronger this report is. The PDF also covers customers, debtors by age, what you owe suppliers, expenses by type and stock value.
          </p>
        </Card>
        <Card>
          <h2 className="mb-1 font-semibold">Reports you&apos;ve downloaded</h2>
          <p className="mb-3 text-sm text-neutral-500">Each PDF has a code. The lender can open the link to check the figures weren&apos;t changed. Withdraw a code to stop the link showing your figures.</p>
          {(shared ?? []).length === 0 ? (
            <p className="text-sm text-neutral-400">None yet.</p>
          ) : (
            <ul className="divide-y divide-neutral-100 text-sm dark:divide-neutral-800">
              {(shared ?? []).map((r) => (
                <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                  <span>
                    <a href={verifyUrl(r.code)} target="_blank" rel="noreferrer" className="font-mono underline">
                      {r.code}
                    </a>
                    <span className="text-neutral-500"> · {new Date(r.created_at).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}</span>
                  </span>
                  {r.revoked_at ? (
                    <Badge tone="red">withdrawn</Badge>
                  ) : (
                    <form action={revokeReport}>
                      <input type="hidden" name="id" value={r.id} />
                      <button className="text-xs text-red-700 underline">Withdraw</button>
                    </form>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </>
  );
}
