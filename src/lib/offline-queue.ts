/**
 * The counter's offline queue: sales made without internet are kept on the device (localStorage)
 * and sent, oldest first, when the connection is back. Every sale carries its own reference
 * (clientRef), so sending one twice records it once. Pure apart from the storage passed in, so it
 * can be unit-tested.
 */
import type { CounterSaleInput } from "./counter";

export interface QueuedSale {
  input: CounterSaleInput;
  /** For the list on screen. */
  total: number;
  method: string;
  customerName: string | null;
  lines: number;
  queuedAt: string;
  /** Set when the server refused it (e.g. a product was deleted): a person has to look. */
  error?: string;
}

/** What the server action returns, as far as the queue cares. */
export interface SendResult {
  error?: string;
  otherBusiness?: boolean;
  sale?: { id: string; invoiceNo: string; total: number };
  warning?: string;
  already?: boolean;
}

export interface SentSale {
  clientRef: string;
  invoiceNo: string;
  saleId: string;
  total: number;
  warning?: string;
}

export interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export const queueKey = (businessId: string) => `morekisi:till-queue:${businessId}`;

export function loadQueue(store: KeyValueStore, businessId: string): QueuedSale[] {
  try {
    const raw = store.getItem(queueKey(businessId));
    const parsed = raw ? (JSON.parse(raw) as unknown) : [];
    return Array.isArray(parsed) ? parsed.filter((q): q is QueuedSale => !!q && typeof q === "object" && typeof (q as QueuedSale).input?.clientRef === "string") : [];
  } catch {
    return [];
  }
}

export function saveQueue(store: KeyValueStore, businessId: string, queue: QueuedSale[]): void {
  if (queue.length) store.setItem(queueKey(businessId), JSON.stringify(queue));
  else store.removeItem(queueKey(businessId));
}

/** A new sale goes to the back of the queue (never twice). */
export function enqueue(queue: QueuedSale[], sale: QueuedSale): QueuedSale[] {
  return queue.some((q) => q.input.clientRef === sale.input.clientRef) ? queue : [...queue, sale];
}

export const discard = (queue: QueuedSale[], clientRef: string) => queue.filter((q) => q.input.clientRef !== clientRef);

/** Clears a refusal so the sale is tried again. */
export const retry = (queue: QueuedSale[], clientRef: string) => queue.map((q) => (q.input.clientRef === clientRef ? { ...q, error: undefined } : q));

/**
 * Sends waiting sales oldest first. A send that throws (no connection, server down) stops the run:
 * that sale and the ones after it stay queued for next time. A refusal is kept with its reason;
 * a sale for another business is left alone.
 */
export async function sendQueue(queue: QueuedSale[], send: (input: CounterSaleInput) => Promise<SendResult>): Promise<{ queue: QueuedSale[]; sent: SentSale[]; offline: boolean }> {
  const left: QueuedSale[] = [];
  const sent: SentSale[] = [];
  let offline = false;
  for (const q of queue) {
    if (offline || q.error) {
      left.push(q);
      continue;
    }
    let r: SendResult;
    try {
      r = await send(q.input);
    } catch {
      offline = true;
      left.push(q);
      continue;
    }
    if (r.sale) sent.push({ clientRef: q.input.clientRef, invoiceNo: r.sale.invoiceNo, saleId: r.sale.id, total: r.sale.total, warning: r.warning });
    else if (r.otherBusiness) left.push(q);
    else left.push({ ...q, error: r.error ?? "The sale couldn't be saved." });
  }
  return { queue: left, sent, offline };
}

/** A random reference for a sale. crypto.randomUUID only exists on https/localhost; fall back to random bytes. */
export function newClientRef(): string {
  const c = globalThis.crypto;
  if (typeof c?.randomUUID === "function") return c.randomUUID();
  const b = new Uint8Array(16);
  if (c?.getRandomValues) c.getRandomValues(b);
  else for (let i = 0; i < 16; i++) b[i] = Math.floor(Math.random() * 256);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
