import { getSession } from "@/lib/auth/session";
import { adminClient } from "@/lib/db/server";
import { supabaseRepo } from "@/lib/db/supabase-repo";
import { userClient } from "@/lib/db/user";
import type { OrderInfo } from "@/lib/engine/types";
import { fmtDate } from "@/lib/format-date";
import { formatPula } from "@/lib/money";
import { feeUnknown, ORDER_STATUS_LABEL } from "@/lib/orders/service";
import { ActionForm } from "@/components/action-form";
import { Badge, Card, Input, Notice, PageHeader, Select } from "@/components/ui";
import { accept, assign, complete, reject, setStatus } from "./actions";

export const metadata = { title: "Orders · Morekisi" };

const TONE: Record<OrderInfo["status"], "neutral" | "green" | "amber" | "red"> = {
  pending_approval: "amber",
  confirmed: "green",
  ready: "green",
  out_for_delivery: "green",
  completed: "neutral",
  rejected: "red",
  cancelled: "red",
};

function OrderCard({ o, drivers }: { o: OrderInfo; drivers: { userId: string; name: string }[] }) {
  const pending = o.status === "pending_approval";
  const active = ["confirmed", "ready", "out_for_delivery"].includes(o.status);
  return (
    <Card>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="font-semibold">
            {o.orderNo} <Badge tone={TONE[o.status]}>{ORDER_STATUS_LABEL[o.status]}</Badge>
          </p>
          <p className="text-sm text-neutral-500">
            {o.customerName}
            {o.customerWaId && ` · +${o.customerWaId}`} · {fmtDate(o.createdAt, true)}
          </p>
        </div>
        <p className="text-xl font-semibold tabular-nums">{formatPula(o.total)}</p>
      </div>
      <ul className="mt-3 text-sm">
        {o.items.map((i, n) => (
          <li key={n} className="flex justify-between">
            <span>
              {i.qty} × {i.description}
            </span>
            <span className="tabular-nums text-neutral-500">{formatPula(i.lineTotal)}</span>
          </li>
        ))}
      </ul>
      <p className="mt-2 text-sm">
        {o.fulfilment === "delivery" ? (
          <>
            🚚 Delivery{o.deliveryArea && ` to ${o.deliveryArea}`}
            {o.deliveryAddress && `: ${o.deliveryAddress}`} ·{" "}
            {feeUnknown(o) ? <Badge tone="amber">fee not set</Badge> : o.deliveryFee ? formatPula(o.deliveryFee) : "free"}
          </>
        ) : (
          "🏪 Collection"
        )}
      </p>
      {o.paidOnline && (
        <p className="mt-1 text-sm">
          <Badge tone="green">💳 paid online</Badge> <span className="text-neutral-500">recorded automatically on delivery</span>
        </p>
      )}
      {o.driverName && <p className="mt-1 text-sm">🧑‍✈️ Driver: {o.driverName}</p>}
      {o.rejectReason && <p className="mt-1 text-sm text-red-700">Reason: {o.rejectReason}</p>}

      {pending && (
        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          <ActionForm action={accept} submitLabel="Accept order" className="space-y-2">
            <input type="hidden" name="id" value={o.id} />
            {feeUnknown(o) && <Input name="fee" inputMode="decimal" placeholder="Delivery fee, e.g. 150" required />}
          </ActionForm>
          <ActionForm action={reject} submitLabel="Reject" variant="danger" className="space-y-2">
            <input type="hidden" name="id" value={o.id} />
            <Input name="reason" placeholder="Reason, e.g. out of stock" required />
          </ActionForm>
        </div>
      )}
      {active && o.fulfilment === "delivery" && o.status !== "out_for_delivery" && drivers.length > 0 && (
        <ActionForm action={assign} submitLabel={o.driverId ? "Change driver" : "Assign driver"} variant="secondary" className="mt-4 flex items-end gap-2">
          <input type="hidden" name="id" value={o.id} />
          <Select name="driver" defaultValue={o.driverId ?? ""} className="w-48">
            <option value="">Choose driver…</option>
            {drivers.map((d) => (
              <option key={d.userId} value={d.userId}>
                {d.name}
              </option>
            ))}
          </Select>
        </ActionForm>
      )}
      {active && (
        <div className="mt-4 flex flex-wrap items-end gap-3">
          {o.status !== "ready" && o.status !== "out_for_delivery" && (
            <ActionForm action={setStatus} submitLabel="📦 Ready" variant="secondary" className="">
              <input type="hidden" name="id" value={o.id} />
              <input type="hidden" name="status" value="ready" />
            </ActionForm>
          )}
          {o.fulfilment === "delivery" && o.status !== "out_for_delivery" && (
            <ActionForm action={setStatus} submitLabel="🚚 Out for delivery" variant="secondary" className="">
              <input type="hidden" name="id" value={o.id} />
              <input type="hidden" name="status" value="out_for_delivery" />
            </ActionForm>
          )}
          <ActionForm action={complete} submitLabel={o.fulfilment === "delivery" ? "✅ Delivered" : "✅ Collected"} className="flex items-end gap-2">
            <input type="hidden" name="id" value={o.id} />
            <Select name="method" defaultValue="cash" className="w-44">
              <option value="cash">Paid cash</option>
              <option value="card">Paid card</option>
              <option value="orange_money">Paid Orange Money</option>
              <option value="myzaka">Paid MyZaka</option>
              <option value="smega">Paid Smega</option>
              <option value="eft">Paid EFT</option>
              <option value="credit">On account</option>
            </Select>
          </ActionForm>
          <ActionForm action={setStatus} submitLabel="Cancel order" variant="danger" className="">
            <input type="hidden" name="id" value={o.id} />
            <input type="hidden" name="status" value="cancelled" />
          </ActionForm>
        </div>
      )}
      {o.saleId && (
        <p className="mt-3 text-sm">
          <a href={`/app/sales/${o.saleId}/pdf`} target="_blank" className="text-emerald-700 underline">
            Invoice PDF
          </a>
        </p>
      )}
    </Card>
  );
}

