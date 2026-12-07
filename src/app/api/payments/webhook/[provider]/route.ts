import { getGateway } from "@/lib/payments/gateway";
import { applyOnlinePayment } from "@/lib/payments/apply";
import { adminClient } from "@/lib/db/server";
import { parseNotification } from "@/lib/payments/orange-money";
import { confirmOrangePayment } from "@/lib/payments/orange-money-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The payment gateway calls this when a customer has paid. */
export async function POST(req: Request, { params }: { params: Promise<{ provider: string }> }) {
  const provider = (await params).provider;
  if (provider === "orange_money") return orangeMoney(req);
  const gateway = getGateway();
  if (!gateway || gateway.name !== provider) return new Response("Unknown gateway", { status: 404 });
  const paid = await gateway.parseWebhook(req);
  if (!paid) return new Response("Invalid notification", { status: 400 });
  const r = await applyOnlinePayment(paid.ref, paid.method, paid.providerRef);
  return r.ok ? Response.json({ ok: true, already: !!r.already }) : new Response("Unknown payment", { status: 404 });
}

/**
 * Orange Money notification. It's matched by the notif_token Orange gave us when the payment started
 * (so nobody can invent one), and the payment is confirmed with Orange's status check before it counts.
 */
async function orangeMoney(req: Request) {
  const note = parseNotification(await req.json().catch(() => null));
  if (!note) return new Response("Invalid notification", { status: 400 });
  const r = await confirmOrangePayment(adminClient(), { notifToken: note.notifToken });
  if (r.state === "unknown" && !r.ref) return new Response("Unknown payment", { status: 404 });
  if (r.state === "paid" && !r.already) await applyOnlinePayment(r.ref, "orange_money", r.txnid);
  return Response.json({ ok: true, state: r.state });
}
