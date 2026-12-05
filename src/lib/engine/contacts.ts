import type { OutboundMessage } from "@/lib/whatsapp/outbound";
import type { Messenger, OutboundFile, Repo } from "./types";

/** Send to any contact of the shop (customer or staff) and log it in their conversation. */
export function contactSender(repo: Repo, messenger: Messenger, businessId: string) {
  return {
    sendTo: async (waId: string, msg: OutboundMessage, sentBy?: string) => {
      const conv = await repo.conversationFor(businessId, waId);
      const result = await messenger.send(waId, msg);
      await repo.logOutbound(businessId, conv.id, waId, msg, result.messageId, sentBy);
      return result.ok;
    },
    sendFileTo: async (waId: string, file: OutboundFile, caption?: string) => {
      const conv = await repo.conversationFor(businessId, waId);
      const result = await messenger.sendFile(waId, file, caption);
      await repo.logOutbound(businessId, conv.id, waId, { type: "document", link: result.url ?? "", filename: file.filename, caption }, result.messageId);
      return result.ok;
    },
  };
}
