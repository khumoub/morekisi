import type { InboundMessage } from "@/lib/whatsapp/inbound";
import type { LlmProvider } from "@/lib/ai/provider";
import type { SpeechToText } from "@/lib/stt";
import { toE164 } from "@/lib/phone";
import { isPhoneWaId, type UserIdChange } from "@/lib/whatsapp/inbound";
import { handleOffice } from "@/lib/office";
import { handleStore } from "@/lib/store";
import { handleDriver } from "@/lib/driver";
import { contactSender } from "./contacts";
import type { Business, Context, Messenger, Party, Repo, StaffUser, WaAccount } from "./types";

export type HandleOutcome =
  | "unknown_number" // message to a number no shop has connected
  | "duplicate" // Meta retry of a message we already processed
  | "human_mode" // a person is handling this conversation; bot stays quiet
  | "paused" // the shop's subscription has ended; nothing is processed
  | "office"
  | "store"
  | "office_unknown" // the Morekisi office number, from someone who isn't staff anywhere
  | "office_choose"; // the office number, from someone in several businesses: asked which one

export interface EngineDeps {
  repo: Repo;
  messengerFor: (account: WaAccount) => Messenger;
  ai: LlmProvider | null;
  /** Speech-to-text for voice notes (null: ask people to type). */
  stt?: SpeechToText | null;
  now?: () => Date;
  /** The Morekisi office number (phone number id): owners and staff message it before connecting their own number. */
  officeNumberId?: string | null;
}

/**
 * Entry point for every inbound WhatsApp message:
 * find the shop → who is writing (staff or customer) → log → route to back office or storefront.
 */
