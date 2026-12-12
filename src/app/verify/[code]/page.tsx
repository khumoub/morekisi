import type { Metadata } from "next";
import { adminClient } from "@/lib/db/server";
import { formatMoney } from "@/lib/money";
import { currencyByCode } from "@/lib/countries";
import { monthLabel, type VerificationFigures } from "@/lib/reports/lender";

export const metadata: Metadata = { title: "Verify a report · Morekisi", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

/**
 * Public: a lender types the code from a business performance report and sees the figures as
 * Morekisi recorded them when the PDF was made, to catch edited PDFs.
 */
export default async function VerifyPage({ params }: { params: Promise<{ code: string }> }) {
  const code = (await params).code.toUpperCase().slice(0, 20);
  const { data: r } = /^MK-[2-9A-Z]{10}$/.test(code)
    ? await adminClient().from("business_reports").select("code, period_from, period_to, figures, created_at, revoked_at").eq("code", code).maybeSingle()
    : { data: null };
  const f = r?.figures as (VerificationFigures & { business: string; generatedAt: string; currency?: string }) | undefined;
  // reports made before country packs were all in Pula
  const cur = currencyByCode(f?.currency);
  const lastDay = r ? new Date(Date.parse(`${r.period_to}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10) : "";
  const d = (iso: string) => new Date(`${iso.slice(0, 10)}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });

  return (
    <main className="mx-auto max-w-2xl px-4 py-10">
      <p className="text-sm font-semibold text-emerald-700">Morekisi report check</p>
      {!r || !f ? (
        <>
          <h1 className="mt-2 text-2xl font-semibold">No report with code {code}</h1>
          <p className="mt-2 text-neutral-600 dark:text-neutral-300">Check the code on the report (it looks like MK-4K7Q9XW2RT). If it&apos;s right, the report wasn&apos;t made by Morekisi.</p>
        </>
      ) : r.revoked_at ? (
        <>
          <h1 className="mt-2 text-2xl font-semibold">This report was withdrawn</h1>
          <p className="mt-2 text-neutral-600 dark:text-neutral-300">The business withdrew report {code}. Ask them for a new one.</p>
        </>
      ) : (
        <>
          <h1 className="mt-2 text-2xl font-semibold">{f.business}</h1>
          <p className="mt-1 text-neutral-600 dark:text-neutral-300">
            Business performance report {code}, made on {d(f.generatedAt)}, for {d(r.period_from)} to {d(lastDay)}. These are the figures it showed. If the PDF you have says something different, it was changed.
          </p>
          <dl className="mt-6 grid grid-cols-2 gap-3 text-sm sm:grid-cols-3">
            {[
              ["Sales", formatMoney(f.revenue, cur)],
              ["Gross profit", formatMoney(f.grossProfit, cur)],
              ["Expenses", formatMoney(f.expenses, cur)],
              ["Net profit", formatMoney(f.netProfit, cur)],
              ["Average monthly sales", f.avgMonthlyRevenue === null ? "—" : formatMoney(f.avgMonthlyRevenue, cur)],
              ["Complete months recorded", String(f.monthsRecorded)],
              ["Owed by customers", formatMoney(f.debtors, cur)],
              ...(typeof f.creditors === "number" ? [["Owed to suppliers", formatMoney(f.creditors, cur)]] : []),
              ["Stock at cost", formatMoney(f.stockValue, cur)],
            ].map(([k, v]) => (
              <div key={k} className="rounded-lg border border-neutral-200 p-3 dark:border-neutral-800">
                <dt className="text-neutral-500">{k}</dt>
                <dd className="mt-1 font-semibold tabular-nums">{v}</dd>
              </div>
            ))}
          </dl>
          <table className="mt-6 w-full text-sm">
            <thead>
              <tr className="border-b border-neutral-200 text-left text-xs text-neutral-500 dark:border-neutral-800">
                <th className="py-2">Month</th>
                <th className="py-2 text-right">Sales</th>
                <th className="py-2 text-right">Net profit</th>
              </tr>
            </thead>
            <tbody>
              {f.months.map((m) => (
                <tr key={m.month} className="border-b border-neutral-100 dark:border-neutral-800">
                  <td className="py-2">
                    {monthLabel(m.month)}
                    {m.partial && " (part)"}
                  </td>
                  <td className="py-2 text-right tabular-nums">{formatMoney(m.revenue, cur)}</td>
                  <td className="py-2 text-right tabular-nums">{formatMoney(m.netProfit, cur)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="mt-6 text-xs text-neutral-500">The figures are the business&apos;s own records kept in Morekisi. They are not audited.</p>
        </>
      )}
    </main>
  );
}
