"use server";
import { redirect } from "next/navigation";
import { requireRole } from "@/lib/auth/session";
import { sendDailySummary } from "@/lib/reports/send-summary";

export async function sendSummaryNow(): Promise<void> {
  const { current } = await requireRole("manager");
  const sent = await sendDailySummary(current.businessId);
  redirect(`/app/reports?sent=${sent}`);
}
