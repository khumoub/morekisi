import type { NextRequest } from "next/server";
import { sendDueReminders, sendDueSummaries } from "@/lib/reports/send-summary";
import { sendDueStockAlerts } from "@/lib/crm/stock-alerts";
import { sendAllowanceWarnings } from "@/lib/billing/allowance";
import { sendBookingReminders } from "@/lib/bookings/service";
import { sendGroupReminders } from "@/lib/groups/reminders";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Evening summaries, payment reminders, back-in-stock messages, message-allowance warnings, booking reminders and contribution reminders for groups. Call it regularly (e.g. hourly) with `Authorization: Bearer $CRON_SECRET`;
 * each shop gets its summary once a day, after its "evening summary time" (Settings).
 * Vercel Cron sends that header automatically when CRON_SECRET is set (see vercel.json).
 */
export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get("authorization") !== `Bearer ${secret}`) {
    return new Response("Unauthorized", { status: 401 });
  }
  const [summaries, reminders, stockAlerts, allowanceWarnings, bookings, groups] = [
    await sendDueSummaries(),
    await sendDueReminders(),
    await sendDueStockAlerts(),
    await sendAllowanceWarnings(),
    await sendBookingReminders(),
    await sendGroupReminders(),
  ];
  return Response.json({ summaries, reminders, stockAlerts, allowanceWarnings, bookings, groups });
}
