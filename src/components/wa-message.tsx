"use client";
import { Fragment, useState, type ReactNode } from "react";
import type { InboundContent } from "@/lib/whatsapp/inbound";
import type { OutboundMessage } from "@/lib/whatsapp/outbound";

/** WhatsApp-style rendering of messages, shared by the chat simulator and the inbox. */

export interface ChatMessage {
  id: number;
  direction: "in" | "out";
  text: string;
  payload: OutboundMessage | null;
  at: string;
}

/** WhatsApp formatting: *bold*, _italic_, line breaks. */
export function formatText(text: string): ReactNode {
  return text.split("\n").map((line, i, all) => (
    <Fragment key={i}>
      {line.split(/(\*[^*\n]+\*|_[^_\n]+_)/g).map((part, j) =>
        /^\*[^*]+\*$/.test(part) ? (
          <strong key={j}>{part.slice(1, -1)}</strong>
        ) : /^_[^_]+_$/.test(part) ? (
          <em key={j}>{part.slice(1, -1)}</em>
        ) : (
          <Fragment key={j}>{part}</Fragment>
        ),
      )}
      {i < all.length - 1 && <br />}
    </Fragment>
  ));
}

async function openDataUrl(url: string) {
  // Browsers block opening data: URLs directly; turn it into a blob URL first.
  const blob = await (await fetch(url)).blob();
  window.open(URL.createObjectURL(blob), "_blank");
}

