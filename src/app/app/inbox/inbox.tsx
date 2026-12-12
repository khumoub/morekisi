"use client";
import type { Currency } from "@/lib/countries";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { BotMessage, formatText } from "@/components/wa-message";
import { formatMoney } from "@/lib/money";
import { listConversations, loadThread, sendReply, setMode, type InboxConversation, type InboxThread } from "./actions";

const CHANNEL_BADGE: Record<InboxConversation["channel"], { label: string; className: string } | null> = {
  whatsapp: null,
  messenger: {
    label: "Messenger",
    className: "bg-blue-100 text-blue-800 dark:bg-blue-950 dark:text-blue-300",
  },
  instagram: {
    label: "Instagram",
    className: "bg-pink-100 text-pink-800 dark:bg-pink-950 dark:text-pink-300",
  },
};

function ChannelBadge({ channel }: { channel: InboxConversation["channel"] }) {
  const b = CHANNEL_BADGE[channel];
  return b ? <span className={`rounded-full px-1.5 text-[10px] font-medium ${b.className}`}>{b.label}</span> : null;
}

const when = (iso: string, timeZone: string) => {
  const d = new Date(iso);
  const today = new Date().toDateString() === d.toDateString();
  return d.toLocaleString("en-GB", {
    timeZone,
    ...(today ? { hour: "2-digit", minute: "2-digit" } : { day: "2-digit", month: "short" }),
  });
};

