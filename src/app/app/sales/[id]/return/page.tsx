import Link from "next/link";
import { notFound } from "next/navigation";
import { requireRole } from "@/lib/auth/session";
import { adminClient } from "@/lib/db/server";
import { methodName } from "@/lib/countries";
import { fmtDate } from "@/lib/format-date";
import { formatMoney } from "@/lib/money";
import { defaultRefund } from "@/lib/returns";
import { ActionForm } from "@/components/action-form";
import { MethodOptions } from "@/components/method-options";
import { buttonClass, Card, Field, Input, Notice, PageHeader, Select } from "@/components/ui";
import { issueCreditNote } from "./actions";

export const metadata = { title: "Return · Morekisi" };

export default async function ReturnPage({ params }: { params: Promise<{ id: string }> }) {
  const { current } = await requireRole("manager");
  const cur = current.currency;
  const { id } = await params;
  const db = adminClient();
  const { data: sale } = await db
    .from("sales")
    .select("id, invoice_no, created_at, payment_method, total, status, kind, customer_id, customers(name)")
    .eq("id", id)
    .eq("business_id", current.businessId)
    .maybeSingle();
  if (!sale || sale.kind !== "sale") notFound();
  const [{ data: lines }, { data: notes }] = await Promise.all([
    db.from("sale_item_returnable").select("id, description, qty, unit_price, returned_qty, returnable_qty").eq("sale_id", sale.id).order("id"),
    db.from("sales").select("id, invoice_no, created_at, total, payment_method, return_reason").eq("credit_for", sale.id).eq("status", "completed").order("created_at"),
  ]);
  const customer = (sale.customers as unknown as { name: string } | null)?.name ?? null;
  const left = (lines ?? []).filter((l) => Number(l.returnable_qty) > 0);

  return (
    <>
      <PageHeader
        title={`Return from ${sale.invoice_no}`}
        description={`${formatMoney(Number(sale.total), cur)} · ${methodName(sale.payment_method, current.country)} · ${customer ?? "Cash customer"} · ${fmtDate(sale.created_at, true, current.timezone)}`}
        actions={
          <Link href="/app/sales" className={buttonClass("secondary")}>
            ← Sales
          </Link>
        }
      />
      {sale.status !== "completed" ? (
        <Notice tone="error">This sale is void, so nothing can be returned from it.</Notice>
      ) : left.length === 0 ? (
        <Notice>Everything on this sale has already been returned.</Notice>
      ) : (
        <Card className="max-w-3xl">
          <ActionForm action={issueCreditNote} submitLabel="Issue credit note">
            <input type="hidden" name="sale_id" value={sale.id} />
            <table className="w-full text-sm">
              <thead className="text-left text-neutral-500">
                <tr>
                  <th className="py-2 font-medium">Item</th>
                  <th className="py-2 text-right font-medium">Sold</th>
                  <th className="py-2 text-right font-medium">Price</th>
                  <th className="py-2 pl-4 font-medium">Returned now</th>
                  <th className="py-2 pl-2 font-medium">Back in stock</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-neutral-100 dark:divide-neutral-800">
                {left.map((l) => (
                  <tr key={l.id}>
                    <td className="py-2">
                      {l.description}
                      {Number(l.returned_qty) > 0 && <span className="block text-xs text-neutral-500">{Number(l.returned_qty)} already returned</span>}
                    </td>
                    <td className="py-2 text-right tabular-nums">{Number(l.qty)}</td>
                    <td className="py-2 text-right tabular-nums">{formatMoney(Number(l.unit_price), cur)}</td>
                    <td className="py-2 pl-4">
                      <Input name={`qty_${l.id}`} aria-label={`How many ${l.description} came back`} inputMode="decimal" placeholder={`0–${Number(l.returnable_qty)}`} className="w-24" />
                    </td>
                    <td className="py-2 pl-2">
                      <label className="flex items-center gap-2 text-xs text-neutral-500">
                        <input type="checkbox" name={`restock_${l.id}`} defaultChecked className="h-4 w-4 accent-emerald-700" aria-label={`${l.description} goes back into stock`} />
                        untick if damaged
                      </label>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Money given back as">
                <Select name="method" defaultValue={defaultRefund(sale.payment_method, current.country, !!sale.customer_id)}>
                  <MethodOptions country={current.country} />
                  {sale.customer_id && <option value="credit">Credit on {customer}&apos;s account</option>}
                </Select>
              </Field>
              <Field label="Why it came back" hint="Printed on the credit note.">
                <Input name="reason" placeholder="Wrong size, faulty, not needed…" required />
              </Field>
            </div>
            <p className="text-xs text-neutral-500">
              The refund uses the prices on {sale.invoice_no}, not today&apos;s. Money given back comes out of today&apos;s cash-up.
            </p>
          </ActionForm>
        </Card>
      )}

      {(notes ?? []).length > 0 && (
        <Card className="mt-6 max-w-3xl">
          <h2 className="mb-3 font-semibold">Credit notes for {sale.invoice_no}</h2>
          <ul className="divide-y divide-neutral-100 text-sm dark:divide-neutral-800">
            {notes!.map((n) => (
              <li key={n.id} className="flex justify-between gap-3 py-2">
                <span>
                  <a href={`/app/sales/${n.id}/pdf`} target="_blank" className="font-medium underline">
                    {n.invoice_no}
                  </a>{" "}
                  · {fmtDate(n.created_at, true, current.timezone)} · {n.payment_method === "credit" ? "to account" : methodName(n.payment_method, current.country)}
                  {n.return_reason && <span className="block text-xs text-neutral-500">{n.return_reason}</span>}
                </span>
                <span className="tabular-nums">{formatMoney(-Number(n.total), cur)}</span>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </>
  );
}
