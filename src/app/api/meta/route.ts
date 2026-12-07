import { after, type NextRequest } from "next/server";
import { serverEnv } from "@/lib/env";
import { adminClient } from "@/lib/db/server";
import { parseSocialWebhook } from "@/lib/social/meta";
import { recordSocialEvents } from "@/lib/social/receive";
import { verifySignature } from "@/lib/whatsapp/signature";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Facebook Messenger and Instagram Direct messages for every connected shop.
 * In the Meta app: Messenger → webhooks (object "page", field "messages", "messaging_postbacks")
 * and Instagram → webhooks (field "messages"), both pointing here.
 */
export function GET(req: NextRequest) {
  const p = req.nextUrl.searchParams;
  const env = serverEnv();
  const token = env.META_VERIFY_TOKEN ?? env.WHATSAPP_VERIFY_TOKEN;
  if (p.get("hub.mode") === "subscribe" && p.get("hub.verify_token") === token) {
    return new Response(p.get("hub.challenge") ?? "", { status: 200 });
  }
  return new Response("Forbidden", { status: 403 });
}

export async function POST(req: NextRequest) {
  const env = serverEnv();
  const raw = await req.text();
  if (!verifySignature(raw, req.headers.get("x-hub-signature-256"), env.META_APP_SECRET ?? env.WHATSAPP_APP_SECRET)) {
    return new Response("Invalid signature", { status: 401 });
  }
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return new Response("Bad JSON", { status: 400 });
  }
  const events = parseSocialWebhook(body);
  if (events.length) {
    after(async () => {
      try {
        await recordSocialEvents(adminClient(), events);
      } catch (err) {
        console.error("meta: failed to record messages", err);
      }
    });
  }
  return new Response("OK", { status: 200 });
}
