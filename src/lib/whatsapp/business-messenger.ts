import "server-only";
import { adminClient } from "@/lib/db/server";
import { supabaseRepo } from "@/lib/db/supabase-repo";
import { contactSender } from "@/lib/engine/contacts";
import type { Messenger } from "@/lib/engine/types";
import { simulatorEnabled } from "@/lib/simulator";
import { sendMessage, uploadMedia, type SendConfig } from "./outbound";
import { tokenFor } from "./tokens";

/**
 * Lets server code outside the webhook (dashboard actions, scheduled jobs) message a shop's
 * customers and staff from the shop's WhatsApp number, logging every message in the conversation.
 * With the chat simulator on (local development), nothing is sent to Meta: messages are only logged.
 */
export async function businessContacts(businessId: string) {
  const db = adminClient();
  const repo = supabaseRepo(db);
  const { data: account } = await db
    .from("wa_accounts")
    .select("phone_number_id")
    .eq("business_id", businessId)
    .eq("active", true)
    .maybeSingle();

  let messenger: Messenger;
  if (simulatorEnabled()) {
    messenger = {
      send: async () => ({ ok: true, messageId: `sim-${crypto.randomUUID()}` }),
      sendFile: async (_to, file) => ({ ok: true, messageId: `sim-${crypto.randomUUID()}`, url: `data:${file.mimeType};base64,${file.data.toString("base64")}` }),
    };
  } else if (!account) {
    messenger = { send: async () => ({ ok: false }), sendFile: async () => ({ ok: false }) };
  } else {
    const config = async (): Promise<SendConfig> => ({
      phoneNumberId: account.phone_number_id,
      accessToken: await tokenFor(db, account.phone_number_id, process.env.WHATSAPP_ACCESS_TOKEN),
      apiVersion: process.env.WHATSAPP_API_VERSION ?? "v23.0",
    });
    messenger = {
      send: async (to, msg) => sendMessage(await config(), to, msg),
      sendFile: async (to, file, caption) => {
        const cfg = await config();
        const up = await uploadMedia(cfg, file);
        if (!up.ok) return { ok: false };
        return sendMessage(cfg, to, { type: "document", id: up.id, filename: file.filename, caption });
      },
    };
  }
  return { repo, connected: !!account, ...contactSender(repo, messenger, businessId) };
}
