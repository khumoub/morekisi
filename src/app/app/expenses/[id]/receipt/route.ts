import { getSession, hasRole } from "@/lib/auth/session";
import { adminClient } from "@/lib/db/server";

const SAFE = /^(image\/(jpeg|png|webp|heic)|application\/pdf)$/;

/** The receipt photo/PDF of an expense. Staff may open only receipts of expenses they recorded. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { current } = await getSession();
  const { id } = await params;
  const db = adminClient();
  const { data: e } = await db.from("expenses").select("receipt_id, created_by").eq("id", id).eq("business_id", current.businessId).maybeSingle();
  if (!e?.receipt_id || (!hasRole(current.role, "manager") && e.created_by !== current.userId)) return new Response("Not found", { status: 404 });
  const { data: r } = await db.from("receipts").select("mime_type, data").eq("id", e.receipt_id).single();
  if (!r) return new Response("Not found", { status: 404 });
  const hex = String(r.data).replace(/^\\x/, "");
  return new Response(new Uint8Array(Buffer.from(hex, "hex")), {
    // Only known-safe types are served as themselves (never e.g. SVG or HTML).
    headers: { "content-type": SAFE.test(r.mime_type) ? r.mime_type : "application/octet-stream", "cache-control": "private, max-age=3600", "x-content-type-options": "nosniff" },
  });
}
