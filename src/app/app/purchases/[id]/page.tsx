import { notFound } from "next/navigation";
import { requireRole } from "@/lib/auth/session";
import { adminClient } from "@/lib/db/server";
import { fmtDate } from "@/lib/format-date";
import { formatMoney } from "@/lib/money";
import { Badge, buttonClass, Card, Input, Notice, PageHeader } from "@/components/ui";
import { cancelPO, receivePO, sendPO } from "../actions";
import { billFromPO } from "../../payables/actions";
import Link from "next/link";

export const metadata = { title: "Purchase order · Morekisi" };

export default async function PurchaseOrderPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ done?: string }> }) {
  const { current } = await requireRole("manager");
  const tz = current.timezone;
  const cur = current.currency;
  const { id } = await params;
  const { done } = await searchParams;
  const db = adminClient();
  const { data: po } = await db
    .from("purchase_orders")
    .select("id, po_no, status, total, notes, created_at, sent_at, received_at, suppliers(name, phone), purchase_order_items(id, description, qty, unit_cost, line_total, received_qty)")
    .eq("id", id)
    .eq("business_id", current.businessId)
    .maybeSingle();
  if (!po) notFound();
  const supplier = po.suppliers as unknown as { name: string; phone: string | null };
  const items = (po.purchase_order_items as { id: number; description: string; qty: number; unit_cost: number; line_total: number; received_qty: number | null }[]).sort((a, b) => a.id - b.id);
  const open = po.status === "draft" || po.status === "sent";
  const { data: bill } = await db.from("supplier_bill_balances").select("id, bill_no, amount, outstanding, due_date").eq("po_id", po.id).maybeSingle();

  return (
    <>
      <PageHeader
        title={`${po.po_no} · ${supplier.name}`}
        description={`${formatMoney(Number(po.total), cur)} at cost · created ${fmtDate(po.created_at, false, tz)}${po.sent_at ? ` · sent ${fmtDate(po.sent_at, false, tz)}` : ""}${po.received_at ? ` · received ${fmtDate(po.received_at, false, tz)}` : ""}`}
        actions={
          <a href={`/app/purchases/${po.id}/pdf`} target="_blank" className={buttonClass("secondary")}>
            PDF
          </a>
        }
      />
      {done && (
        <div className="mb-6">
          <Notice tone="success">{done}</Notice>
        </div>
      )}
      <Card>
        <p className="mb-3">
          <Badge tone={po.status === "received" ? "green" : po.status === "cancelled" ? "red" : po.status === "sent" ? "amber" : "neutral"}>{po.status}</Badge>
          {po.notes && <span className="ml-2 text-sm text-neutral-500">Note: {po.notes}</span>}
        </p>
        <form action={receivePO}>
          <input type="hidden" name="id" value={po.id} />
          <table className="w-full text-sm">
            <thead className="text-left text-neutral-500">
              <tr>
                <th className="py-2 font-medium">Product</th>
                <th className="py-2 text-right font-medium">Ordered</th>
                <th className="py-2 text-right font-medium">Cost</th>
                <th className="py-2 text-right font-medium">Line</th>
                <th className="py-2 pl-4 font-medium">{open ? "Received" : "Received qty"}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-100 dark:divide-neutral-800">
              {items.map((i) => (
                <tr key={i.id}>
                  <td className="py-2">{i.description}</td>
                  <td className="py-2 text-right tabular-nums">{Number(i.qty)}</td>
                  <td className="py-2 text-right tabular-nums">{formatMoney(Number(i.unit_cost), cur)}</td>
                  <td className="py-2 text-right tabular-nums">{formatMoney(Number(i.line_total), cur)}</td>
                  <td className="py-2 pl-4">
                    {open ? <Input name={`recv_${i.id}`} defaultValue={Number(i.qty)} inputMode="decimal" className="w-24" /> : (i.received_qty ?? "—")}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {open && (
            <div className="mt-4 flex flex-wrap gap-2">
              <button className={buttonClass()}>✅ Mark received (adds stock)</button>
            </div>
          )}
        </form>
        {po.status === "received" &&
          (bill ? (
            <p className="mt-4 text-sm">
              Supplier&apos;s bill{bill.bill_no ? ` ${bill.bill_no}` : ""}: {formatMoney(Number(bill.amount), cur)}
              {Number(bill.outstanding) > 0 ? `, ${formatMoney(Number(bill.outstanding), cur)} still to pay by ${bill.due_date}` : ", paid"} ·{" "}
              <Link href="/app/payables" className="underline">
                Bills to pay
              </Link>
            </p>
          ) : (
            <form action={billFromPO} className="mt-4 flex flex-wrap items-end gap-2 border-t border-neutral-100 pt-4 dark:border-neutral-800">
              <input type="hidden" name="id" value={po.id} />
              <label className="text-sm">
                <span className="block text-neutral-500">Their invoice number</span>
                <Input name="bill_no" placeholder="Optional" className="w-40" />
              </label>
              <label className="text-sm">
                <span className="block text-neutral-500">Bill date</span>
                <Input name="bill_date" type="date" className="w-40" />
              </label>
              <button className={buttonClass("secondary")}>Record {supplier.name}&apos;s bill for what was received</button>
            </form>
          ))}
        {open && (
          <div className="mt-3 flex flex-wrap gap-2">
            <form action={sendPO}>
              <input type="hidden" name="id" value={po.id} />
              <button className={buttonClass("secondary")}>{po.status === "sent" ? "Send again on WhatsApp" : `Send to ${supplier.name} on WhatsApp`}</button>
            </form>
            <form action={cancelPO}>
              <input type="hidden" name="id" value={po.id} />
              <button className={buttonClass("danger")}>Cancel</button>
            </form>
          </div>
        )}
      </Card>
    </>
  );
}
