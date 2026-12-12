import { notFound, redirect } from "next/navigation";
import { adminClient } from "@/lib/db/server";
import { BWP, formatMoney } from "@/lib/money";
import { currencyOf } from "@/lib/countries";
import { getGateway } from "@/lib/payments/gateway";
import { applyOnlinePayment } from "@/lib/payments/apply";
import { confirmOrangePayment } from "@/lib/payments/orange-money-service";

/**
 * Where a customer lands after paying (Orange Money returns here), and the TEST checkout
 * (PAYMENT_GATEWAY=test) that stands in for a real gateway locally. No money moves in test mode.
 */
export const metadata = { title: "Payment · Morekisi" };
export const dynamic = "force-dynamic";

async function pay(form: FormData) {
  "use server";
  if (getGateway()?.name !== "test") return;
  const ref = String(form.get("ref"));
  const { data: r } = await adminClient().from("payment_requests").select("provider").eq("ref", ref).maybeSingle();
  if (r?.provider !== "test") return;
  await applyOnlinePayment(ref, String(form.get("method") ?? "card"), `test-${Date.now()}`);
  redirect(`/pay/${ref}`);
}

export default async function PayPage({ params, searchParams }: { params: Promise<{ ref: string }>; searchParams: Promise<{ cancelled?: string }> }) {
  const { ref } = await params;
  const { cancelled } = await searchParams;
  const db = adminClient();
  const select = "ref, amount, description, status, provider, kind, url, businesses(name, country)";
  let { data: r } = await db.from("payment_requests").select(select).eq("ref", ref).maybeSingle();
  if (!r) notFound();
  if (r.provider === "test" && getGateway()?.name !== "test") notFound();

  // Back from Orange Money: ask Orange straight away rather than waiting for its notification
  if (r.provider === "orange_money" && r.status === "pending") {
    const c = await confirmOrangePayment(db, { ref }).catch(() => null);
    if (c?.state === "paid" && !c.already) await applyOnlinePayment(ref, "orange_money", c.txnid);
    ({ data: r } = await db.from("payment_requests").select(select).eq("ref", ref).maybeSingle());
    if (!r) notFound();
  }
  const biz = r.businesses as unknown as { name: string; country: string };
  const shop = biz.name;
  // a subscription is Morekisi's own price, in Pula
  const cur = r.kind === "subscription" ? BWP : currencyOf(biz.country);
  const waiting = r.provider === "orange_money" && r.status === "pending" && !cancelled;

  return (
    <main className="mx-auto flex min-h-screen max-w-sm flex-col justify-center px-4">
      {waiting && <meta httpEquiv="refresh" content="5" />}
      <div className="rounded-xl bg-white p-6 shadow-sm ring-1 ring-neutral-200 dark:bg-neutral-900 dark:ring-neutral-800">
        {r.provider === "test" && <p className="rounded bg-amber-100 px-2 py-1 text-center text-xs font-semibold text-amber-900">TEST PAYMENT: no real money</p>}
        <p className="mt-4 text-sm text-neutral-500">{r.kind === "subscription" ? `Morekisi subscription · ${shop}` : shop}</p>
        <p className="text-3xl font-semibold tabular-nums">{formatMoney(Number(r.amount), cur)}</p>
        <p className="text-sm text-neutral-600 dark:text-neutral-400">for {r.description}</p>
        {r.status === "paid" ? (
          <p className="mt-6 rounded-lg bg-emerald-50 p-3 text-center font-medium text-emerald-800">✅ Paid. Thank you!</p>
        ) : r.status === "cancelled" ? (
          <p className="mt-6 rounded-lg bg-red-50 p-3 text-center text-sm text-red-800">This payment didn&apos;t go through. Ask the shop for a new payment link.</p>
        ) : r.provider === "test" ? (
          <form action={pay} className="mt-6 space-y-2">
            <input type="hidden" name="ref" value={r.ref} />
            <button name="method" value="card" className="w-full rounded-lg bg-emerald-700 py-2.5 font-medium text-white">
              Pay with card
            </button>
            <button name="method" value="orange_money" className="w-full rounded-lg bg-orange-500 py-2.5 font-medium text-white">
              Pay with Orange Money
            </button>
          </form>
        ) : cancelled ? (
          <div className="mt-6 space-y-3 text-center">
            <p className="text-sm text-neutral-600 dark:text-neutral-400">You left Orange Money before paying.</p>
            {r.url && (
              <a href={r.url} className="block w-full rounded-lg bg-orange-500 py-2.5 font-medium text-white">
                Try again with Orange Money
              </a>
            )}
          </div>
        ) : (
          <div className="mt-6 space-y-3 text-center">
            <p className="text-sm text-neutral-600 dark:text-neutral-400">⏳ Waiting for Orange Money to confirm your payment. This page updates by itself.</p>
            {r.url && (
              <a href={r.url} className="block text-sm text-orange-600 underline">
                Haven&apos;t paid yet? Open Orange Money
              </a>
            )}
          </div>
        )}
      </div>
    </main>
  );
}
