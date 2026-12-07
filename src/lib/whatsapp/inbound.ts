/**
 * Turns Meta's nested webhook payload into flat, typed messages the rest of the app works with.
 * Payload reference: entry[].changes[].value.{metadata, contacts, messages, statuses}
 */

export type InboundContent =
  | { kind: "text"; text: string }
  | { kind: "button"; id: string; title: string } // reply button tapped
  | { kind: "list"; id: string; title: string } // list row chosen
  | { kind: "location"; lat: number; lng: number; name?: string; address?: string }
  | { kind: "audio"; mediaId: string } // voice note (Phase 2: speech-to-text)
  | { kind: "image"; mediaId: string; caption?: string }
  | { kind: "document"; mediaId: string; filename?: string }
  | { kind: "flow"; responseJson: string } // WhatsApp Flow submitted
  | { kind: "unsupported"; type: string };

export interface InboundMessage {
  /** The shop's number that received the message — used to find the business. */
  phoneNumberId: string;
  /**
   * Where to reply: the sender's phone digits when WhatsApp shares them, otherwise their
   * business-scoped user id (people with a WhatsApp username can hide their number).
   */
  from: string;
  /** Sender's phone, digits only — null when they hide it behind a username. */
  phone?: string | null;
  /** Sender's business-scoped user id ("BSUID"), when WhatsApp sends one. */
  userId?: string | null;
  /** Sender's WhatsApp username, if they have one. */
  username?: string;
  /** Sender's WhatsApp profile name, if shared. */
  profileName?: string;
  messageId: string;
  timestamp: Date;
  content: InboundContent;
  raw: unknown;
}

/** WhatsApp told us a person's user id changed (new id, possibly a new number). */
export interface UserIdChange {
  phoneNumberId: string;
  previousUserId: string;
  userId: string;
  /** The new phone, digits only, when WhatsApp shares it. */
  phone: string | null;
}

export interface StatusUpdate {
  phoneNumberId: string;
  messageId: string;
  status: "sent" | "delivered" | "read" | "failed";
  recipient: string;
}

// Loose shapes of the bits of Meta's payload we read.
interface MetaMessage {
  from?: string;
  from_user_id?: string;
  id: string;
  timestamp: string;
  type: string;
  text?: { body: string };
  interactive?: {
    type: string;
    button_reply?: { id: string; title: string };
    list_reply?: { id: string; title: string };
    nfm_reply?: { response_json: string };
  };
  button?: { payload: string; text: string }; // template quick-reply button
  location?: { latitude: number; longitude: number; name?: string; address?: string };
  audio?: { id: string };
  image?: { id: string; caption?: string };
  document?: { id: string; filename?: string };
  system?: { type?: string; body?: string; user_id?: string; previous_user_id?: string; wa_id?: string; new_wa_id?: string };
}

interface MetaContact {
  wa_id?: string;
  user_id?: string;
  profile?: { name?: string; username?: string };
}

interface MetaValue {
  metadata?: { phone_number_id: string };
  contacts?: MetaContact[];
  messages?: MetaMessage[];
  statuses?: { id: string; status: StatusUpdate["status"]; recipient_id?: string; recipient_user_id?: string }[];
}

interface MetaWebhook {
  object?: string;
  entry?: { changes?: { field?: string; value?: MetaValue }[] }[];
}

function toContent(m: MetaMessage): InboundContent {
  switch (m.type) {
    case "text":
      return { kind: "text", text: m.text?.body ?? "" };
    case "interactive": {
      const i = m.interactive;
      if (i?.button_reply) return { kind: "button", id: i.button_reply.id, title: i.button_reply.title };
      if (i?.list_reply) return { kind: "list", id: i.list_reply.id, title: i.list_reply.title };
      if (i?.nfm_reply) return { kind: "flow", responseJson: i.nfm_reply.response_json };
      return { kind: "unsupported", type: `interactive:${i?.type ?? "?"}` };
    }
    case "button":
      return { kind: "button", id: m.button?.payload ?? "", title: m.button?.text ?? "" };
    case "location":
      return {
        kind: "location",
        lat: m.location!.latitude,
        lng: m.location!.longitude,
        name: m.location?.name,
        address: m.location?.address,
      };
    case "audio":
      return { kind: "audio", mediaId: m.audio!.id };
    case "image":
      return { kind: "image", mediaId: m.image!.id, caption: m.image?.caption };
    case "document":
      return { kind: "document", mediaId: m.document!.id, filename: m.document?.filename };
    default:
      return { kind: "unsupported", type: m.type };
  }
}

