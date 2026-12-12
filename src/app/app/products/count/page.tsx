import Link from "next/link";
import { requireRole } from "@/lib/auth/session";
import { adminClient } from "@/lib/db/server";
import { fmtDate } from "@/lib/format-date";
import { formatMoney } from "@/lib/money";
import type { Currency } from "@/lib/countries";
import { ActionForm } from "@/components/action-form";
import { Badge, Card, Input, Notice, PageHeader } from "@/components/ui";
import { submitCount } from "./actions";

export const metadata = { title: "Stock count · Morekisi" };

const qty = (n: number) => (Number.isInteger(n) ? String(n) : String(Number(n.toFixed(2))));
const signed = (n: number) => (n > 0 ? `+${qty(n)}` : n < 0 ? `−${qty(-n)}` : "0");
const money = (n: number, cur: Currency) => (n < 0 ? `−${formatMoney(-n, cur)}` : n > 0 ? `+${formatMoney(n, cur)}` : formatMoney(0, cur));

export default async function StockCountPage({ searchParams }: { searchParams: Promise<{ done?: string; branch?: string }> }) {
  const { current } = await requireRole("manager");
  const tz = current.timezone;
  const cur = current.currency;
  const { done, branch: wanted } = await searchParams;
  const db = adminClient();
  const { data: branches } = await db.from("branches").select("id, name").eq("business_id", current.businessId).eq("active", true).order("is_main", { ascending: false }).order("name");
  const branch = (branches ?? []).find((b) => b.id === wanted) ?? (branches ?? [])[0];
  const [{ data: active }, { data: stock }, { data: atBranch }, { data: counts }] = await Promise.all([
    db.from("products").select("id").eq("business_id", current.businessId).eq("active", true).eq("track_stock", true),
    db.from("product_stock").select("product_id, name, unit, on_hand").eq("business_id", current.businessId).eq("track_stock", true).order("name"),
    db.from("branch_stock").select("product_id, on_hand").eq("branch_id", branch?.id ?? ""),
    db
      .from("stock_counts")
      .select("id, count_no, lines, lines_changed, variance_value, channel, created_at, counter:business_users!stock_counts_counted_by_fkey(name), approver:business_users!stock_counts_approved_by_fkey(name), stock_count_items(description, system_qty, counted_qty, variance)")
      .eq("business_id", current.businessId)
      .order("created_at", { ascending: false })
      .limit(20),
  ]);
  const activeIds = new Set((active ?? []).map((p) => p.id));
  // System quantities at the chosen branch
  const products = (stock ?? [])
    .filter((p) => activeIds.has(p.product_id))
    .map((p) => ({ ...p, on_hand: Number((atBranch ?? []).find((s) => s.product_id === p.product_id)?.on_hand ?? 0) }));
  const justDone = done ? counts?.find((c) => c.id === done) : null;

  return (
    <>
      <PageHeader
        title="Stock count"
        description="Count what's on the shelves (including goods set aside for orders and lay-byes) and enter the numbers. Leave products you didn't count empty. Staff can also send counts on WhatsApp: “count: cement 48, rebar y12 30”."
      />
      {justDone && (
        <div className="mb-6">
          <Notice tone="success">
            {justDone.count_no} saved: {justDone.lines_changed} of {justDone.lines} products adjusted. Difference at cost: {money(Number(justDone.variance_value), cur)}.
          </Notice>
        </div>
      )}
      <div className="grid gap-6 lg:grid-cols-5">
        <Card className="lg:col-span-3">
          {products.length === 0 ? (
            <p className="text-sm text-neutral-500">
              No stock-tracked products yet. <Link href="/app/products/new" className="underline">Add products</Link> first.
            </p>
          ) : (
            <ActionForm action={submitCount} submitLabel="Apply count">
              {(branches ?? []).length > 1 && (
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <span>Counting at:</span>
                  {branches!.map((b) => (
                    <Link
                      key={b.id}
                      href={`/app/products/count?branch=${b.id}`}
                      className={`rounded-lg px-3 py-1 ${b.id === branch?.id ? "bg-emerald-700 text-white" : "ring-1 ring-neutral-200 dark:ring-neutral-800"}`}
                    >
                      {b.name}
                    </Link>
                  ))}
                </div>
              )}
              <input type="hidden" name="branch_id" value={branch?.id ?? ""} />
              <table className="w-full text-sm">
                <thead className="text-left text-neutral-500">
                  <tr className="border-b border-neutral-200 dark:border-neutral-800">
                    <th className="py-2 font-medium">Product</th>
                    <th className="py-2 text-right font-medium">System</th>
                    <th className="w-32 py-2 pl-3 font-medium">Counted</th>
                  </tr>
                </thead>
                <tbody>
                  {products.map((p) => (
                    <tr key={p.product_id} className="border-b border-neutral-100 last:border-0 dark:border-neutral-800">
                      <td className="py-2">
                        {p.name} <span className="text-neutral-500">({p.unit})</span>
                        <input type="hidden" name="product_id" value={p.product_id} />
                      </td>
                      <td className="py-2 text-right tabular-nums text-neutral-500">{qty(Number(p.on_hand))}</td>
                      <td className="py-2 pl-3">
                        <Input name={`count_${p.product_id}`} inputMode="decimal" aria-label={`Counted ${p.name}`} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </ActionForm>
          )}
        </Card>

        <div className="space-y-4 lg:col-span-2">
          <h2 className="font-semibold">Recent counts</h2>
          {(counts ?? []).length === 0 && <p className="text-sm text-neutral-500">No counts yet.</p>}
          {(counts ?? []).map((c) => {
            const items = (c.stock_count_items as { description: string; system_qty: number; counted_qty: number; variance: number }[]).filter((i) => Number(i.variance) !== 0);
            const value = Number(c.variance_value);
            return (
              <Card key={c.id}>
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="font-medium">{c.count_no}</p>
                    <p className="text-xs text-neutral-500">
                      {fmtDate(c.created_at, false, tz)} · {(c.counter as unknown as { name: string } | null)?.name ?? "—"}
                      {c.approver ? ` · approved by ${(c.approver as unknown as { name: string }).name}` : ""} · {c.channel === "whatsapp" ? "WhatsApp" : "dashboard"}
                    </p>
                  </div>
                  <Badge tone={value < 0 ? "red" : value > 0 ? "amber" : "green"}>{money(value, cur)}</Badge>
                </div>
                <p className="mt-2 text-sm">
                  {c.lines} counted, {c.lines_changed} adjusted
                </p>
                {items.length > 0 && (
                  <ul className="mt-1 text-sm text-neutral-600 dark:text-neutral-400">
                    {items.map((i) => (
                      <li key={i.description}>
                        {i.description}: {qty(Number(i.system_qty))} → {qty(Number(i.counted_qty))} ({signed(Number(i.variance))})
                      </li>
                    ))}
                  </ul>
                )}
              </Card>
            );
          })}
        </div>
      </div>
    </>
  );
}
