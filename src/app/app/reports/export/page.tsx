import Link from "next/link";
import { requireRole } from "@/lib/auth/session";
import { adminClient } from "@/lib/db/server";
import { formatMoney } from "@/lib/money";
import { EXPORTS, vatSummary } from "@/lib/reports/export";
import { buttonClass, Card, Field, Input, PageHeader } from "@/components/ui";

export const metadata = { title: "Accounting export · Morekisi" };

const DATE = /^\d{4}-\d{2}-\d{2}$/;

export default async function ExportPage({ searchParams }: { searchParams: Promise<{ from?: string; to?: string }> }) {
  const { current } = await requireRole("manager");
  const cur = current.currency;
  const sp = await searchParams;
  const { data: b } = await adminClient().from("businesses").select("timezone, vat_registered").eq("id", current.businessId).single();
  const tz = b?.timezone ?? current.timezone;
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(new Date());
  // Default: last full month
  const [y, m] = today.split("-").map(Number);
  const lastMonthStart = new Date(Date.UTC(y, m - 2, 1)).toISOString().slice(0, 10);
  const lastMonthEnd = new Date(Date.UTC(y, m - 1, 0)).toISOString().slice(0, 10);
  const from = sp.from && DATE.test(sp.from) ? sp.from : lastMonthStart;
  const to = sp.to && DATE.test(sp.to) && sp.to >= from ? sp.to : lastMonthEnd;
  const toExclusive = new Date(Date.parse(`${to}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  const vat = await vatSummary(current.businessId, from, toExclusive, tz);
  const qs = `from=${from}&to=${to}`;

  return (
    <>
      <PageHeader
        title="Accounting export"
        description="Download the shop's books as spreadsheets (CSV) for your accountant, or to import into Sage, QuickBooks, Pastel or Excel."
        actions={
          <Link href="/app/reports" className={buttonClass("secondary")}>
            ← Reports
          </Link>
        }
      />
      <Card className="mb-6">
        <form className="flex flex-wrap items-end gap-3">
          <Field label="From">
            <Input type="date" name="from" defaultValue={from} max={today} />
          </Field>
          <Field label="To (including)">
            <Input type="date" name="to" defaultValue={to} max={today} />
          </Field>
          <button className={buttonClass("secondary")}>Show</button>
        </form>
      </Card>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <h2 className="mb-3 font-semibold">Downloads</h2>
          <ul className="space-y-3">
            {Object.entries(EXPORTS).map(([kind, label]) => (
              <li key={kind} className="flex items-center justify-between gap-3">
                <span className="text-sm">{label}</span>
                <a href={`/app/reports/export/${kind}?${qs}`} className={buttonClass("secondary")} download>
                  ⬇ CSV
                </a>
              </li>
            ))}
          </ul>
          <p className="mt-4 text-xs text-neutral-500">
            Amounts are in {current.currency.name} with two decimals. Voided invoices and expenses are included and marked, so numbering has no gaps.
          </p>
        </Card>

        <Card>
          <h2 className="mb-1 font-semibold">VAT for this period</h2>
          {!b?.vat_registered && <p className="mb-2 text-sm text-neutral-500">The shop isn&apos;t VAT registered (Shop settings), so no VAT is charged on sales.</p>}
          <table className="w-full text-sm">
            <tbody className="tabular-nums">
              <tr>
                <td className="py-1">Sales excl. VAT</td>
                <td className="py-1 text-right">{formatMoney(vat.salesExcl, cur)}</td>
              </tr>
              <tr>
                <td className="py-1">Output VAT (on sales)</td>
                <td className="py-1 text-right">{formatMoney(vat.outputVat, cur)}</td>
              </tr>
              <tr>
                <td className="py-1">Expenses excl. VAT</td>
                <td className="py-1 text-right">{formatMoney(vat.expensesExcl, cur)}</td>
              </tr>
              <tr>
                <td className="py-1">Input VAT (on expense slips)</td>
                <td className="py-1 text-right">−{formatMoney(vat.inputVat, cur)}</td>
              </tr>
              <tr className="border-t border-neutral-200 font-semibold dark:border-neutral-800">
                <td className="py-2">{vat.payable >= 0 ? "VAT payable" : "VAT refundable"}</td>
                <td className="py-2 text-right">{formatMoney(Math.abs(vat.payable), cur)}</td>
              </tr>
            </tbody>
          </table>
          <p className="mt-3 text-xs text-neutral-500">
            A guide for your VAT return, not the return itself. Input VAT on stock purchases from suppliers isn&apos;t included: record supplier invoices with your accountant.
          </p>
        </Card>
      </div>
    </>
  );
}