/** A phone-number WhatsApp id (digits only), as opposed to a business-scoped user id like "US.1349…". */
export const isPhoneWaId = (id: string | null | undefined): id is string => !!id && /^\d{6,15}$/.test(id);

const ID_CHANGES = new Set(["user_changed_user_id", "user_changed_number"]);

export function parseWebhook(body: unknown): { messages: InboundMessage[]; statuses: StatusUpdate[]; idChanges: UserIdChange[] } {
  const messages: InboundMessage[] = [];
  const statuses: StatusUpdate[] = [];
  const idChanges: UserIdChange[] = [];
  const payload = body as MetaWebhook;
  if (payload?.object !== "whatsapp_business_account") return { messages, statuses, idChanges };

  for (const entry of payload.entry ?? []) {
    for (const change of entry.changes ?? []) {
      const value = change.value;
      const phoneNumberId = value?.metadata?.phone_number_id;
      if (change.field !== "messages" || !value || !phoneNumberId) continue;

      const contacts = value.contacts ?? [];
      for (const m of value.messages ?? []) {
        // `from` used to always be the phone; with usernames it can be missing or carry the user id.
        const userId = m.from_user_id ?? (m.from && !isPhoneWaId(m.from) ? m.from : undefined) ?? (contacts.length === 1 ? contacts[0].user_id : undefined) ?? null;
        const contact = contacts.find((c) => (userId && c.user_id === userId) || (m.from && c.wa_id === m.from)) ?? (contacts.length === 1 ? contacts[0] : undefined);
        const phone = isPhoneWaId(m.from) ? m.from : isPhoneWaId(contact?.wa_id) ? contact!.wa_id! : null;

        if (m.type === "system") {
          const sys = m.system ?? {};
          const previous = sys.previous_user_id;
          const current = sys.user_id ?? userId;
          if (ID_CHANGES.has(sys.type ?? "") && previous && current && previous !== current) {
            const newPhone = isPhoneWaId(sys.new_wa_id) ? sys.new_wa_id : isPhoneWaId(sys.wa_id) ? sys.wa_id : null;
            idChanges.push({ phoneNumberId, previousUserId: previous, userId: current, phone: newPhone ?? null });
          }
          continue; // system notices aren't messages from the person
        }

        const from = phone ?? userId;
        if (!from) continue; // nobody to reply to
        messages.push({
          phoneNumberId,
          from,
          phone,
          userId,
          username: contact?.profile?.username,
          profileName: contact?.profile?.name,
          messageId: m.id,
          timestamp: new Date(Number(m.timestamp) * 1000),
          content: toContent(m),
          raw: m,
        });
      }
      for (const s of value.statuses ?? []) {
        const recipient = s.recipient_id ?? s.recipient_user_id;
        if (recipient) statuses.push({ phoneNumberId, messageId: s.id, status: s.status, recipient });
      }
    }
  }
  return { messages, statuses, idChanges };
}

/** How to show a WhatsApp address to people: "+26771234567", or the username / "WhatsApp user" for hidden numbers. */
export function displayWaId(waId: string, username?: string | null): string {
  if (isPhoneWaId(waId)) return `+${waId}`;
  return username ? `@${username}` : "WhatsApp user (number hidden)";
}

/** Plain text of a message, for logging and for the AI. */
export function contentText(c: InboundContent): string {
  switch (c.kind) {
    case "text":
      return c.text;
    case "button":
    case "list":
      return c.title;
    case "location":
      return `[location ${c.lat},${c.lng}${c.address ? ` ${c.address}` : ""}]`;
    case "image":
      return c.caption ? `[image] ${c.caption}` : "[image]";
    case "document":
      return `[document ${c.filename ?? ""}]`.trim();
    case "audio":
      return "[voice note]";
    case "flow":
      return "[form submitted]";
    default:
      return `[${c.type}]`;
  }
}
