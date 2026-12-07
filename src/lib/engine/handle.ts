import type { InboundMessage } from "@/lib/whatsapp/inbound";
import type { LlmProvider } from "@/lib/ai/provider";
import type { SpeechToText } from "@/lib/stt";
import { toE164 } from "@/lib/phone";
import { handleOffice } from "@/lib/office";
import { handleStore } from "@/lib/store";
import { handleDriver } from "@/lib/driver";
import { contactSender } from "./contacts";
import type { Context, Messenger, Party, Repo, WaAccount } from "./types";

export type HandleOutcome =
  | "unknown_number" // message to a number no shop has connected
  | "duplicate" // Meta retry of a message we already processed
  | "human_mode" // a person is handling this conversation; bot stays quiet
  | "paused" // the shop's subscription has ended; nothing is processed
  | "office"
  | "store";

export interface EngineDeps {
  repo: Repo;
  messengerFor: (account: WaAccount) => Messenger;
  ai: LlmProvider | null;
  /** Speech-to-text for voice notes (null: ask people to type). */
  stt?: SpeechToText | null;
  now?: () => Date;
}

/**
 * Entry point for every inbound WhatsApp message:
 * find the shop → who is writing (staff or customer) → log → route to back office or storefront.
 */
export async function handleInbound(deps: EngineDeps, incoming: InboundMessage): Promise<HandleOutcome> {
  let message = incoming;
  const { repo } = deps;
  const found = await repo.findAccount(message.phoneNumberId);
  if (!found) return "unknown_number";
  const { business, account } = found;

  const phone = toE164(`+${message.from}`);
  const staff = phone ? await repo.findStaff(business.id, phone) : null;

  const party: Party = staff
    ? { kind: "staff", user: staff }
    : {
        kind: "customer",
        customer: await repo.getOrCreateCustomer(business.id, message.from, message.profileName),
      };

  const conversation = await repo.getOrCreateConversation(business.id, message.from, party);
  const isNew = await repo.logInbound(business.id, message, party, conversation.id);
  if (!isNew) return "duplicate";
  await repo.updateConversation(conversation.id, { inbound: true });

  const messenger = deps.messengerFor(account);
  // A paused shop: customers' messages wait in the inbox; staff are told why the bot isn't answering.
  if (business.paused) {
    if (party.kind === "staff") {
      const msg = { type: "text" as const, text: pausedNotice(business.name, party.user.role) };
      const result = await messenger.send(message.from, msg);
      await repo.logOutbound(business.id, conversation.id, message.from, msg, result.messageId);
    }
    return "paused";
  }


  // Voice notes become text first, so everything after works exactly as for a typed message
  let heard: string | null = null;
  if (message.content.kind === "audio" && deps.stt && messenger.downloadMedia) {
    try {
      const audio = await messenger.downloadMedia(message.content.mediaId);
      if (audio) {
        const hint = (await repo.catalogue(business.id)).map((p) => p.name).join(", ");
        heard = (await deps.stt.transcribe(audio.data, audio.mimeType, `${business.name}. Products: ${hint}`)) || null;
      }
    } catch (err) {
      console.error("voice note transcription failed", err);
    }
    if (heard) {
      await repo.setInboundText(message.messageId, `🎙️ ${heard}`);
      message = { ...message, content: { kind: "text", text: heard } };
    }
  }

  if (conversation.mode === "human" && party.kind === "customer") return "human_mode";

  const contacts = contactSender(repo, messenger, business.id);
  const ctx: Context = {
    repo,
    business,
    conversation,
    party,
    message,
    ai: meteredAi(deps, business),
    now: deps.now?.() ?? new Date(),
    reply: async (msg) => {
      const result = await messenger.send(message.from, msg);
      await repo.logOutbound(business.id, conversation.id, message.from, msg, result.messageId);
    },
    replyFile: async (file, caption) => {
      const result = await messenger.sendFile(message.from, file, caption);
      await repo.logOutbound(
        business.id,
        conversation.id,
        message.from,
        { type: "document", link: result.url ?? "", filename: file.filename, caption },
        result.messageId,
      );
    },
    sendTo: (waId, msg) => contacts.sendTo(waId, msg),
    sendFileTo: (waId, file, caption) => contacts.sendFileTo(waId, file, caption),
    downloadMedia: messenger.downloadMedia ? (mediaId) => messenger.downloadMedia!(mediaId) : undefined,
  };

  if (heard) await ctx.reply({ type: "text", text: `🎙️ _I heard: “${heard}”_` });

  if (party.kind === "staff" && party.user.role === "driver") {
    await handleDriver(ctx);
    return "office";
  }

  const asShop = party.kind === "customer" || conversation.state.staffTestingShop === true;
  if (asShop) {
    await handleStore(ctx);
    return "store";
  }
  await handleOffice(ctx);
  return "office";
}

function pausedNotice(shop: string, role: string): string {
  const url = `${(process.env.APP_URL ?? "http://localhost:3000").replace(/\/$/, "")}/billing`;
  return role === "owner"
    ? `⏸️ Morekisi is paused for *${shop}*: the free trial or subscription has ended. Your data is safe.\n\nRenew here to switch everything back on: ${url}`
    : `⏸️ Morekisi is paused for *${shop}*. Please ask the owner to renew the subscription.`;
}

/** The shop's AI, counted against its monthly allowance — or none once the allowance is used up. */
function meteredAi(deps: EngineDeps, business: { id: string; aiAllowed?: boolean }): LlmProvider | null {
  const ai = deps.ai;
  if (!ai || business.aiAllowed === false) return null;
  const record = deps.repo.recordAiUsage;
  if (!record) return ai;
  const count = () => record.call(deps.repo, business.id).catch((err) => console.error("ai usage not recorded", err));
  return {
    name: ai.name,
    readsImages: ai.readsImages,
    json: async (req) => {
      await count();
      return ai.json(req);
    },
    text: async (req) => {
      await count();
      return ai.text(req);
    },
  };
}
