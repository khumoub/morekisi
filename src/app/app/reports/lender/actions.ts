"use server";
import { revalidatePath } from "next/cache";
import { requireRole } from "@/lib/auth/session";
import { adminClient } from "@/lib/db/server";

/** Withdraws a report: its verification link stops showing the figures. */
export async function revokeReport(form: FormData): Promise<void> {
  const { current } = await requireRole("owner");
  await adminClient()
    .from("business_reports")
    .update({ revoked_at: new Date().toISOString() })
    .eq("business_id", current.businessId)
    .eq("id", String(form.get("id") ?? ""))
    .is("revoked_at", null);
  revalidatePath("/app/reports/lender");
}
