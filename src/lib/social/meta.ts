/**
 * Facebook Messenger and Instagram Direct: webhook parsing and the rules for replying.
 * Pure (no network), so it can be tested and used on both server and client.
 *
 * Webhooks: object "page" (Messenger) or "instagram"; each entry.messaging[] item is one event.
 * entry.id is the Page id (Messenger) or the Instagram account id (Instagram).
 */

export type SocialPlatform = "messenger" | "instagram";
export type Channel = "whatsapp" | SocialPlatform;

export interface SocialEvent {
  platform: SocialPlatform;
  /** entry.id: the Page id or Instagram account id the message was sent to / from. */
  accountId: string;
  /** The customer's page-scoped id (PSID) or Instagram-scoped id (IGSID). */
  person: string;
  mid: string;
  /** "in" from the customer; "out" an echo of something the shop sent (also from Meta's own apps). */
  direction: "in" | "out";
  text: string;
  payload: Record<string, unknown>;
  at: Date;
}

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" ? (v as Obj) : {});
const str = (v: unknown): string | null => (typeof v === "string" && v ? v : typeof v === "number" ? String(v) : null);

const ATTACHMENT_LABEL: Record<string, string> = {
  image: "📷 Photo",
  video: "🎥 Video",
  audio: "🎤 Voice message",
  file: "📎 File",
  location: "📍 Location",
  share: "🔗 Shared a post",
  story_mention: "📣 Mentioned you in their story",
  ig_reel: "🎬 Shared a reel",
  reel: "🎬 Shared a reel",
  fallback: "🔗 Link",
};

/** Turns one messaging[] item into text for the inbox, or null for things that aren't messages. */
function describe(item: Obj): { mid: string; text: string; echo: boolean } | null {
  const message = obj(item.message);
  if (item.message) {
    const mid = str(message.mid);
    if (!mid || message.is_deleted || message.is_unsupported) return null;
    const parts: string[] = [];
    if (obj(obj(message.reply_to).story).id || obj(obj(message.reply_to).story).url) parts.push("↩️ Replied to your story:");
    const text = str(message.text);
    if (text) parts.push(text);
    const atts = Array.isArray(message.attachments) ? message.attachments.map(obj) : [];
    for (const a of atts) {
      const label = ATTACHMENT_LABEL[String(a.type)] ?? "📎 Attachment";
      const url = str(obj(a.payload).url);
      parts.push(url ? `${label}: ${url}` : label);
    }
    if (!parts.length) return null;
    return { mid, text: parts.join("\n"), echo: message.is_echo === true };
  }
  // A tapped button (Get Started, ice breakers, persistent menu)
  const postback = obj(item.postback);
  if (item.postback) {
    const mid = str(postback.mid) ?? `postback.${str(obj(item.sender).id)}.${str(item.timestamp)}`;
    const title = str(postback.title) ?? str(postback.payload) ?? "Button";
    return { mid, text: `🔘 ${title}`, echo: false };
  }
  return null; // reads, deliveries, reactions, typing…
}

export function parseSocialWebhook(body: unknown): SocialEvent[] {
  const root = obj(body);
  const platform: SocialPlatform | null = root.object === "page" ? "messenger" : root.object === "instagram" ? "instagram" : null;
  if (!platform) return [];
  const events: SocialEvent[] = [];
  for (const entry of Array.isArray(root.entry) ? root.entry.map(obj) : []) {
    const accountId = str(entry.id);
    if (!accountId) continue;
    for (const item of Array.isArray(entry.messaging) ? entry.messaging.map(obj) : []) {
      const d = describe(item);
      if (!d) continue;
      const sender = str(obj(item.sender).id);
      const recipient = str(obj(item.recipient).id);
      // an echo was sent by the shop, so the customer is the recipient
      const person = d.echo ? recipient : sender;
      if (!person || person === accountId) continue;
      const ts = Number(item.timestamp);
      events.push({
        platform,
        accountId,
        person,
        mid: d.mid,
        direction: d.echo ? "out" : "in",
        text: d.text.slice(0, 4000),
        payload: item,
        at: Number.isFinite(ts) && ts > 0 ? new Date(ts) : new Date(),
      });
    }
  }
  return events;
}

/** Conversation addresses: "fb:<PSID>", "ig:<IGSID>", or a WhatsApp id. */
export function socialAddress(address: string): { platform: SocialPlatform; person: string } | null {
  if (address.startsWith("fb:")) return { platform: "messenger", person: address.slice(3) };
  if (address.startsWith("ig:")) return { platform: "instagram", person: address.slice(3) };
  return null;
}

export const CHANNEL_LABEL: Record<Channel, string> = { whatsapp: "WhatsApp", messenger: "Messenger", instagram: "Instagram" };

const DAY = 24 * 60 * 60 * 1000;
export type ReplyWindow = "open" | "human_agent" | "closed";

/**
 * Meta's rule for Messenger and Instagram: free replies within 24 hours of the customer's last message;
 * with the approved Human Agent feature, a person may reply for 7 days (tagged HUMAN_AGENT).
 */
export function socialReplyWindow(lastInboundAt: string | null, now: Date, humanAgent: boolean): ReplyWindow {
  if (!lastInboundAt) return "closed";
  const age = now.getTime() - new Date(lastInboundAt).getTime();
  if (age < DAY) return "open";
  if (humanAgent && age < 7 * DAY) return "human_agent";
  return "closed";
}

/** Body for POST /{page-id}/messages (Messenger and Instagram via the linked Page). */
export function socialSendBody(person: string, text: string, window: Exclude<ReplyWindow, "closed">) {
  return {
    recipient: { id: person },
    message: { text },
    ...(window === "open" ? { messaging_type: "RESPONSE" } : { messaging_type: "MESSAGE_TAG", tag: "HUMAN_AGENT" }),
  };
}
