import { getSession, hasRole } from "@/lib/auth/session";
import { adminClient } from "@/lib/db/server";
import { renderInvoicePdf, type InvoiceData } from "@/lib/pdf/invoice";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { current } = await getSession();
  if (!hasRole(current.role, "manager")) return new Response("Forbidden", { status: 403 });
  const { id } = await params;
  const db = adminClient();
  const { data: po } = await db.from("purchase_orders").select("id, po_no").eq("id", id).eq("business_id", current.businessId).maybeSingle();
  if (!po) return new Response("Not found", { status: 404 });
  const { data } = await db.rpc("purchase_order_data", { p_po: po.id });
  const pdf = await renderInvoicePdf(data as InvoiceData);
  return new Response(new Uint8Array(pdf), { headers: { "Content-Type": "application/pdf", "Content-Disposition": `inline; filename="${po.po_no}.pdf"`, "Cache-Control": "private, no-store" } });
}
