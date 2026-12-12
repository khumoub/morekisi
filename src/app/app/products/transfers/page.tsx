import Link from "next/link";
import { requireRole } from "@/lib/auth/session";
import { adminClient } from "@/lib/db/server";
import { fmtDate } from "@/lib/format-date";
import { ActionForm } from "@/components/action-form";
import { buttonClass, Card, Field, Input, Notice, PageHeader, Select } from "@/components/ui";
import { createTransfer } from "./actions";

export const metadata = { title: "Transfers · Morekisi" };

const qty = (n: number) => (Number.isInteger(n) ? String(n) : String(Number(n.toFixed(2))));

export default async function TransfersPage({ searchParams }: { searchParams: Promise<{ done?: string }> }) {
  const { current } = await requireRole("manager");
  const tz = current.timezone;
  const { done } = await searchParams;
  const db = adminClient();
  const [{ data: branches }, { data: products }, { data: stock }, { data: transfers }] = await Promise.all([
    db.from("branches").select("id, name, is_main").eq("business_id", current.businessId).eq("active", true).order("is_main", { ascending: false }).order("name"),
    db.from("products").select("id, name, unit").eq("business_id", current.businessId).eq("active", true).eq("track_stock", true).order("name"),
    db.from("branch_stock").select("branch_id, product_id, on_hand").eq("business_id", current.businessId),
    db
      .from("stock_transfers")
      .select("id, transfer_no, created_at, notes, src:branches!stock_transfers_from_branch_fkey(name), dst:branches!stock_transfers_to_branch_fkey(name), by:business_users!stock_transfers_created_by_fkey(name), stock_transfer_items(description, qty)")
      .eq("business_id", current.businessId)
      .order("created_at", { ascending: false })
      .limit(20),
  ]);
  const at = (b: string, p: string) => Number((stock ?? []).find((s) => s.branch_id === b && s.product_id === p)?.on_hand ?? 0);
  const list = branches ?? [];

  return (
    <>
      <PageHeader
        title="Stock transfers"
        description="Move stock between branches. Staff can also send it on WhatsApp: “send 20 cement to Tlokweng” (an owner or manager approves staff transfers)."
        actions={
          <Link href="/app/settings/branches" className={buttonClass("secondary")}>
            Branches
          </Link>
        }
      />
      {done && (
        <div className="mb-6">
          <Notice tone="success">{done}</Notice>
        </div>
      )}
      {list.length < 2 ? (
        <Card>
          <p className="text-sm text-neutral-500">
            Your shop has one branch. The owner can add more under <Link href="/app/settings/branches" className="underline">Branches</Link>.
          </p>
        </Card>
      ) : (
        <div className="grid gap-6 lg:grid-cols-5">
          <Card className="overflow-x-auto lg:col-span-3">
            <ActionForm action={createTransfer} submitLabel="Transfer">
              <div className="grid grid-cols-2 gap-3">
                <Field label="From">
                  <Select name="from" defaultValue={list[0].id}>
                    {list.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field label="To">
                  <Select name="to" defaultValue={list[1].id}>
                    {list.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name}
                      </option>
                    ))}
                  </Select>
                </Field>
              </div>
              <table className="w-full text-sm">
                <thead className="text-left text-neutral-500">
                  <tr className="border-b border-neutral-200 dark:border-neutral-800">
                    <th className="py-2 font-medium">Product</th>
                    {list.map((b) => (
                      <th key={b.id} className="py-2 text-right font-medium">
                        {b.name}
                      </th>
                    ))}
                    <th className="w-28 py-2 pl-3 font-medium">Send</th>
                  </tr>
                </thead>
                <tbody>
                  {(products ?? []).map((p) => (
                    <tr key={p.id} className="border-b border-neutral-100 last:border-0 dark:border-neutral-800">
                      <td className="py-2">
                        {p.name} <span className="text-neutral-500">({p.unit})</span>
                        <input type="hidden" name="product_id" value={p.id} />
                      </td>
                      {list.map((b) => (
                        <td key={b.id} className="py-2 text-right tabular-nums">
                          {qty(at(b.id, p.id))}
                        </td>
                      ))}
                      <td className="py-2 pl-3">
                        <Input name={`qty_${p.id}`} inputMode="decimal" aria-label={`Send ${p.name}`} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <Field label="Note (optional)">
                <Input name="notes" placeholder="Collected by Thabo in the bakkie" />
              </Field>
            </ActionForm>
          </Card>
          <div className="space-y-4 lg:col-span-2">
            <h2 className="font-semibold">Recent transfers</h2>
            {(transfers ?? []).length === 0 && <p className="text-sm text-neutral-500">No transfers yet.</p>}
            {(transfers ?? []).map((t) => (
              <Card key={t.id}>
                <p className="font-medium">
                  {t.transfer_no}: {(t.src as unknown as { name: string }).name} → {(t.dst as unknown as { name: string }).name}
                </p>
                <p className="text-xs text-neutral-500">
                  {fmtDate(t.created_at, true, tz)} · {(t.by as unknown as { name: string } | null)?.name ?? "—"}
                  {t.notes ? ` · ${t.notes}` : ""}
                </p>
                <ul className="mt-1 text-sm">
                  {(t.stock_transfer_items as { description: string; qty: number }[]).map((i) => (
                    <li key={i.description}>
                      {qty(Number(i.qty))} × {i.description}
                    </li>
                  ))}
                </ul>
              </Card>
            ))}
          </div>
        </div>
      )}
    </>
  );
}
