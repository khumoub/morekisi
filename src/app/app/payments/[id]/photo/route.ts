import { getSession, hasRole } from "@/lib/auth/session";
import { adminClient } from "@/lib/db/server";

const SAFE = /^image\/(jpeg|png|webp|heic)$/;

/** The picture a customer sent as proof of payment, for owners and managers of that business. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { current } = await getSession();
  if (!hasRole(current.role, "manager")) return new Response("Not found", { status: 404 });
  const { id } = await params;
  const db = adminClient();
  const { data: p } = await db.from("payment_proofs").select("receipt_id").eq("id", id).eq("business_id", current.businessId).maybeSingle();
  if (!p) return new Response("Not found", { status: 404 });
  const { data: r } = await db.from("receipts").select("mime_type, data").eq("id", p.receipt_id).eq("business_id", current.businessId).single();
  if (!r) return new Response("Not found", { status: 404 });
  const hex = String(r.data).replace(/^\\x/, "");
  return new Response(new Uint8Array(Buffer.from(hex, "hex")), {
    headers: { "content-type": SAFE.test(r.mime_type) ? r.mime_type : "application/octet-stream", "cache-control": "private, max-age=3600", "x-content-type-options": "nosniff" },
  });
}
