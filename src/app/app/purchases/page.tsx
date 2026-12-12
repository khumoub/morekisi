import Link from "next/link";
import { requireRole } from "@/lib/auth/session";
import { adminClient } from "@/lib/db/server";
import { fmtDate } from "@/lib/format-date";
import { formatMoney } from "@/lib/money";
import { ActionForm } from "@/components/action-form";
import { Badge, Card, Field, Input, Notice, PageHeader, Select } from "@/components/ui";
import { createPO, saveSupplier } from "./actions";

export const metadata = { title: "Purchasing · Morekisi" };

const TONE = { draft: "neutral", sent: "amber", received: "green", cancelled: "red" } as const;

export default async function PurchasesPage({ searchParams }: { searchParams: Promise<{ done?: string }> }) {
  const { current } = await requireRole("manager");
  const tz = current.timezone;
  const cur = current.currency;
  const { done } = await searchParams;
  const db = adminClient();
  const [{ data: suppliers }, { data: pos }, { data: low }] = await Promise.all([
    db.from("suppliers").select("id, name, phone, notes").eq("business_id", current.businessId).order("name"),
    db.from("purchase_orders").select("id, po_no, status, total, created_at, suppliers(name)").eq("business_id", current.businessId).order("created_at", { ascending: false }).limit(30),
    db.from("product_stock").select("product_id, name, unit, available, reorder_level").eq("business_id", current.businessId).eq("low_stock", true).eq("track_stock", true).order("name"),
  ]);
  const ids = (low ?? []).map((l) => l.product_id);
  const { data: costs } = ids.length ? await db.from("products").select("id, cost_price").in("id", ids) : { data: [] };
  const costBy = new Map((costs ?? []).map((c) => [c.id, Number(c.cost_price)]));
  // Suggest enough to get back to twice the reorder level
  const suggestions = (low ?? []).map((l) => ({
    ...l,
    qty: Math.max(Math.ceil(Number(l.reorder_level) * 2 - Number(l.available)), 1),
    cost: costBy.get(l.product_id) ?? 0,
  }));

  return (
    <>
      <PageHeader title="Purchasing" description="Reorder from suppliers on WhatsApp. Receiving a purchase order adds the stock and updates cost prices." />
      {done && (
        <div className="mb-6">
          <Notice tone="success">{done}</Notice>
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <h2 className="mb-1 font-semibold">New purchase order</h2>
          <p className="mb-4 text-sm text-neutral-500">Products at or below their reorder level are listed with a suggested quantity. Tick what to order.</p>
          {suggestions.length === 0 ? (
            <p className="text-sm text-neutral-500">Nothing is running low. 🎉</p>
          ) : (
            <ActionForm action={createPO} submitLabel="Create purchase order">
              <Field label="Supplier">
                <Select name="supplier_id" defaultValue="">
                  <option value="">Choose…</option>
                  {(suppliers ?? []).map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </Select>
              </Field>
              <table className="w-full text-sm">
                <thead className="text-left text-neutral-500">
                  <tr>
                    <th className="py-2 font-medium" />
                    <th className="py-2 font-medium">Product</th>
                    <th className="py-2 text-right font-medium">Available</th>
                    <th className="py-2 font-medium">Order qty</th>
                    <th className="py-2 font-medium">Cost each ({cur.symbol})</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-neutral-100 dark:divide-neutral-800">
                  {suggestions.map((s) => (
                    <tr key={s.product_id}>
                      <td className="py-2 pr-2">
                        <input type="hidden" name="product_id" value={s.product_id} />
                        <input type="checkbox" name={`use_${s.product_id}`} defaultChecked className="h-4 w-4 accent-emerald-700" />
                      </td>
                      <td className="py-2">{s.name}</td>
                      <td className="py-2 text-right tabular-nums text-neutral-500">
                        {Number(s.available)} / {Number(s.reorder_level)}
                      </td>
                      <td className="py-2 pl-3">
                        <Input name={`qty_${s.product_id}`} defaultValue={s.qty} inputMode="decimal" className="w-24" />
                      </td>
                      <td className="py-2 pl-3">
                        <Input name={`cost_${s.product_id}`} defaultValue={(s.cost / 100).toFixed(2)} inputMode="decimal" className="w-28" />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <Field label="Note to supplier (optional)">
                <Input name="notes" placeholder="Deliver before Friday" />
              </Field>
            </ActionForm>
          )}
        </Card>

        <Card>
          <h2 className="mb-3 font-semibold">Suppliers</h2>
          <ul className="mb-4 divide-y divide-neutral-100 text-sm dark:divide-neutral-800">
            {(suppliers ?? []).map((s) => (
              <li key={s.id} className="py-2">
                <span className="font-medium">{s.name}</span>
                <span className="block text-xs text-neutral-500">{s.phone ?? "no WhatsApp number"}</span>
              </li>
            ))}
            {(suppliers ?? []).length === 0 && <li className="py-2 text-neutral-500">No suppliers yet.</li>}
          </ul>
          <ActionForm action={saveSupplier} submitLabel="Add supplier" variant="secondary">
            <Input name="name" placeholder="Supplier name" required />
            <Input name="phone" type="tel" placeholder="WhatsApp number" />
          </ActionForm>
        </Card>
      </div>

      <Card className="mt-6">
        <h2 className="mb-3 font-semibold">Purchase orders</h2>
        {(pos ?? []).length === 0 ? (
          <p className="text-sm text-neutral-500">None yet.</p>
        ) : (
          <table className="w-full text-sm">
            <tbody className="divide-y divide-neutral-100 dark:divide-neutral-800">
              {pos!.map((po) => (
                <tr key={po.id}>
                  <td className="py-2 font-medium">
                    <Link href={`/app/purchases/${po.id}`} className="hover:underline">
                      {po.po_no}
                    </Link>
                  </td>
                  <td className="py-2">{(po.suppliers as unknown as { name: string }).name}</td>
                  <td className="py-2 text-neutral-500">{fmtDate(po.created_at, false, tz)}</td>
                  <td className="py-2 text-right tabular-nums">{formatMoney(Number(po.total), cur)}</td>
                  <td className="py-2 text-right">
                    <Badge tone={TONE[po.status as keyof typeof TONE]}>{po.status}</Badge>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
    </>
  );
}
