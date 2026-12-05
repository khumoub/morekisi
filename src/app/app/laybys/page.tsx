import { getSession, hasRole } from "@/lib/auth/session";
import { adminClient } from "@/lib/db/server";
import { fmtDate } from "@/lib/format-date";
import { formatPula } from "@/lib/money";
import { ActionForm } from "@/components/action-form";
import { Badge, buttonClass, Card, Input, Notice, PageHeader, Select } from "@/components/ui";
import { cancelLayby, collectLayby, payLayby } from "./actions";

export const metadata = { title: "Lay-byes · Morekisi" };

export default async function LaybysPage({ searchParams }: { searchParams: Promise<{ done?: string }> }) {
  const { current } = await getSession();
  const { done } = await searchParams;
  const { data: rows } = await adminClient()
    .from("laybys")
    .select("id, layby_no, status, total, paid, due_date, created_at, sale_id, customers(name), layby_items(description, qty, id)")
    .eq("business_id", current.businessId)
    .order("created_at", { ascending: false })
    .limit(60);
  const today = new Date().toISOString().slice(0, 10);

  return (
    <>
      <PageHeader title="Lay-byes" description="Goods set aside while customers pay in instalments. Staff can also do this on WhatsApp: “layby for Kabelo: 2 paint, deposit 500 cash”." />
      {done && (
        <div className="mb-6">
          <Notice tone={done.includes("⚠️") ? "info" : "success"}>{done}</Notice>
        </div>
      )}
      {(rows ?? []).length === 0 ? (
        <Card>
          <p className="text-sm text-neutral-500">No lay-byes yet.</p>
        </Card>
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          {rows!.map((l) => {
            const total = Number(l.total), paid = Number(l.paid);
            const pct = total ? Math.min(100, Math.round((paid / total) * 100)) : 0;
            const overdue = l.status === "open" && l.due_date < today;
            return (
              <Card key={l.id}>
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="font-semibold">
                      {l.layby_no} · {(l.customers as unknown as { name: string }).name}
                    </p>
                    <p className="text-sm text-neutral-500">
                      {(l.layby_items as { description: string; qty: number; id: number }[]).map((i) => `${Number(i.qty)} × ${i.description}`).join(", ")}
                    </p>
                  </div>
                  <Badge tone={l.status === "paid" ? "green" : l.status === "open" ? (overdue ? "red" : "amber") : "neutral"}>{overdue ? "overdue" : l.status}</Badge>
                </div>
                <div className="mt-3 h-2 overflow-hidden rounded-full bg-neutral-100 dark:bg-neutral-800" role="img" aria-label={`${pct}% paid`}>
                  <div className="h-full rounded-full bg-emerald-600" style={{ width: `${pct}%` }} />
                </div>
                <p className="mt-1 text-sm tabular-nums">
                  Paid {formatPula(paid)} of {formatPula(total)} · owing {formatPula(total - paid)} · due {fmtDate(`${l.due_date}T12:00:00Z`)}
                </p>
                {l.status === "open" && (
                  <ActionForm action={payLayby} submitLabel="Record payment" variant="secondary" className="mt-3 flex flex-wrap items-end gap-2">
                    <input type="hidden" name="id" value={l.id} />
                    <Input name="amount" inputMode="decimal" placeholder="Amount" className="w-28" required />
                    <Select name="method" defaultValue="cash" className="w-40">
                      <option value="cash">Cash</option>
                      <option value="card">Card</option>
                      <option value="orange_money">Orange Money</option>
                      <option value="myzaka">MyZaka</option>
                      <option value="smega">Smega</option>
                      <option value="eft">EFT</option>
                    </Select>
                  </ActionForm>
                )}
                <div className="mt-3 flex flex-wrap gap-2">
                  {l.status === "paid" && (
                    <form action={collectLayby}>
                      <input type="hidden" name="id" value={l.id} />
                      <button className={buttonClass()}>📦 Collected: issue invoice</button>
                    </form>
                  )}
                  {l.sale_id && (
                    <a href={`/app/sales/${l.sale_id}/pdf`} target="_blank" className={buttonClass("secondary")}>
                      Invoice PDF
                    </a>
                  )}
                  {(l.status === "open" || l.status === "paid") && hasRole(current.role, "manager") && (
                    <form action={cancelLayby}>
                      <input type="hidden" name="id" value={l.id} />
                      <button className={buttonClass("danger")}>Cancel</button>
                    </form>
                  )}
                </div>
              </Card>
            );
          })}
        </div>
      )}
    </>
  );
}