export default async function OrdersPage({ searchParams }: { searchParams: Promise<{ done?: string }> }) {
  const { current } = await getSession();
  const { done } = await searchParams;
  // List the shop's orders as the signed-in user (RLS), then load full details server-side.
  const db = await userClient();
  const { data: rows } = await db
    .from("orders")
    .select("id, status")
    .eq("business_id", current.businessId)
    .order("created_at", { ascending: false })
    .limit(60);
  const repo = supabaseRepo(adminClient());
  const orders = (await Promise.all((rows ?? []).map((r) => repo.orderById(r.id)))).filter((o): o is OrderInfo => o !== null);
  const drivers = (await repo.staffToAlert(current.businessId, ["driver"])).map((d) => ({ userId: d.userId, name: d.name }));

  const waiting = orders.filter((o) => o.status === "pending_approval");
  const active = orders.filter((o) => ["confirmed", "ready", "out_for_delivery"].includes(o.status));
  const closed = orders.filter((o) => ["completed", "rejected", "cancelled"].includes(o.status)).slice(0, 20);

  return (
    <>
      <PageHeader
        title="Orders"
        description="Customer orders from WhatsApp. Every action here also updates the customer on WhatsApp."
      />
      {done && (
        <div className="mb-6">
          <Notice tone="success">{done}</Notice>
        </div>
      )}
      {orders.length === 0 && (
        <Card>
          <p className="text-sm text-neutral-500">No orders yet. Customers order by messaging your WhatsApp number.</p>
        </Card>
      )}
      {waiting.length > 0 && (
        <section className="mb-8">
          <h2 className="mb-3 font-semibold">Waiting for approval ({waiting.length})</h2>
          <div className="grid gap-4 lg:grid-cols-2">{waiting.map((o) => <OrderCard key={o.id} o={o} drivers={drivers} />)}</div>
        </section>
      )}
      {active.length > 0 && (
        <section className="mb-8">
          <h2 className="mb-3 font-semibold">In progress ({active.length})</h2>
          <div className="grid gap-4 lg:grid-cols-2">{active.map((o) => <OrderCard key={o.id} o={o} drivers={drivers} />)}</div>
        </section>
      )}
      {closed.length > 0 && (
        <section>
          <h2 className="mb-3 font-semibold">Recent</h2>
          <div className="grid gap-4 lg:grid-cols-2">{closed.map((o) => <OrderCard key={o.id} o={o} drivers={drivers} />)}</div>
        </section>
      )}
    </>
  );
}
