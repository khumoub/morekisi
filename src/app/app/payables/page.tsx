import Link from "next/link";
import { requireRole } from "@/lib/auth/session";
import { adminClient } from "@/lib/db/server";
import { methodName } from "@/lib/countries";
import { formatMoney } from "@/lib/money";
import { localDate } from "@/lib/office/flows";
import { billState, dueLabel, summarisePayables, toOpenBill, type BillState } from "@/lib/payables";
import { ActionForm } from "@/components/action-form";
import { MethodOptions } from "@/components/method-options";
import { Badge, buttonClass, Card, Field, Input, Notice, PageHeader, Select } from "@/components/ui";
import { paySupplier, recordBill, setPaymentTerms, voidBill, voidPayment } from "./actions";

export const metadata = { title: "Bills to pay · Morekisi" };

const TONE: Record<BillState, "neutral" | "green" | "amber" | "red"> = {
  paid: "green",
  overdue: "red",
  due_today: "amber",
  due_soon: "amber",
  open: "neutral",
};
const shortDate = (d: string) =>
  new Date(`${d}T12:00:00Z`).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });

export default async function PayablesPage({ searchParams }: { searchParams: Promise<{ done?: string; supplier?: string }> }) {
  const { current } = await requireRole("manager");
  const cur = current.currency;
  const { done, supplier: only } = await searchParams;
  const today = localDate(new Date(), current.timezone);
  const db = adminClient();
  const biz = current.businessId;
  const [{ data: suppliers }, { data: balances }, { data: openRows }, { data: paidRows }, { data: payments }] = await Promise.all([
    db.from("suppliers").select("id, name, payment_terms_days").eq("business_id", biz).order("name"),
    db.from("supplier_balances").select("supplier_id, name, payment_terms_days, balance").eq("business_id", biz).neq("balance", 0).order("balance", { ascending: false }),
    db.from("supplier_bill_balances").select("*").eq("business_id", biz).gt("outstanding", 0).order("due_date"),
    db.from("supplier_bill_balances").select("*").eq("business_id", biz).lte("outstanding", 0).order("bill_date", { ascending: false }).limit(15),
    db
      .from("supplier_payments")
      .select("batch_id, paid_on, amount, method, reference, supplier_id, bill_id, created_at")
      .eq("business_id", biz)
      .is("voided_at", null)
      .order("created_at", { ascending: false })
      .limit(60),
  ]);
  const open = (openRows ?? []).map(toOpenBill);
  const shown = only ? open.filter((b) => b.supplierId === only) : open;
  const s = summarisePayables(open, today);
  const names = new Map((suppliers ?? []).map((x) => [x.id, x.name]));
  const billNos = new Map<string, string | null>([...(openRows ?? []), ...(paidRows ?? [])].map((b) => [b.id as string, (b.bill_no as string | null) ?? null]));
  // one line per payment, even when it was spread over several bills
  const batches = new Map<
    string,
    {
      batch: string;
      paidOn: string;
      amount: number;
      method: string;
      reference: string | null;
      supplier: string;
      bills: string[];
      credit: boolean;
    }
  >();
  for (const p of payments ?? []) {
    const b = batches.get(p.batch_id) ?? {
      batch: p.batch_id,
      paidOn: p.paid_on,
      amount: 0,
      method: p.method,
      reference: p.reference,
      supplier: names.get(p.supplier_id) ?? "Supplier",
      bills: [] as string[],
      credit: false,
    };
    b.amount += Number(p.amount);
    if (p.bill_id) b.bills.push(billNos.get(p.bill_id) ?? "bill");
    else b.credit = true;
    batches.set(p.batch_id, b);
  }

  return (
    <>
      <PageHeader title="Bills to pay" description="What you owe suppliers and when it's due. Cash paid to a supplier comes out of that day's cash-up." />
      {done && (
        <div className="mb-6">
          <Notice tone="success">{done}</Notice>
        </div>
      )}

      <div className="mb-6 grid gap-4 sm:grid-cols-3">
        <Card>
          <p className="text-sm text-neutral-500">Owed to suppliers</p>
          <p className="text-2xl font-semibold tabular-nums">{formatMoney(s.owed, cur)}</p>
          <p className="text-xs text-neutral-500">
            {s.bills} unpaid bill{s.bills === 1 ? "" : "s"}
          </p>
        </Card>
        <Card>
          <p className="text-sm text-neutral-500">Overdue</p>
          <p className={`text-2xl font-semibold tabular-nums ${s.overdue ? "text-red-700 dark:text-red-400" : ""}`}>{formatMoney(s.overdue, cur)}</p>
        </Card>
        <Card>
          <p className="text-sm text-neutral-500">Due in the next 7 days</p>
          <p className="text-2xl font-semibold tabular-nums">{formatMoney(s.dueSoon, cur)}</p>
        </Card>
      </div>

      <div className="grid gap-6 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="font-semibold">Unpaid bills{only ? ` · ${names.get(only) ?? ""}` : ""}</h2>
            {only && (
              <Link href="/app/payables" className="text-sm underline">
                All suppliers
              </Link>
            )}
          </div>
          {shown.length === 0 ? (
            <p className="text-sm text-neutral-500">Nothing to pay. 🎉</p>
          ) : (
            <ul className="divide-y divide-neutral-100 dark:divide-neutral-800">
              {shown.map((b) => {
                const state = billState(b, today);
                return (
                  <li key={b.id} className="py-3">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <p className="font-medium">
                          {b.supplierName}
                          {b.billNo && <span className="ml-2 text-sm font-normal text-neutral-500">{b.billNo}</span>}
                        </p>
                        <p className="text-xs text-neutral-500">
                          Billed {shortDate(b.billDate)} · due {shortDate(b.dueDate)}
                          {b.outstanding < b.amount && ` · ${formatMoney(b.amount - b.outstanding, cur)} of ${formatMoney(b.amount, cur)} paid`}
                        </p>
                      </div>
                      <div className="text-right">
                        <p className="font-semibold tabular-nums">{formatMoney(b.outstanding, cur)}</p>
                        <Badge tone={TONE[state]}>{dueLabel(b.dueDate, today)}</Badge>
                      </div>
                    </div>
                    <details className="mt-2">
                      <summary className="cursor-pointer text-sm text-emerald-700 underline dark:text-emerald-400">Pay this bill</summary>
                      <ActionForm action={paySupplier} submitLabel="Record payment" className="mt-2 grid gap-2 sm:grid-cols-4">
                        <input type="hidden" name="supplier_id" value={b.supplierId} />
                        <input type="hidden" name="bill_id" value={b.id} />
                        <Input name="amount" aria-label="Amount paid" defaultValue={(b.outstanding / 100).toFixed(2)} inputMode="decimal" />
                        <Select name="method" aria-label="How it was paid" defaultValue="eft">
                          <MethodOptions country={current.country} />
                        </Select>
                        <Input name="paid_on" aria-label="Date paid" type="date" defaultValue={today} max={today} />
                        <Input name="reference" aria-label="Reference" placeholder="Reference (optional)" />
                      </ActionForm>
                      {b.outstanding === b.amount && (
                        <form action={voidBill} className="mt-2">
                          <input type="hidden" name="id" value={b.id} />
                          <button className="text-xs text-neutral-500 underline">Cancel this bill (entered by mistake)</button>
                        </form>
                      )}
                    </details>
                  </li>
                );
              })}
            </ul>
          )}
        </Card>

        <div className="space-y-6">
          <Card>
            <h2 className="mb-3 font-semibold">Record a supplier&apos;s bill</h2>
            <ActionForm action={recordBill} submitLabel="Save bill">
              <Field label="Supplier">
                <Select name="supplier_id" defaultValue={only ?? ""}>
                  <option value="">Choose…</option>
                  {(suppliers ?? []).map((x) => (
                    <option key={x.id} value={x.id}>
                      {x.name}
                    </option>
                  ))}
                </Select>
              </Field>
              <Input name="new_supplier" placeholder="…or a new supplier's name" aria-label="New supplier" />
              <Field label={`Amount (${cur.symbol})`}>
                <Input name="amount" inputMode="decimal" required />
              </Field>
              <Field label="Their invoice number" hint="So the same bill isn't entered twice.">
                <Input name="bill_no" placeholder="INV-2291" />
              </Field>
              <div className="grid grid-cols-2 gap-2">
                <Field label="Bill date">
                  <Input name="bill_date" type="date" defaultValue={today} max={today} required />
                </Field>
                <Field label="Due date" hint="Blank: their payment terms.">
                  <Input name="due_date" type="date" />
                </Field>
              </div>
              <Input name="notes" placeholder="Note (optional)" aria-label="Note" />
            </ActionForm>
            <p className="mt-3 text-xs text-neutral-500">
              Stock from a purchase order? Open it in{" "}
              <Link href="/app/purchases" className="underline">
                Purchasing
              </Link>{" "}
              and record the bill from there.
            </p>
          </Card>

          <Card>
            <h2 className="mb-3 font-semibold">Suppliers</h2>
            {(suppliers ?? []).length === 0 ? (
              <p className="text-sm text-neutral-500">No suppliers yet.</p>
            ) : (
              <ul className="divide-y divide-neutral-100 text-sm dark:divide-neutral-800">
                {(suppliers ?? []).map((x) => {
                  const bal = Number((balances ?? []).find((b) => b.supplier_id === x.id)?.balance ?? 0);
                  return (
                    <li key={x.id} className="py-3">
                      <div className="flex items-center justify-between gap-2">
                        <Link href={`/app/payables?supplier=${x.id}`} className="font-medium hover:underline">
                          {x.name}
                        </Link>
                        <span className={`tabular-nums ${bal < 0 ? "text-emerald-700 dark:text-emerald-400" : ""}`}>
                          {bal === 0 ? "Nothing owed" : bal > 0 ? formatMoney(bal, cur) : `${formatMoney(-bal, cur)} credit`}
                        </span>
                      </div>
                      <details className="mt-1">
                        <summary className="cursor-pointer text-xs text-neutral-500 underline">
                          {x.payment_terms_days === 0 ? "Pay on delivery" : `${x.payment_terms_days} days to pay`} · pay or change terms
                        </summary>
                        <ActionForm action={paySupplier} submitLabel="Pay (oldest bills first)" variant="secondary" className="mt-2 grid gap-2">
                          <input type="hidden" name="supplier_id" value={x.id} />
                          <Input
                            name="amount"
                            aria-label={`Amount paid to ${x.name}`}
                            inputMode="decimal"
                            defaultValue={bal > 0 ? (bal / 100).toFixed(2) : ""}
                            placeholder="Amount"
                          />
                          <div className="grid grid-cols-2 gap-2">
                            <Select name="method" aria-label="How it was paid" defaultValue="eft">
                              <MethodOptions country={current.country} />
                            </Select>
                            <Input name="paid_on" aria-label="Date paid" type="date" defaultValue={today} max={today} />
                          </div>
                          <Input name="reference" aria-label="Reference" placeholder="Reference (optional)" />
                        </ActionForm>
                        <ActionForm action={setPaymentTerms} submitLabel="Save terms" variant="secondary" className="mt-2 flex items-center gap-2">
                          <input type="hidden" name="supplier_id" value={x.id} />
                          <Input name="days" aria-label={`Days to pay ${x.name}`} type="number" min={0} max={365} defaultValue={x.payment_terms_days} className="w-20" />
                          <span className="text-xs text-neutral-500">days</span>
                        </ActionForm>
                      </details>
                    </li>
                  );
                })}
              </ul>
            )}
          </Card>
        </div>
      </div>

      {s.owed > 0 && (
        <Card className="mt-6">
          <h2 className="mb-3 font-semibold">How overdue</h2>
          <div className="grid gap-2 sm:grid-cols-5">
            {s.buckets.map((b) => (
              <div key={b.label} className="rounded-lg bg-neutral-50 p-3 dark:bg-neutral-900">
                <p className="text-xs text-neutral-500">{b.label}</p>
                <p className="font-semibold tabular-nums">{formatMoney(b.amount, cur)}</p>
              </div>
            ))}
          </div>
        </Card>
      )}

      <div className="mt-6 grid gap-6 lg:grid-cols-2">
        <Card>
          <h2 className="mb-3 font-semibold">Payments to suppliers</h2>
          {batches.size === 0 ? (
            <p className="text-sm text-neutral-500">None yet.</p>
          ) : (
            <ul className="divide-y divide-neutral-100 text-sm dark:divide-neutral-800">
              {[...batches.values()].slice(0, 20).map((p) => (
                <li key={p.batch} className="flex items-start justify-between gap-3 py-2">
                  <span>
                    <span className="font-medium">{p.supplier}</span> · {shortDate(p.paidOn)} · {methodName(p.method, current.country)}
                    {p.reference && <span className="text-neutral-500"> · {p.reference}</span>}
                    <span className="block text-xs text-neutral-500">
                      {[p.bills.length ? `for ${p.bills.join(", ")}` : "", p.credit ? "part kept as credit" : ""].filter(Boolean).join(" · ")}
                    </span>
                  </span>
                  <span className="text-right">
                    <span className="tabular-nums">{formatMoney(p.amount, cur)}</span>
                    <form action={voidPayment}>
                      <input type="hidden" name="batch" value={p.batch} />
                      <button className="text-xs text-neutral-500 underline">Cancel</button>
                    </form>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Card>
          <h2 className="mb-3 font-semibold">Paid bills</h2>
          {(paidRows ?? []).length === 0 ? (
            <p className="text-sm text-neutral-500">None yet.</p>
          ) : (
            <ul className="divide-y divide-neutral-100 text-sm dark:divide-neutral-800">
              {paidRows!.map((b) => (
                <li key={b.id} className="flex justify-between gap-3 py-2">
                  <span>
                    {b.supplier_name}
                    {b.bill_no && <span className="text-neutral-500"> · {b.bill_no}</span>}
                    <span className="block text-xs text-neutral-500">Billed {shortDate(b.bill_date)}</span>
                  </span>
                  <span className="tabular-nums">{formatMoney(Number(b.amount), cur)}</span>
                </li>
              ))}
            </ul>
          )}
          <Link href="/app/reports/export" className={`${buttonClass("secondary")} mt-4`}>
            Download for your accountant (CSV)
          </Link>
        </Card>
      </div>
    </>
  );
}
