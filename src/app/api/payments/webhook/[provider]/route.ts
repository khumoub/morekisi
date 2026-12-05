import { getGateway } from "@/lib/payments/gateway";
import { applyOnlinePayment } from "@/lib/payments/apply";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The payment gateway calls this when a customer has paid. */
export async function POST(req: Request, { params }: { params: Promise<{ provider: string }> }) {
  const gateway = getGateway();
  if (!gateway || gateway.name !== (await params).provider) return new Response("Unknown gateway", { status: 404 });
  const paid = await gateway.parseWebhook(req);
  if (!paid) return new Response("Invalid notification", { status: 400 });
  const r = await applyOnlinePayment(paid.ref, paid.method, paid.providerRef);
  return r.ok ? Response.json({ ok: true, already: !!r.already }) : new Response("Unknown payment", { status: 404 });
}
