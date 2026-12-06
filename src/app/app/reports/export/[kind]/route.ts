import { requireRole } from "@/lib/auth/session";
import { adminClient } from "@/lib/db/server";
import { EXPORTS, exportCsv, type ExportKind } from "@/lib/reports/export";

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** GET /app/reports/export/sales?from=2026-11-01&to=2026-11-30 (both inclusive) → CSV download. */
export async function GET(req: Request, { params }: { params: Promise<{ kind: string }> }) {
  const { current } = await requireRole("manager");
  const { kind } = await params;
  if (!(kind in EXPORTS)) return new Response("Unknown export", { status: 404 });
  const url = new URL(req.url);
  const from = url.searchParams.get("from") ?? "";
  const to = url.searchParams.get("to") ?? "";
  if (!DATE.test(from) || !DATE.test(to) || from > to) return new Response("Choose a valid date range", { status: 400 });
  const toExclusive = new Date(Date.parse(`${to}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  const { data: b } = await adminClient().from("businesses").select("timezone, slug").eq("id", current.businessId).single();
  const csv = await exportCsv(kind as ExportKind, current.businessId, from, toExclusive, b?.timezone ?? "Africa/Gaborone");
  return new Response(csv, {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="${b?.slug ?? "shop"}-${kind.replace("_", "-")}-${from}-to-${to}.csv"`,
      "cache-control": "private, no-store",
    },
  });
}
