"use client";
import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { BotMessage, formatText } from "@/components/wa-message";
import type { InboundContent } from "@/lib/whatsapp/inbound";
import { simHistory, simReset, simSend, type SimMessage, type SimSender } from "./actions";

const SUGGESTIONS: Record<SimSender, string[]> = {
  me: [
    "sold 20 cement 42.5 and 5 rebar 12mm to Kabelo on credit",
    "sold 2 cement cash",
    "Kabelo paid P500 orange money",
    "received 100 cement 42.5 from Builders Depot at P78",
    "how much rebar do we have?",
    "who owes us?",
    "sales today",
    "help",
  ],
  customer: ["hi", "do you have cement?", "add 10 bags cement 42.5", "add 2 rebar", "my cart", "checkout", "where is my order", "my balance", "I want to talk to someone"],
};

/** A savings group or burial society: members check their balance and pay. */
const GROUP_SUGGESTIONS: Record<SimSender, string[]> = {
  me: ["help"],
  customer: ["hi", "my balance", "how do I pay?", "I have paid", "am I covered?", "I want to talk to someone"],
};

export function SimulatorChat({ aiLabel, myName, group = false }: { aiLabel: string; myName: string; group?: boolean }) {
  const [as, setAs] = useState<SimSender>("me");
  const [messages, setMessages] = useState<SimMessage[]>([]);
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const bottom = useRef<HTMLDivElement>(null);

  const load = useCallback(async (who: SimSender) => {
    const res = await simHistory(who);
    setMessages(res.messages);
    setError(res.error ?? null);
  }, []);

  useEffect(() => {
    load(as);
  }, [as, load]);
  useEffect(() => {
    // Braces matter: newer browsers return a Promise from scrollIntoView, and an effect must return nothing.
    bottom.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  function send(content: InboundContent) {
    setError(null);
    // Show the message straight away, like WhatsApp does
    const label = content.kind === "text" ? content.text : content.kind === "button" || content.kind === "list" ? content.title : content.kind === "flow" ? "📝 Form sent" : "";
    setMessages((m) => [...m, { id: -Date.now(), direction: "in", text: label, payload: null, at: new Date().toISOString() }]);
    startTransition(async () => {
      const res = await simSend(as, content);
      if (res.error) setError(res.error);
      await load(as);
    });
  }

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!text.trim() || pending) return;
    send({ kind: "text", text: text.trim() });
    setText("");
  }

  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_280px]">
      <div className="flex h-[70vh] min-h-[480px] flex-col overflow-hidden rounded-xl border border-neutral-200 dark:border-neutral-800">
        <div className="flex items-center justify-between gap-2 bg-emerald-800 px-4 py-3 text-white">
          <div>
            <p className="font-medium">{as === "me" ? `${myName} → your shop (back office)` : "Test customer → your shop"}</p>
            <p className="text-xs text-emerald-100">{aiLabel}</p>
          </div>
          <button
            onClick={() => startTransition(async () => (await simReset(as), await load(as)))}
            className="rounded-md bg-emerald-900/40 px-2 py-1 text-xs hover:bg-emerald-900/70"
          >
            Clear chat
          </button>
        </div>

        <div className="flex-1 space-y-2 overflow-y-auto bg-[#efeae2] p-4 dark:bg-neutral-950">
          {messages.length === 0 && (
            <p className="mx-auto mt-8 max-w-xs rounded-lg bg-white/80 p-3 text-center text-sm text-neutral-600 dark:bg-neutral-800 dark:text-neutral-300">
              Send a message, or pick an example on the right.
            </p>
          )}
          {messages.map((m) =>
            m.direction === "in" ? (
              <div key={m.id} className="flex justify-end">
                <div className="max-w-[85%] rounded-lg rounded-tr-none bg-[#d9fdd3] px-3 py-2 text-sm shadow-sm dark:bg-emerald-900">
                  {formatText(m.text)}
                </div>
              </div>
            ) : (
              <div key={m.id} className="flex">
                <BotMessage m={m} onReply={send} disabled={pending} />
              </div>
            ),
          )}
          {pending && <p className="text-xs text-neutral-500">typing…</p>}
          <div ref={bottom} />
        </div>

        {error && <p className="border-t border-red-200 bg-red-50 px-4 py-2 text-sm text-red-800">{error}</p>}
        <form onSubmit={submit} className="flex gap-2 border-t border-neutral-200 bg-neutral-50 p-3 dark:border-neutral-800 dark:bg-neutral-900">
          <input
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="Type a message"
            className="flex-1 rounded-full border border-neutral-300 bg-white px-4 py-2 text-sm outline-none focus:border-emerald-600 dark:border-neutral-700 dark:bg-neutral-950"
          />
          <button disabled={pending || !text.trim()} className="rounded-full bg-emerald-700 px-4 text-sm font-medium text-white disabled:opacity-50">
            Send
          </button>
        </form>
      </div>

      <div className="space-y-4">
        <div className="rounded-xl border border-neutral-200 p-4 dark:border-neutral-800">
          <p className="mb-2 text-sm font-medium">Chat as</p>
          <div className="grid grid-cols-2 gap-1 rounded-lg bg-neutral-100 p-1 text-sm dark:bg-neutral-800">
            {(["me", "customer"] as const).map((who) => (
              <button
                key={who}
                onClick={() => setAs(who)}
                className={`rounded-md px-2 py-1.5 ${as === who ? "bg-white font-medium shadow-sm dark:bg-neutral-950" : "text-neutral-600 dark:text-neutral-400"}`}
              >
                {who === "me" ? "Me (staff)" : "A customer"}
              </button>
            ))}
          </div>
        </div>
        <div className="rounded-xl border border-neutral-200 p-4 dark:border-neutral-800">
          <p className="mb-2 text-sm font-medium">Try</p>
          <div className="flex flex-col gap-1">
            {(group ? GROUP_SUGGESTIONS : SUGGESTIONS)[as].map((s) => (
              <button
                key={s}
                disabled={pending}
                onClick={() => send({ kind: "text", text: s })}
                className="rounded-md px-2 py-1.5 text-left text-sm text-emerald-800 hover:bg-emerald-50 disabled:opacity-50 dark:text-emerald-400 dark:hover:bg-neutral-800"
              >
                {s}
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
