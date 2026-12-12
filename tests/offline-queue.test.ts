import { describe, expect, it } from "vitest";
import { discard, enqueue, loadQueue, newClientRef, queueKey, retry, saveQueue, sendQueue, type KeyValueStore, type QueuedSale, type SendResult } from "@/lib/offline-queue";
import type { CounterSaleInput } from "@/lib/counter";

const BIZ = "d0000000-0000-0000-0000-000000000001";

function memory(): KeyValueStore & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v), removeItem: (k) => void data.delete(k) };
}

const sale = (n: number, extra: Partial<QueuedSale> = {}): QueuedSale => ({
  input: { clientRef: `00000000-0000-4000-8000-00000000000${n}`, items: [{ productId: "p", qty: 1 }], method: "cash", businessId: BIZ },
  total: n * 1000,
  method: "cash",
  customerName: null,
  lines: 1,
  queuedAt: `2026-12-12T08:0${n}:00.000Z`,
  ...extra,
});

const ok = (input: CounterSaleInput): SendResult => ({ sale: { id: `sale-${input.clientRef.slice(-1)}`, invoiceNo: `INV-0000${input.clientRef.slice(-1)}`, total: 1000 } });

describe("keeping offline sales on the device", () => {
  it("stores the queue per business and removes it when empty", () => {
    const store = memory();
    saveQueue(store, BIZ, [sale(1)]);
    expect(store.data.has(queueKey(BIZ))).toBe(true);
    expect(loadQueue(store, BIZ)).toHaveLength(1);
    expect(loadQueue(store, "another-business")).toEqual([]);
    saveQueue(store, BIZ, []);
    expect(store.data.size).toBe(0);
  });

  it("survives damaged storage", () => {
    const store = memory();
    store.setItem(queueKey(BIZ), "{not json");
    expect(loadQueue(store, BIZ)).toEqual([]);
    store.setItem(queueKey(BIZ), JSON.stringify([{ nonsense: true }, sale(2)]));
    expect(loadQueue(store, BIZ).map((q) => q.total)).toEqual([2000]);
  });

  it("never queues the same sale twice, and can retry or delete one", () => {
    let q = enqueue([], sale(1));
    q = enqueue(q, sale(1));
    q = enqueue(q, sale(2, { error: "A product in the sale has been switched off." }));
    expect(q).toHaveLength(2);
    expect(retry(q, sale(2).input.clientRef)[1].error).toBeUndefined();
    expect(discard(q, sale(1).input.clientRef).map((x) => x.total)).toEqual([2000]);
  });

  it("sends oldest first and empties the queue", async () => {
    const order: string[] = [];
    const r = await sendQueue([sale(1), sale(2)], async (i) => (order.push(i.clientRef), ok(i)));
    expect(order).toEqual([sale(1).input.clientRef, sale(2).input.clientRef]);
    expect(r.queue).toEqual([]);
    expect(r.sent.map((s) => s.invoiceNo)).toEqual(["INV-00001", "INV-00002"]);
    expect(r.offline).toBe(false);
  });

  it("stops at the first network failure and keeps the rest for later", async () => {
    let calls = 0;
    const r = await sendQueue([sale(1), sale(2), sale(3)], async (i) => {
      calls++;
      if (calls === 2) throw new TypeError("Failed to fetch");
      return ok(i);
    });
    expect(calls).toBe(2);
    expect(r.offline).toBe(true);
    expect(r.sent).toHaveLength(1);
    expect(r.queue.map((q) => q.total)).toEqual([2000, 3000]);
    expect(r.queue.every((q) => !q.error)).toBe(true);
  });

  it("keeps a refused sale with its reason, and doesn't try it again by itself", async () => {
    const first = await sendQueue([sale(1), sale(2)], async (i) => (i.clientRef.endsWith("1") ? { error: "Some products were not found." } : ok(i)));
    expect(first.queue).toHaveLength(1);
    expect(first.queue[0].error).toMatch(/not found/);
    expect(first.sent).toHaveLength(1);
    let tried = false;
    const second = await sendQueue(first.queue, async (i) => ((tried = true), ok(i)));
    expect(tried).toBe(false);
    expect(second.queue).toHaveLength(1);
  });

  it("leaves a sale from another business for when that business is open", async () => {
    const r = await sendQueue([sale(1)], async () => ({ otherBusiness: true, error: "This sale was made in another business." }));
    expect(r.queue).toHaveLength(1);
    expect(r.queue[0].error).toBeUndefined();
  });

  it("passes on price warnings", async () => {
    const r = await sendQueue([sale(1)], async (i) => ({ ...ok(i), warning: "Prices changed before this sale was sent" }));
    expect(r.sent[0].warning).toMatch(/Prices changed/);
  });

  it("makes valid, different references", () => {
    const a = newClientRef();
    const b = newClientRef();
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(a).not.toBe(b);
  });
});
