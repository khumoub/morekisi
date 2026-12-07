"use server";
import { displayWaId } from "@/lib/whatsapp/inbound";
import { getSession } from "@/lib/auth/session";
import { userClient } from "@/lib/db/user";
import { inServiceWindow } from "@/lib/engine/alerts";
import { simulatorEnabled } from "@/lib/simulator";
import { businessContacts } from "@/lib/whatsapp/business-messenger";
import type { OutboundMessage } from "@/lib/whatsapp/outbound";
import { adminClient } from "@/lib/db/server";
import { socialAddress, socialReplyWindow, type Channel } from "@/lib/social/meta";
import { sendSocialText, socialAccountOf } from "@/lib/social/send";

const humanAgent = () => process.env.META_HUMAN_AGENT === "true";

/** Dashboard inbox: customer conversations, read with the signed-in user's access (RLS). */

export interface InboxConversation {
  id: string;
  waId: string;
  channel: Channel;
  /** How to show who this is: +267…, @username, or "Messenger". */
  handle: string;
  customerId: string | null;
  name: string;
  mode: "bot" | "human";
  unread: number;
  updatedAt: string;
  lastInboundAt: string | null;
  lastText: string;
}

export interface InboxMessage {
  id: number;
  direction: "in" | "out";
  text: string;
  payload: OutboundMessage | null;
  at: string;
  sentBy: string | null;
}

export interface InboxThread {
  conversation: InboxConversation;
  messages: InboxMessage[];
  canReply: boolean;
  /** Why replying is closed, in words for this channel. */
  closedReason: string | null;
  customer: {
    balance: number;
    openOrders: { orderNo: string; status: string; total: number }[];
  } | null;
}

export async function listConversations(filter: "all" | "waiting" = "all"): Promise<InboxConversation[]> {
  const { current } = await getSession();
  const db = await userClient();
  let q = db
    .from("conversations")
    .select("id, wa_id, channel, customer_id, mode, unread_count, updated_at, last_inbound_at, customers(name, instagram_username)")
    .eq("business_id", current.businessId)
    .is("user_id", null) // customers only, not staff chats
    .order("updated_at", { ascending: false })
    .limit(100);
  if (filter === "waiting") q = q.eq("mode", "human");
  const { data, error } = await q;
  if (error) throw new Error(error.message);

  const ids = data.map((c) => c.id);
  const { data: last } = ids.length
    ? await db.from("wa_messages").select("conversation_id, body, created_at").in("conversation_id", ids).order("created_at", { ascending: false }).limit(400)
    : { data: [] };
  const lastBy = new Map<string, string>();
  for (const m of last ?? []) if (!lastBy.has(m.conversation_id)) lastBy.set(m.conversation_id, m.body ?? "");

  return data.map((c) => ({
    id: c.id,
    waId: c.wa_id,
    ...who(c),
    customerId: c.customer_id,
    mode: c.mode,
    unread: c.unread_count,
    updatedAt: c.updated_at,
    lastInboundAt: c.last_inbound_at,
    lastText: lastBy.get(c.id) ?? "",
  }));
}

function who(c: { wa_id: string; channel: string; customers: unknown }) {
  const cust = c.customers as {
    name: string;
    instagram_username: string | null;
  } | null;
  const channel = c.channel as Channel;
  const handle =
    channel === "whatsapp"
      ? displayWaId(c.wa_id)
      : channel === "instagram" && cust?.instagram_username
        ? `@${cust.instagram_username}`
        : channel === "instagram"
          ? "Instagram"
          : "Messenger";
  return {
    channel,
    handle,
    name: cust?.name ?? (channel === "whatsapp" ? displayWaId(c.wa_id) : handle),
  };
}

function replyState(channel: Channel, lastInboundAt: string | null): { canReply: boolean; closedReason: string | null } {
  if (simulatorEnabled()) return { canReply: true, closedReason: null };
  if (channel === "whatsapp") {
    return inServiceWindow(lastInboundAt, new Date())
      ? { canReply: true, closedReason: null }
      : {
          canReply: false,
          closedReason: "More than 24 hours since this customer last wrote. WhatsApp only allows approved templates now; you can reply as soon as they message again.",
        };
  }
  const w = socialReplyWindow(lastInboundAt, new Date(), humanAgent());
  if (w !== "closed") return { canReply: true, closedReason: null };
  return {
    canReply: false,
    closedReason: humanAgent()
      ? "More than 7 days since this customer last wrote, so Meta doesn't allow a reply until they message again."
      : "More than 24 hours since this customer last wrote, so Meta doesn't allow a reply until they message again.",
  };
}

