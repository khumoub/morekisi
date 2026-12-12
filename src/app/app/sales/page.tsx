import Link from "next/link";
import { getSession, hasRole } from "@/lib/auth/session";
import { userClient } from "@/lib/db/user";
import { fmtDate } from "@/lib/format-date";
import { methodName } from "@/lib/countries";
import { formatMoney } from "@/lib/money";
import { ActionForm } from "@/components/action-form";
import { Badge, buttonClass, Card, Input, Notice, PageHeader } from "@/components/ui";
import { voidSale } from "../records-actions";

export const metadata = { title: "Sales · Morekisi" };

export default async function SalesPage({ searchParams }: { searchParams: Promise<{ q?: string; void?: string; done?: string; cn?: string }> }) {
  const { current } = await getSession();
  const tz = current.timezone;
  const cur = current.currency;
  const { q = "", void: voidId, done, cn } = await searchParams;
  const canVoid = hasRole(current.role, "manager");
  const db = await userClient();

  let query = db
    .from("sales")
    .select("id, invoice_no, created_at, payment_method, total, status, channel, void_reason, kind, credit_for, return_reason, customers(name), business_users!sales_created_by_fkey(name)")
    .eq("business_id", current.businessId)
    .order("created_at", { ascending: false })
    .limit(200);
  if (q.trim()) query = query.ilike("invoice_no", `%${q.trim()}%`);
  const { data: sales, error } = await query;
  if (error) throw new Error(error.message);

  const completed = (sales ?? []).filter((s) => s.status === "completed");
  const total = completed.reduce((t, s) => t + Number(s.total), 0);
  const invoices = completed.filter((s) => s.kind === "sale").length;
  // credit notes name their invoice; sales with returns can't be voided
  const originals = [...new Set((sales ?? []).map((s) => s.credit_for).filter(Boolean))] as string[];
  const missing = originals.filter((id) => !(sales ?? []).some((s) => s.id === id));
  const { data: more } = missing.length ? await db.from("sales").select("id, invoice_no").in("id", missing) : { data: [] };
  const invoiceNo = new Map([...(sales ?? []), ...(more ?? [])].map((s) => [s.id, s.invoice_no]));
  const saleIds = (sales ?? []).filter((s) => s.kind === "sale" && s.status === "completed").map((s) => s.id);
  const { data: returned } = saleIds.length ? await db.from("sales").select("credit_for").in("credit_for", saleIds).eq("status", "completed") : { data: [] };
  const hasReturns = new Set((returned ?? []).map((r) => r.credit_for));

  return (
    <>
      <PageHeader
        title="Sales"
        description={`${invoices} invoices shown · ${formatMoney(total, cur)}${invoices !== completed.length ? " after returns" : ""}`}
        actions={
          <>
            <Link href="/app/counter" className={buttonClass()}>
              + Counter sale
            </Link>
            <Link href="/app/quotations" className={buttonClass("secondary")}>
              Quotations
            </Link>
          </>
        }
      />
      {done && (
        <div className="mb-4">
          <Notice tone="success">
            {done}{" "}
            {cn && (
              <a href={`/app/sales/${cn}/pdf`} target="_blank" className="underline">
                Credit note PDF
              </a>
            )}
          </Notice>
        </div>
      )}
      <form className="mb-4 flex gap-2">
        <Input name="q" defaultValue={q} placeholder="Invoice number, e.g. INV-00012" className="max-w-xs" />
        <button className={buttonClass("secondary")}>Search</button>
      </form>

      {(sales ?? []).length === 0 ? (
        <Card>
          <p className="text-sm text-neutral-500">No sales yet. Record walk-in sales on the Counter screen, or by sending a WhatsApp message to the shop&apos;s number.</p>
        </Card>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-neutral-200 bg-white dark:border-neutral-800 dark:bg-neutral-900">
          <table className="w-full text-sm">
            <thead className="border-b border-neutral-200 text-left text-neutral-500 dark:border-neutral-800">
              <tr>
                <th className="px-4 py-3 font-medium">Invoice</th>
                <th className="px-4 py-3 font-medium">Date</th>
                <th className="px-4 py-3 font-medium">Customer</th>
                <th className="px-4 py-3 font-medium">Payment</th>
                <th className="px-4 py-3 text-right font-medium">Total</th>
                <th className="px-4 py-3 font-medium">By</th>
                <th className="px-4 py-3" />
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-100 dark:divide-neutral-800">
              {sales!.map((s) => {
                const isVoid = s.status === "void";
                const isCN = s.kind === "credit_note";
                return (
                  <tr key={s.id} className={isVoid ? "text-neutral-400" : ""}>
                    <td className="px-4 py-3 font-medium">
                      <a href={`/app/sales/${s.id}/pdf`} target="_blank" className="hover:underline">
                        {s.invoice_no}
                      </a>
                      {isVoid && (
                        <span className="ml-2" title={s.void_reason ?? ""}>
                          <Badge tone="red">void</Badge>
                        </span>
                      )}
                      {isCN && (
                        <span className="ml-2" title={s.return_reason ?? ""}>
                          <Badge tone="amber">return</Badge>
                          <span className="ml-1 text-xs font-normal text-neutral-500">for {invoiceNo.get(s.credit_for ?? "") ?? "an earlier invoice"}</span>
                        </span>
                      )}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3">{fmtDate(s.created_at, true, tz)}</td>
                    <td className="px-4 py-3">{(s.customers as unknown as { name: string } | null)?.name ?? "Cash customer"}</td>
                    <td className="px-4 py-3">
                      {isCN && s.payment_method === "credit" ? "To account" : s.payment_method === "credit" ? <Badge tone="amber">Credit</Badge> : methodName(s.payment_method, current.country)}
                    </td>
                    <td className={`px-4 py-3 text-right tabular-nums ${isCN && !isVoid ? "text-red-700 dark:text-red-400" : ""}`}>{formatMoney(Number(s.total), cur)}</td>
                    <td className="px-4 py-3 text-neutral-500">{(s.business_users as unknown as { name: string } | null)?.name ?? "—"}</td>
                    <td className="whitespace-nowrap px-4 py-3 text-right">
                      <a href={`/app/sales/${s.id}/pdf`} target="_blank" className="text-emerald-700 underline">
                        PDF
                      </a>
                      {canVoid && !isVoid && !isCN && (
                        <Link href={`/app/sales/${s.id}/return`} className="ml-3 text-amber-700 underline">
                          Return
                        </Link>
                      )}
                      {canVoid && !isVoid && !isCN && !hasReturns.has(s.id) && (
                        <Link href={`/app/sales?void=${s.id}`} className="ml-3 text-red-700 underline">
                          Void
                        </Link>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {canVoid && voidId && (
        <Card className="mt-6 max-w-md">
          <h2 className="mb-1 font-semibold">Void {sales?.find((s) => s.id === voidId)?.invoice_no ?? "sale"}</h2>
          <p className="mb-4 text-sm text-neutral-500">
            The invoice stays on record marked VOID, and its items go back into stock. Use void for a sale recorded by mistake; if the customer brought goods back, use Return instead so a credit note is issued.
          </p>
          <ActionForm action={voidSale} submitLabel="Void sale" variant="danger">
            <input type="hidden" name="id" value={voidId} />
            <Input name="reason" placeholder="Reason, e.g. customer returned the goods" required />
          </ActionForm>
        </Card>
      )}
    </>
  );
}