export async function handleInbound(deps: EngineDeps, incoming: InboundMessage): Promise<HandleOutcome> {
  let message = incoming;
  const { repo } = deps;

  // People with a WhatsApp username may hide their number: then only their user id arrives.
  const senderPhone = message.phone !== undefined ? message.phone : isPhoneWaId(message.from) ? message.from : null;
  const phone = senderPhone ? toE164(`+${senderPhone}`) : null;
  const userId = message.userId ?? null;

  let found = await repo.findAccount(message.phoneNumberId);
  let staff: StaffUser | null = null;
  let office: { account: WaAccount; firstTime: boolean } | null = null;
  if (!found && deps.officeNumberId && message.phoneNumberId === deps.officeNumberId) {
    const routed = await routeOffice(deps, message, phone, userId);
    if (typeof routed === "string") return routed;
    found = { business: routed.business, account: routed.account };
    staff = routed.staff;
    office = { account: routed.account, firstTime: routed.firstTime };
  }
  if (!found) return "unknown_number";
  const { business, account } = found;
  if (!office) staff = await repo.findStaff(business.id, phone, userId);

  let party: Party = staff
    ? { kind: "staff", user: staff }
    : {
        kind: "customer",
        customer: await repo.getOrCreateCustomer(business.id, message.from, message.profileName, userId),
      };

  let conversation = await repo.getOrCreateConversation(business.id, message.from, party, userId);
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


  // "join 123456": a staff member whose WhatsApp hides their number links it with a code from the Staff page
  const code = party.kind === "customer" ? joinCode(message) : null;
  if (code) {
    const tries = Number(conversation.state.joinFails ?? 0);
    const user = userId && repo.linkStaffByCode && tries < MAX_JOIN_TRIES ? await repo.linkStaffByCode(business.id, code, userId) : null;
    let text: string;
    if (user) {
      party = { kind: "staff", user };
      conversation = await repo.getOrCreateConversation(business.id, message.from, party, userId);
      await repo.updateConversation(conversation.id, { state: {} });
      text = `✅ Linked! Hi ${user.name}, this WhatsApp account now works as your staff number for *${business.name}*. Type *help* to see what you can do.`;
    } else {
      await repo.updateConversation(conversation.id, { state: { ...conversation.state, joinFails: tries + 1 } });
      text =
        tries + 1 >= MAX_JOIN_TRIES
          ? "That code didn't work. Too many tries: please ask the owner to add your number on the Staff page."
          : "That code didn't work. Codes are used once and expire after 24 hours: ask the owner for a new one (Staff page → Link code).";
    }
    const msg = { type: "text" as const, text };
    const result = await messenger.send(message.from, msg);
    await repo.logOutbound(business.id, conversation.id, message.from, msg, result.messageId);
    return "office";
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

  // On the office number, messages to customers and other staff go from the shop's own number when it has one
  const own = office && repo.businessAccount ? await repo.businessAccount(business.id) : null;
  const contacts = contactSender(repo, own ? deps.messengerFor(own) : messenger, business.id);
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

  // First message on the office number: say hello and show what to send
  if (office?.firstTime && party.kind === "staff") {
    await ctx.reply({ type: "text", text: officeWelcome(party.user.name, business) });
    if (message.content.kind === "text" && isGreeting(message.content.text)) return "office";
  }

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

const MAX_JOIN_TRIES = 5;

/** "join 123456" (or "link 123456"): a staff member linking a hidden number. */
function joinCode(message: InboundMessage): string | null {
  if (message.content.kind !== "text") return null;
  return /^\s*(?:join|link)\s*(\d{6})\s*$/i.exec(message.content.text)?.[1] ?? null;
}

/** WhatsApp re-issued someone's user id (they changed number): move the shop's records across. */
export async function handleUserIdChange(repo: Repo, change: UserIdChange): Promise<void> {
  const found = await repo.findAccount(change.phoneNumberId);
  if (!found || !repo.changeWaUserId) return;
  await repo.changeWaUserId(found.business.id, change.previousUserId, change.userId, change.phone);
}

// ---------------------------------------------------------------------------------------------
// The Morekisi office number

const appUrl = () => (process.env.APP_URL ?? "http://localhost:3000").replace(/\/$/, "");

/** Hello, hi, dumela…: a first message that needs only the welcome. */
export function isGreeting(text: string): boolean {
  return /^\s*(hi|hello|hey|hallo|helo|dumela|dumelang|good (morning|afternoon|evening)|start|hi morekisi|hello morekisi)[\s!.,]*(morekisi)?[\s!.]*$/i.test(text);
}

export function officeWelcome(name: string, business: Business): string {
  const first = name.split(" ")[0];
  const cur = business.country?.currency.symbol ?? "P";
  const examples =
    business.businessType === "group"
      ? ["*help*"]
      : business.businessType === "services"
        ? [`*sold haircut at ${cur}50 cash*`, "*bookings today*", "*report today*"]
        : [`*sold 2 bread at ${cur}10 cash*`, "*how many cement left?*", "*report today*"];
  return [
    `👋 ${business.country?.greeting ?? "Hello"} ${first}! This is Morekisi for *${business.name}*.`,
    "",
    "Just tell me what happened, in your own words, or send a voice note. For example:",
    ...examples.map((e) => `• ${e}`),
    "",
    "Selling something that isn't in your list yet? Say the price and I'll offer to add it.",
    "Send *help* any time to see everything I can do.",
  ].join("\n");
}

const PICK = "office:";

/** Which business an office-number message is for; or the outcome when it was answered here. */
async function routeOffice(
  deps: EngineDeps,
  message: InboundMessage,
  phone: string | null,
  userId: string | null,
): Promise<{ business: Business; staff: StaffUser; account: WaAccount; firstTime: boolean } | HandleOutcome> {
  const { repo } = deps;
  const account: WaAccount = { phoneNumberId: message.phoneNumberId, tokenSecretId: null };
  const messenger = deps.messengerFor(account);
  const say = (text: string) => messenger.send(message.from, { type: "text", text });
  const memberships = repo.staffMemberships ? await repo.staffMemberships(phone, userId) : [];

  if (memberships.length === 0) {
    await say(
      `👋 This is Morekisi's WhatsApp number for business owners and their staff.\n\nThis number isn't linked to a business yet. Sign up free with this WhatsApp number at ${appUrl()}/login, or ask your shop's owner to add you as staff.`,
    );
    return "office_unknown";
  }

  const c = message.content;
  const tapped = c.kind === "list" || c.kind === "button" ? c.id : null;
  const text = c.kind === "text" ? c.text.trim() : "";
  const choose = async () => {
    await messenger.send(message.from, {
      type: "list",
      body: "Which business is this for?",
      button: "Choose business",
      sections: [{ rows: memberships.slice(0, 10).map((m) => ({ id: PICK + m.business.id, title: m.business.name.slice(0, 24), description: m.staff.role })) }],
    });
    return "office_choose" as const;
  };

  if (tapped?.startsWith(PICK)) {
    const m = memberships.find((x) => x.business.id === tapped.slice(PICK.length));
    if (!m) return choose();
    await repo.setOfficeChoice?.(message.from, m.business.id);
    await say(`✅ You're now working in *${m.business.name}*. Send your message. (Send *switch* to change business.)`);
    return "office_choose";
  }
  if (memberships.length > 1 && /^(switch|change( business| shop)?|switch (business|shop))$/i.test(text)) return choose();

  const chosen = repo.officeChoice ? await repo.officeChoice(message.from) : null;
  const m = memberships.find((x) => x.business.id === chosen) ?? (memberships.length === 1 ? memberships[0] : null);
  if (!m) return choose();
  if (!chosen) await repo.setOfficeChoice?.(message.from, m.business.id);
  return { business: m.business, staff: m.staff, account, firstTime: !chosen };
}
