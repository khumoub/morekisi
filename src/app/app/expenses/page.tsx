import { getSession, hasRole } from "@/lib/auth/session";
import { adminClient } from "@/lib/db/server";
import { CATEGORY_LABEL, EXPENSE_CATEGORIES, isCategory } from "@/lib/expenses";
import { formatPula } from "@/lib/money";
import { ActionForm } from "@/components/action-form";
import { Badge, buttonClass, Card, Field, Input, Notice, PageHeader, Select } from "@/components/ui";
import { addExpense, voidExpense } from "./actions";

export const metadata = { title: "Expenses · Morekisi" };

const METHOD: Record<string, string> = { cash: "Cash", card: "Card", orange_money: "Orange Money", myzaka: "MyZaka", smega: "Smega", eft: "EFT" };

function shiftMonth(month: string, by: number) {
  const [y, m] = month.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + by, 1));
  return d.toISOString().slice(0, 7);
}

export default async function ExpensesPage({ searchParams }: { searchParams: Promise<{ done?: string; month?: string }> }) {
  const { current } = await getSession();
  const { done, month: m } = await searchParams;
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Gaborone" }).format(new Date());
  const month = m && /^\d{4}-\d{2}$/.test(m) ? m : today.slice(0, 7);
  const manager = hasRole(current.role, "manager");

  let q = adminClient()
    .from("expenses")
    .select("id, expense_no, spent_on, category, description, payee, amount, vat, method, receipt_id, voided_at, business_users!expenses_created_by_fkey(name)")
    .eq("business_id", current.businessId)
    .gte("spent_on", `${month}-01`)
    .lt("spent_on", `${shiftMonth(month, 1)}-01`)
    .order("spent_on", { ascending: false })
    .order("created_at", { ascending: false });
  if (!manager) q = q.eq("created_by", current.userId);
  const { data: rows } = await q;

  const live = (rows ?? []).filter((r) => !r.voided_at);
  const total = live.reduce((s, r) => s + Number(r.amount), 0);
  const vat = live.reduce((s, r) => s + Number(r.vat), 0);
  const byCat = new Map<string, number>();
  for (const r of live) byCat.set(r.category, (byCat.get(r.category) ?? 0) + Number(r.amount));
  const cats = [...byCat].sort((a, b) => b[1] - a[1]);
  const monthLabel = new Date(`${month}-15T12:00:00Z`).toLocaleDateString("en-GB", { month: "long", year: "numeric" });

  return (
    <>
      <PageHeader
        title="Expenses"
        description={`Running costs: fuel, rent, wages, electricity… Staff can also send them on WhatsApp (“paid 350 for diesel”) or just send a photo of the receipt.${manager ? "" : " You see the expenses you recorded."}`}
      />
      {done && (
        <div className="mb-6">
          <Notice tone={done.includes("⚠️") ? "info" : "success"}>{done}</Notice>
        </div>
      )}

      <div className="mb-4 flex items-center gap-2">
        <a className={buttonClass("secondary")} href={`/app/expenses?month=${shiftMonth(month, -1)}`} aria-label="Previous month">←</a>
        <h2 className="min-w-40 text-center font-semibold">{monthLabel}</h2>
        <a className={buttonClass("secondary")} href={`/app/expenses?month=${shiftMonth(month, 1)}`} aria-label="Next month">→</a>
      </div>

      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          <Card>
            <p className="text-sm text-neutral-500">Total for {monthLabel}</p>
            <p className="text-3xl font-semibold tabular-nums">{formatPula(total)}</p>
            {vat > 0 && <p className="text-sm text-neutral-500 tabular-nums">incl. VAT {formatPula(vat)} you may be able to claim back</p>}
            {cats.length > 0 && (
              <ul className="mt-4 space-y-2">
                {cats.map(([c, amt]) => (
                  <li key={c}>
                    <div className="flex justify-between text-sm">
                      <span>{isCategory(c) ? CATEGORY_LABEL[c] : c}</span>
                      <span className="tabular-nums">{formatPula(amt)}</span>
                    </div>
                    <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-neutral-100 dark:bg-neutral-800">
                      <div className="h-full rounded-full bg-emerald-600" style={{ width: `${Math.max(2, Math.round((amt / total) * 100))}%` }} />
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <Card className="overflow-x-auto p-0">
            {(rows ?? []).length === 0 ? (
              <p className="p-4 text-sm text-neutral-500">No expenses this month.</p>
            ) : (
              <table className="w-full text-sm">
                <thead className="text-left text-neutral-500">
                  <tr className="border-b border-neutral-200 dark:border-neutral-800">
                    <th className="p-3 font-medium">Date</th>
                    <th className="p-3 font-medium">Expense</th>
                    <th className="p-3 font-medium">Paid with</th>
                    <th className="p-3 text-right font-medium">Amount</th>
                    <th className="p-3" />
                  </tr>
                </thead>
                <tbody>
                  {rows!.map((r) => (
                    <tr key={r.id} className={`border-b border-neutral-100 last:border-0 dark:border-neutral-800 ${r.voided_at ? "opacity-50" : ""}`}>
                      <td className="whitespace-nowrap p-3 tabular-nums">{r.spent_on}</td>
                      <td className="p-3">
                        <p className={r.voided_at ? "line-through" : ""}>
                          {r.description}
                          {r.payee ? <span className="text-neutral-500"> · {r.payee}</span> : null}
                        </p>
                        <p className="text-xs text-neutral-500">
                          {r.expense_no} · {isCategory(r.category) ? CATEGORY_LABEL[r.category] : r.category} · {(r.business_users as unknown as { name: string } | null)?.name ?? ""}
                        </p>
                      </td>
                      <td className="p-3">{METHOD[r.method] ?? r.method}</td>
                      <td className="p-3 text-right tabular-nums">{formatPula(Number(r.amount))}</td>
                      <td className="whitespace-nowrap p-3 text-right">
                        {r.voided_at ? (
                          <Badge>voided</Badge>
                        ) : (
                          <div className="flex justify-end gap-2">
                            {r.receipt_id && (
                              <a href={`/app/expenses/${r.id}/receipt`} target="_blank" className="text-emerald-700 underline">
                                Receipt
                              </a>
                            )}
                            {manager && (
                              <form action={voidExpense}>
                                <input type="hidden" name="id" value={r.id} />
                                <button className="text-red-700 underline">Void</button>
                              </form>
                            )}
                          </div>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Card>
        </div>

        <Card>
          <h2 className="mb-3 font-semibold">Add an expense</h2>
          <ActionForm action={addExpense} submitLabel="Save expense">
            <Field label="What for">
              <Input name="description" placeholder="Diesel for the bakkie" required />
            </Field>
            <Field label="Category">
              <Select name="category" defaultValue="other">
                {EXPENSE_CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {CATEGORY_LABEL[c]}
                  </option>
                ))}
              </Select>
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Amount (P)">
                <Input name="amount" inputMode="decimal" placeholder="350" required />
              </Field>
              <Field label="VAT on slip (P)">
                <Input name="vat" inputMode="decimal" placeholder="0" />
              </Field>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Date">
                <Input name="date" type="date" defaultValue={today} max={today} required />
              </Field>
              <Field label="Paid with">
                <Select name="method" defaultValue="cash">
                  {Object.entries(METHOD).map(([v, l]) => (
                    <option key={v} value={v}>
                      {l}
                    </option>
                  ))}
                </Select>
              </Field>
            </div>
            <Field label="Paid to (optional)">
              <Input name="payee" placeholder="Engen Tlokweng" />
            </Field>
            <Field label="Receipt photo or PDF (optional)">
              <Input name="receipt" type="file" accept="image/jpeg,image/png,image/webp,application/pdf" />
            </Field>
          </ActionForm>
        </Card>
      </div>
    </>
  );
}
