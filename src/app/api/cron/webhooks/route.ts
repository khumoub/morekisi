import type { NextRequest } from "next/server";
import { cleanUpWebhooks, dispatchWebhooks } from "@/lib/webhooks/dispatch";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Sends webhook deliveries that are due, including retries. Call it every minute with
 * `Authorization: Bearer $CRON_SECRET` (vercel.json does). Events from API calls, the counter and
 * WhatsApp are also sent straight away; this catches everything else and the retries.
 */
export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get("authorization") !== `Bearer ${secret}`) {
    return new Response("Unauthorized", { status: 401 });
  }
  const result = await dispatchWebhooks();
  if (new Date().getUTCMinutes() === 0) await cleanUpWebhooks();
  return Response.json(result);
}
