import { requireRole } from "@/lib/auth/session";
import { adminClient } from "@/lib/db/server";
import { renderLenderPdf } from "@/lib/pdf/lender";
import { lenderReport, recordLenderReport, verifyUrl } from "@/lib/reports/lender-data";

/** POST (a form, so link prefetching never creates codes): the PDF, with a new verification code. */
export async function POST(req: Request) {
  const { current } = await requireRole("owner");
  const form = await req.formData();
  const months = form.get("months") === "6" ? 6 : 12;
  const report = await lenderReport(current.businessId, months);
  const code = await recordLenderReport(current.businessId, current.userId, report);
  const pdf = await renderLenderPdf(report, code, verifyUrl(code));
  const { data: b } = await adminClient().from("businesses").select("slug").eq("id", current.businessId).single();
  return new Response(new Uint8Array(pdf), {
    headers: {
      "content-type": "application/pdf",
      "content-disposition": `attachment; filename="${b?.slug ?? "business"}-performance-report-${report.generatedAt.slice(0, 10)}.pdf"`,
      "cache-control": "private, no-store",
    },
  });
}
