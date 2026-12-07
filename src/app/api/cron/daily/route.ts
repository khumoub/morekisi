import type { NextRequest } from "next/server";
import { sendDueReminders, sendDueSummaries } from "@/lib/reports/send-summary";
import { sendDueStockAlerts } from "@/lib/crm/stock-alerts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Evening summaries, payment reminders and back-in-stock messages. Call it regularly (e.g. hourly) with `Authorization: Bearer $CRON_SECRET`;
 * each shop gets its summary once a day, after its "evening summary time" (Settings).
 * Vercel Cron sends that header automatically when CRON_SECRET is set (see vercel.json).
 */
export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get("authorization") !== `Bearer ${secret}`) {
    return new Response("Unauthorized", { status: 401 });
  }
  const [summaries, reminders, stockAlerts] = [await sendDueSummaries(), await sendDueReminders(), await sendDueStockAlerts()];
  return Response.json({ summaries, reminders, stockAlerts });
}
