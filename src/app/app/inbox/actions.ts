"use server";
import { displayWaId } from "@/lib/whatsapp/inbound";
import { getSession } from "@/lib/auth/session";
import { userClient } from "@/lib/db/user";
import { inServiceWindow } from "@/lib/engine/alerts";
import { simulatorEnabled } from "@/lib/simulator";
import { businessContacts } from "@/lib/whatsapp/business-messenger";
import type { OutboundMessage } from "@/lib/whatsapp/outbound";

/** Dashboard inbox: customer conversations, read with the signed-in user's access (RLS). */

export interface InboxConversation {
  id: string;
  waId: string;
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
  customer: { balance: number; openOrders: { orderNo: string; status: string; total: number }[] } | null;
}

export async function listConversations(filter: "all" | "waiting" = "all"): Promise<InboxConversation[]> {
  const { current } = await getSession();
  const db = await userClient();
  let q = db
    .from("conversations")
    .select("id, wa_id, customer_id, mode, unread_count, updated_at, last_inbound_at, customers(name)")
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
    customerId: c.customer_id,
    name: (c.customers as unknown as { name: string } | null)?.name ?? displayWaId(c.wa_id),
    mode: c.mode,
    unread: c.unread_count,
    updatedAt: c.updated_at,
    lastInboundAt: c.last_inbound_at,
    lastText: lastBy.get(c.id) ?? "",
  }));
}

export async function loadThread(conversationId: string): Promise<InboxThread | null> {
  const { current } = await getSession();
  const db = await userClient();
  const { data: c } = await db
    .from("conversations")
    .select("id, wa_id, customer_id, mode, unread_count, updated_at, last_inbound_at, customers(name)")
    .eq("id", conversationId)
    .eq("business_id", current.businessId)
    .maybeSingle();
  if (!c) return null;

  const [{ data: msgs }, balance, orders] = await Promise.all([
    db.from("wa_messages").select("id, direction, body, payload, created_at, sender:business_users!wa_messages_sent_by_fkey(name)").eq("conversation_id", c.id).order("created_at").order("id").limit(300),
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
      customerId: c.customer_id,
      name: (c.customers as unknown as { name: string } | null)?.name ?? displayWaId(c.wa_id),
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
    canReply: simulatorEnabled() || inServiceWindow(c.last_inbound_at, new Date()),
    customer: c.customer_id
      ? {
          balance: Number((balance.data as { balance: number } | null)?.balance ?? 0),
          openOrders: ((orders.data ?? []) as { order_no: string; status: string; total: number }[]).map((o) => ({ orderNo: o.order_no, status: o.status, total: Number(o.total) })),
        }
      : null,
  };
}

async function ownConversation(conversationId: string) {
  const session = await getSession();
  const db = await userClient();
  const { data } = await db
    .from("conversations")
    .select("id, wa_id, last_inbound_at")
    .eq("id", conversationId)
    .eq("business_id", session.current.businessId)
    .maybeSingle();
  return data ? { session, conv: data } : null;
}

/** A staff reply from the inbox. Replying takes the chat over from the bot. */
export async function sendReply(conversationId: string, text: string): Promise<{ error?: string }> {
  const body = text.trim();
  if (!body) return { error: "Type a message." };
  if (body.length > 4000) return { error: "That message is too long for WhatsApp." };
  const own = await ownConversation(conversationId);
  if (!own) return { error: "Conversation not found." };
  if (!simulatorEnabled() && !inServiceWindow(own.conv.last_inbound_at, new Date())) {
    return { error: "This customer hasn't messaged in the last 24 hours, so WhatsApp only allows approved templates. Ask them to message the shop first." };
  }
  const contacts = await businessContacts(own.session.current.businessId);
  const ok = await contacts.sendTo(own.conv.wa_id, { type: "text", text: body }, own.session.current.userId);
  await contacts.repo.updateConversation(conversationId, { mode: "human", state: {} });
  return ok ? {} : { error: "WhatsApp didn't accept the message. Check the WhatsApp connection under Settings." };
}

export async function setMode(conversationId: string, mode: "bot" | "human"): Promise<void> {
  const own = await ownConversation(conversationId);
  if (!own) return;
  const contacts = await businessContacts(own.session.current.businessId);
  await contacts.repo.updateConversation(conversationId, { mode, state: {} });
  if (mode === "bot" && (simulatorEnabled() || inServiceWindow(own.conv.last_inbound_at, new Date()))) {
    await contacts.sendTo(own.conv.wa_id, { type: "text", text: "Thanks for chatting with us! 🙏 You can keep ordering here any time. Type *menu* to start." });
  }
}
