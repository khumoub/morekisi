import { getSession } from "@/lib/auth/session";
import { adminClient } from "@/lib/db/server";

const SAFE = /^image\/(jpeg|png|webp|heic)$/;

/** An intake photo of a job card, for staff of the business that owns the job. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string; photoId: string }> }) {
  const { current } = await getSession();
  const { id, photoId } = await params;
  const db = adminClient();
  const { data: job } = await db.from("job_cards").select("id").eq("id", id).eq("business_id", current.businessId).maybeSingle();
  if (!job) return new Response("Not found", { status: 404 });
  const { data: photo } = await db.from("job_card_photos").select("receipt_id").eq("id", photoId).eq("job_id", id).maybeSingle();
  if (!photo) return new Response("Not found", { status: 404 });
  const { data: r } = await db.from("receipts").select("mime_type, data").eq("id", photo.receipt_id).eq("business_id", current.businessId).single();
  if (!r) return new Response("Not found", { status: 404 });
  const hex = String(r.data).replace(/^\\x/, "");
  return new Response(new Uint8Array(Buffer.from(hex, "hex")), {
    // Only known-safe image types are served as themselves.
    headers: { "content-type": SAFE.test(r.mime_type) ? r.mime_type : "application/octet-stream", "cache-control": "private, max-age=3600", "x-content-type-options": "nosniff" },
  });
}