export async function loadThread(conversationId: string): Promise<InboxThread | null> {
  const { current } = await getSession();
  const db = await userClient();
  const { data: c } = await db
    .from("conversations")
    .select("id, wa_id, channel, customer_id, mode, unread_count, updated_at, last_inbound_at, customers(name, instagram_username)")
    .eq("id", conversationId)
    .eq("business_id", current.businessId)
    .maybeSingle();
  if (!c) return null;

  const [{ data: msgs }, balance, orders] = await Promise.all([
    db
      .from("wa_messages")
      .select("id, direction, body, payload, created_at, sender:business_users!wa_messages_sent_by_fkey(name)")
      .eq("conversation_id", c.id)
      .order("created_at")
      .order("id")
      .limit(300),
    c.customer_id ? db.from("customer_balances").select("balance").eq("customer_id", c.customer_id).maybeSingle() : Promise.resolve({ data: null }),
    c.customer_id
      ? db.from("orders").select("order_no, status, total").eq("customer_id", c.customer_id).in("status", ["pending_approval", "confirmed", "ready", "out_for_delivery"]).limit(5)
      : Promise.resolve({ data: [] }),
  ]);
  if (c.unread_count > 0) await db.rpc("mark_conversation_read", { p_conversation: c.id });

  return {
    conversation: {
      id: c.id,
      waId: c.wa_id,
      ...who(c),
      customerId: c.customer_id,
      mode: c.mode,
      unread: 0,
      updatedAt: c.updated_at,
      lastInboundAt: c.last_inbound_at,
      lastText: "",
    },
    messages: (msgs ?? []).map((m) => ({
      id: m.id,
      direction: m.direction,
      text: m.body ?? "",
      payload: m.direction === "out" ? (m.payload as OutboundMessage) : null,
      at: m.created_at,
      sentBy: (m.sender as unknown as { name: string } | null)?.name ?? null,
    })),
    ...replyState(c.channel as Channel, c.last_inbound_at),
    customer: c.customer_id
      ? {
          balance: Number((balance.data as { balance: number } | null)?.balance ?? 0),
          openOrders: (
            (orders.data ?? []) as {
              order_no: string;
              status: string;
              total: number;
            }[]
          ).map((o) => ({
            orderNo: o.order_no,
            status: o.status,
            total: Number(o.total),
          })),
        }
      : null,
  };
}

async function ownConversation(conversationId: string) {
  const session = await getSession();
  const db = await userClient();
  const { data } = await db
    .from("conversations")
    .select("id, wa_id, channel, last_inbound_at")
    .eq("id", conversationId)
    .eq("business_id", session.current.businessId)
    .maybeSingle();
  return data ? { session, conv: data } : null;
}

/** A staff reply from the inbox. Replying takes the chat over from the bot. */
export async function sendReply(conversationId: string, text: string): Promise<{ error?: string }> {
  const body = text.trim();
  if (!body) return { error: "Type a message." };
  const own = await ownConversation(conversationId);
  if (!own) return { error: "Conversation not found." };
  const social = socialAddress(own.conv.wa_id);
  if (social) return sendSocialReply(own, social, body);
  if (body.length > 4000) return { error: "That message is too long for WhatsApp." };
  if (!simulatorEnabled() && !inServiceWindow(own.conv.last_inbound_at, new Date())) {
    return {
      error: "This customer hasn't messaged in the last 24 hours, so WhatsApp only allows approved templates. Ask them to message the shop first.",
    };
  }
  const contacts = await businessContacts(own.session.current.businessId);
  const ok = await contacts.sendTo(own.conv.wa_id, { type: "text", text: body }, own.session.current.userId);
  await contacts.repo.updateConversation(conversationId, {
    mode: "human",
    state: {},
  });
  return ok
    ? {}
    : {
        error: "WhatsApp didn't accept the message. Check the WhatsApp connection under Settings.",
      };
}

type Own = NonNullable<Awaited<ReturnType<typeof ownConversation>>>;

/** Reply on Messenger / Instagram from the shop's Page; logged like a WhatsApp reply. */
async function sendSocialReply(own: Own, social: NonNullable<ReturnType<typeof socialAddress>>, body: string): Promise<{ error?: string }> {
  if (body.length > 1000)
    return {
      error: "Messenger and Instagram messages can be at most 1,000 characters.",
    };
  const window = simulatorEnabled() ? "open" : socialReplyWindow(own.conv.last_inbound_at, new Date(), humanAgent());
  if (window === "closed")
    return {
      error: replyState(social.platform, own.conv.last_inbound_at).closedReason ?? "Can't reply now.",
    };
  const biz = own.session.current.businessId;
  const account = await socialAccountOf(biz, social.platform);
  const label = social.platform === "messenger" ? "Facebook Page" : "Instagram account";
  if (!account)
    return {
      error: `The shop's ${label} is no longer connected. Reconnect it under Settings → Facebook & Instagram.`,
    };
  const result = await sendSocialText(account, social.person, body, window);
  if (!result.ok)
    return {
      error: `Meta didn't accept the message: ${result.error ?? "unknown error"}`,
    };
  // logged with Meta's message id, so the echo webhook that follows isn't stored twice
  const { error } = await adminClient()
    .from("wa_messages")
    .upsert(
      {
        wa_message_id: result.messageId ?? null,
        business_id: biz,
        direction: "out",
        phone: own.conv.wa_id,
        body,
        payload: { type: "text", text: body },
        conversation_id: own.conv.id,
        sent_by: own.session.current.userId,
        status: "sent",
      },
      { onConflict: "wa_message_id" },
    );
  if (error) console.error("social reply log failed", error.message);
  await adminClient().from("conversations").update({ updated_at: new Date().toISOString() }).eq("id", own.conv.id);
  return {};
}

export async function setMode(conversationId: string, mode: "bot" | "human"): Promise<void> {
  const own = await ownConversation(conversationId);
  if (!own) return;
  if (socialAddress(own.conv.wa_id)) return; // the bot only runs on WhatsApp
  const contacts = await businessContacts(own.session.current.businessId);
  await contacts.repo.updateConversation(conversationId, { mode, state: {} });
  if (mode === "bot" && (simulatorEnabled() || inServiceWindow(own.conv.last_inbound_at, new Date()))) {
    await contacts.sendTo(own.conv.wa_id, {
      type: "text",
      text: "Thanks for chatting with us! 🙏 You can keep ordering here any time. Type *menu* to start.",
    });
  }
}
