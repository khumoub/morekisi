import { notFound, redirect } from "next/navigation";
import { adminClient } from "@/lib/db/server";
import { formatPula } from "@/lib/money";
import { getGateway } from "@/lib/payments/gateway";
import { applyOnlinePayment } from "@/lib/payments/apply";

/**
 * TEST payment page (PAYMENT_GATEWAY=test only): stands in for a real gateway's checkout so the
 * whole flow can be tried locally. No money moves.
 */
export const metadata = { title: "Test payment · Morekisi" };

async function pay(form: FormData) {
  "use server";
  if (getGateway()?.name !== "test") return;
  const ref = String(form.get("ref"));
  await applyOnlinePayment(ref, String(form.get("method") ?? "card"), `test-${Date.now()}`);
  redirect(`/pay/${ref}`);
}

export default async function TestPayPage({ params }: { params: Promise<{ ref: string }> }) {
  if (getGateway()?.name !== "test") notFound();
  const { ref } = await params;
  const { data: r } = await adminClient().from("payment_requests").select("ref, amount, description, status, businesses(name)").eq("ref", ref).maybeSingle();
  if (!r) notFound();
  const shop = (r.businesses as unknown as { name: string }).name;
  return (
    <main className="mx-auto flex min-h-screen max-w-sm flex-col justify-center px-4">
      <div className="rounded-xl bg-white p-6 shadow-sm ring-1 ring-neutral-200 dark:bg-neutral-900 dark:ring-neutral-800">
        <p className="rounded bg-amber-100 px-2 py-1 text-center text-xs font-semibold text-amber-900">TEST PAYMENT: no real money</p>
        <p className="mt-4 text-sm text-neutral-500">{shop}</p>
        <p className="text-3xl font-semibold tabular-nums">{formatPula(Number(r.amount))}</p>
        <p className="text-sm text-neutral-600 dark:text-neutral-400">for {r.description}</p>
        {r.status === "paid" ? (
          <p className="mt-6 rounded-lg bg-emerald-50 p-3 text-center font-medium text-emerald-800">✅ Paid. Thank you!</p>
        ) : (
          <form action={pay} className="mt-6 space-y-2">
            <input type="hidden" name="ref" value={r.ref} />
            <button name="method" value="card" className="w-full rounded-lg bg-emerald-700 py-2.5 font-medium text-white">Pay with card</button>
            <button name="method" value="orange_money" className="w-full rounded-lg bg-orange-500 py-2.5 font-medium text-white">Pay with Orange Money</button>
          </form>
        )}
      </div>
    </main>
  );
}