export function BotMessage({
  m,
  onReply,
  disabled,
  outgoing = false,
}: {
  m: ChatMessage;
  onReply?: (c: InboundContent) => void;
  disabled: boolean;
  /** Shown as a message the shop sent (green, right side), as in the inbox. */
  outgoing?: boolean;
}) {
  const [listOpen, setListOpen] = useState(false);
  const p = m.payload;
  const bubble = outgoing
    ? "max-w-[85%] rounded-lg rounded-tr-none bg-[#d9fdd3] px-3 py-2 text-sm shadow-sm dark:bg-emerald-900"
    : "max-w-[85%] rounded-lg rounded-tl-none bg-white px-3 py-2 text-sm shadow-sm dark:bg-neutral-800";

  if (p?.type === "document") {
    return (
      <div className={bubble}>
        <button
          disabled={!p.link}
          onClick={() => p.link && openDataUrl(p.link)}
          className="flex w-full items-center gap-3 rounded-md bg-neutral-100 p-2 text-left hover:bg-neutral-200 dark:bg-neutral-700"
        >
          <span className="rounded bg-red-600 px-1.5 py-1 text-[10px] font-bold text-white">PDF</span>
          <span className="font-medium">{p.filename}</span>
        </button>
        {p.caption && <p className="mt-1 text-neutral-600 dark:text-neutral-300">{p.caption}</p>}
      </div>
    );
  }

  const body = p && "body" in p ? p.body : m.text;
  return (
    <div className={`max-w-[85%] ${outgoing ? "flex flex-col items-end" : ""}`}>
      <div className={bubble}>{formatText(body)}</div>
      {p?.type === "buttons" && (
        <div className="mt-1 grid gap-1">
          {p.buttons.map((b) => (
            <button
              key={b.id}
              disabled={disabled || !onReply}
              onClick={() => onReply?.({ kind: "button", id: b.id, title: b.title })}
              className="rounded-lg bg-white px-3 py-2 text-sm font-medium text-sky-700 shadow-sm hover:bg-sky-50 disabled:opacity-50 dark:bg-neutral-800 dark:text-sky-400"
            >
              {b.title}
            </button>
          ))}
        </div>
      )}
      {p?.type === "flow" && (
        <div className="mt-1">
          <button
            onClick={() => setListOpen((o) => !o)}
            className="w-full rounded-lg bg-white px-3 py-2 text-sm font-medium text-sky-700 shadow-sm hover:bg-sky-50 dark:bg-neutral-800 dark:text-sky-400"
          >
            ▤ {p.cta}
          </button>
          {listOpen && (
            <FlowForm
              flow={p}
              disabled={disabled || !onReply}
              onSubmit={(responseJson) => {
                setListOpen(false);
                onReply?.({ kind: "flow", responseJson });
              }}
            />
          )}
        </div>
      )}
      {p?.type === "list" && (
        <div className="mt-1">
          <button
            onClick={() => setListOpen((o) => !o)}
            className="w-full rounded-lg bg-white px-3 py-2 text-sm font-medium text-sky-700 shadow-sm hover:bg-sky-50 dark:bg-neutral-800 dark:text-sky-400"
          >
            ☰ {p.button}
          </button>
          {listOpen && (
            <div className="mt-1 divide-y divide-neutral-100 rounded-lg bg-white shadow-sm dark:divide-neutral-700 dark:bg-neutral-800">
              {p.sections.flatMap((s) => s.rows).map((r) => (
                <button
                  key={r.id}
                  disabled={disabled || !onReply}
                  onClick={() => {
                    setListOpen(false);
                    onReply?.({ kind: "list", id: r.id, title: r.title });
                  }}
                  className="block w-full px-3 py-2 text-left text-sm hover:bg-neutral-50 disabled:opacity-50 dark:hover:bg-neutral-700"
                >
                  <span className="block font-medium">{r.title}</span>
                  {r.description && <span className="block text-xs text-neutral-500">{r.description}</span>}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}


type FlowMessage = Extract<OutboundMessage, { type: "flow" }>;

/**
 * Stands in for the WhatsApp Flow screen in the simulator: the checkout form's fields, answered
 * the way WhatsApp would (response_json with the flow_token and the form's payload).
 */
function FlowForm({ flow, disabled, onSubmit }: { flow: FlowMessage; disabled: boolean; onSubmit: (responseJson: string) => void }) {
  const areas = (flow.data?.areas as { id: string; title: string; description?: string }[] | undefined) ?? [];
  const [fulfilment, setFulfilment] = useState<"delivery" | "collection" | "">("");
  const [area, setArea] = useState("");
  const [address, setAddress] = useState("");
  const field = "w-full rounded-md border border-neutral-300 bg-white px-2 py-1.5 text-sm dark:border-neutral-600 dark:bg-neutral-900";
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (!fulfilment) return;
        onSubmit(JSON.stringify({ flow_token: flow.flowToken, fulfilment, ...(area && { area }), ...(address.trim() && { address: address.trim() }) }));
      }}
      className="mt-1 space-y-3 rounded-lg bg-white p-3 text-sm shadow-sm dark:bg-neutral-800"
    >
      <p className="font-semibold">Delivery details</p>
      <fieldset className="space-y-1">
        <legend className="mb-1 text-xs text-neutral-500">Delivery or collection</legend>
        {(
          [
            ["delivery", "Delivery"],
            ["collection", "Collect from the shop"],
          ] as const
        ).map(([v, label]) => (
          <label key={v} className="flex items-center gap-2">
            <input type="radio" name="fulfilment" value={v} checked={fulfilment === v} onChange={() => setFulfilment(v)} /> {label}
          </label>
        ))}
      </fieldset>
      {flow.data?.has_areas === true && (
        <label className="block">
          <span className="mb-1 block text-xs text-neutral-500">Delivery area</span>
          <select value={area} onChange={(e) => setArea(e.target.value)} className={field}>
            <option value="">Choose…</option>
            {areas.map((a) => (
              <option key={a.id} value={a.id}>
                {a.title}
                {a.description ? ` (${a.description})` : ""}
              </option>
            ))}
          </select>
        </label>
      )}
      <label className="block">
        <span className="mb-1 block text-xs text-neutral-500">Delivery address</span>
        <textarea value={address} onChange={(e) => setAddress(e.target.value)} rows={2} maxLength={300} className={field} />
      </label>
      <button disabled={disabled || !fulfilment} className="w-full rounded-full bg-emerald-700 py-2 font-medium text-white disabled:opacity-50">
        Continue
      </button>
    </form>
  );
}