export function Inbox({ initial, initialId, currency: cur, timezone }: { initial: InboxConversation[]; initialId: string | null; currency: Currency; timezone: string }) {
  const [filter, setFilter] = useState<"all" | "waiting">("all");
  const [list, setList] = useState(initial);
  const [openId, setOpenId] = useState<string | null>(initialId ?? initial[0]?.id ?? null);
  const [thread, setThread] = useState<InboxThread | null>(null);
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const bottom = useRef<HTMLDivElement>(null);

  const refresh = useCallback(async () => {
    setList(await listConversations(filter));
    if (openId) setThread(await loadThread(openId));
  }, [filter, openId]);

  useEffect(() => {
    refresh();
    const t = setInterval(refresh, 5000); // new messages appear without reloading
    return () => clearInterval(t);
  }, [refresh]);
  useEffect(() => {
    bottom.current?.scrollIntoView({ block: "end" });
  }, [thread?.messages.length]);

  function reply(e: React.FormEvent) {
    e.preventDefault();
    if (!openId || !text.trim()) return;
    setError(null);
    startTransition(async () => {
      const res = await sendReply(openId, text);
      if (res.error) setError(res.error);
      else setText("");
      await refresh();
    });
  }

  const c = thread?.conversation;
  return (
    <div className="grid h-[75vh] min-h-[520px] overflow-hidden rounded-xl border border-neutral-200 bg-white lg:grid-cols-[300px_1fr_240px] dark:border-neutral-800 dark:bg-neutral-900">
      {/* Conversations */}
      <div className="flex min-h-0 flex-col border-r border-neutral-200 dark:border-neutral-800">
        <div className="grid grid-cols-2 gap-1 border-b border-neutral-200 p-2 text-sm dark:border-neutral-800">
          {(["all", "waiting"] as const).map((f) => (
            <button
              key={f}
              onClick={() => setFilter(f)}
              className={`rounded-md px-2 py-1.5 ${filter === f ? "bg-emerald-50 font-medium text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300" : "text-neutral-600"}`}
            >
              {f === "all" ? "All chats" : "Waiting for a person"}
            </button>
          ))}
        </div>
        <ul className="min-h-0 flex-1 overflow-y-auto">
          {list.length === 0 && <li className="p-4 text-sm text-neutral-500">No conversations.</li>}
          {list.map((x) => (
            <li key={x.id}>
              <button
                onClick={() => setOpenId(x.id)}
                className={`block w-full border-b border-neutral-100 px-3 py-2.5 text-left hover:bg-neutral-50 dark:border-neutral-800 dark:hover:bg-neutral-800 ${openId === x.id ? "bg-neutral-100 dark:bg-neutral-800" : ""}`}
              >
                <span className="flex items-center justify-between gap-2">
                  <span className={`truncate ${x.unread ? "font-semibold" : ""}`}>{x.name}</span>
                  <span className="shrink-0 text-xs text-neutral-400">{when(x.updatedAt, timezone)}</span>
                </span>
                <span className="mt-0.5 flex items-center justify-between gap-2">
                  <span className="truncate text-xs text-neutral-500">{x.lastText}</span>
                  <span className="flex shrink-0 gap-1">
                    <ChannelBadge channel={x.channel} />
                    {x.channel === "whatsapp" && x.mode === "human" && <span className="rounded-full bg-amber-100 px-1.5 text-[10px] font-medium text-amber-800">person</span>}
                    {x.unread > 0 && <span className="rounded-full bg-emerald-600 px-1.5 text-[10px] font-medium text-white">{x.unread}</span>}
                  </span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      </div>

      {/* Thread */}
      <div className="flex min-h-0 flex-col">
        {!c ? (
          <p className="m-auto text-sm text-neutral-500">Choose a conversation.</p>
        ) : (
          <>
            <div className="flex items-center justify-between gap-2 border-b border-neutral-200 px-4 py-2.5 dark:border-neutral-800">
              <div>
                <p className="flex items-center gap-2 font-medium">
                  {c.name} <ChannelBadge channel={c.channel} />
                </p>
                <p className="text-xs text-neutral-500">
                  {c.handle} ·{" "}
                  {c.channel !== "whatsapp"
                    ? "Answered by your team (the bot works on WhatsApp only)"
                    : c.mode === "human"
                      ? "A person is handling this chat; the bot is quiet"
                      : "The bot is answering"}
                </p>
              </div>
              {c.channel === "whatsapp" && (
                <button
                  disabled={pending}
                  onClick={() => startTransition(async () => (await setMode(c.id, c.mode === "human" ? "bot" : "human"), await refresh()))}
                  className="rounded-md border border-neutral-300 px-2.5 py-1.5 text-xs font-medium hover:bg-neutral-50 dark:border-neutral-700"
                >
                  {c.mode === "human" ? "🤖 Hand back to bot" : "🙋 Take over"}
                </button>
              )}
            </div>
            <div className="min-h-0 flex-1 space-y-2 overflow-y-auto bg-[#efeae2] p-4 dark:bg-neutral-950">
              {thread!.messages.map((m) =>
                m.direction === "in" ? (
                  <div key={m.id} className="flex">
                    <div className="max-w-[80%] rounded-lg rounded-tl-none bg-white px-3 py-2 text-sm shadow-sm dark:bg-neutral-800">{formatText(m.text)}</div>
                  </div>
                ) : (
                  <div key={m.id} className="flex flex-col items-end">
                    <BotMessage m={m} disabled outgoing />
                    <span className="mt-0.5 text-[10px] text-neutral-500">
                      {m.sentBy ? `${m.sentBy}` : "bot"} · {when(m.at, timezone)}
                    </span>
                  </div>
                ),
              )}
              <div ref={bottom} />
            </div>
            {error && <p className="border-t border-red-200 bg-red-50 px-4 py-2 text-sm text-red-800">{error}</p>}
            {thread!.canReply ? (
              <form onSubmit={reply} className="flex gap-2 border-t border-neutral-200 p-3 dark:border-neutral-800">
                <input
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                  placeholder={
                    c.channel !== "whatsapp"
                      ? `Reply on ${c.channel === "instagram" ? "Instagram" : "Messenger"}`
                      : c.mode === "bot"
                        ? "Reply (this takes the chat over from the bot)"
                        : "Reply"
                  }
                  className="flex-1 rounded-full border border-neutral-300 bg-white px-4 py-2 text-sm outline-none focus:border-emerald-600 dark:border-neutral-700 dark:bg-neutral-950"
                />
                <button disabled={pending || !text.trim()} className="rounded-full bg-emerald-700 px-4 text-sm font-medium text-white disabled:opacity-50">
                  Send
                </button>
              </form>
            ) : (
              <p className="border-t border-neutral-200 px-4 py-3 text-sm text-neutral-500 dark:border-neutral-800">⏰ {thread!.closedReason}</p>
            )}
          </>
        )}
      </div>

      {/* Customer */}
      <div className="hidden border-l border-neutral-200 p-4 text-sm lg:block dark:border-neutral-800">
        {c && thread?.customer && (
          <>
            <p className="font-medium">{c.name}</p>
            <p className="text-neutral-500">{c.handle}</p>
            <p className="mt-4 text-xs uppercase text-neutral-500">Owes</p>
            <p className="text-lg font-semibold">{formatMoney(Math.max(thread.customer.balance, 0), cur)}</p>
            <p className="mt-4 text-xs uppercase text-neutral-500">Open orders</p>
            {thread.customer.openOrders.length === 0 ? (
              <p className="text-neutral-500">None</p>
            ) : (
              <ul>
                {thread.customer.openOrders.map((o) => (
                  <li key={o.orderNo}>
                    <Link href="/app/orders" className="underline">
                      {o.orderNo}
                    </Link>{" "}
                    · {formatMoney(o.total, cur)} · {o.status.replace(/_/g, " ")}
                  </li>
                ))}
              </ul>
            )}
            {c.customerId && (
              <Link href={`/app/customers/${c.customerId}`} className="mt-4 inline-block text-emerald-700 underline">
                Customer profile
              </Link>
            )}
          </>
        )}
      </div>
    </div>
  );
}
