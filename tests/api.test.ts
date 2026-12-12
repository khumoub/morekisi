import { describe, expect, it } from "vitest";
import { bearerKey, generateApiKey, hashApiKey, keyPrefix } from "@/lib/api/keys";
import { customerInput, listParams, paymentInput, productInput, saleInput, stockCountInput } from "@/lib/api/validate";
import { COUNTRIES } from "@/lib/countries";
import { isPrivateAddress, signatureHeader, verifySignature, webhookUrlProblem } from "@/lib/webhooks/events";

const BW = COUNTRIES.BW;
const P1 = "11111111-1111-4111-8111-111111111111";
const REF = "7b1f9c62-3a51-4d2e-9a0e-5b8c1d2e3f40";

describe("API keys", () => {
  it("are long, random, recognisable and stored only as a hash", () => {
    const a = generateApiKey();
    const b = generateApiKey();
    expect(a).toMatch(/^mk_live_[A-Za-z0-9]{40}$/);
    expect(a).not.toBe(b);
    expect(hashApiKey(a)).toMatch(/^[0-9a-f]{64}$/);
    expect(hashApiKey(a)).toBe(hashApiKey(a));
    expect(keyPrefix(a)).toBe(a.slice(0, 12));
  });

  it("are read from the Authorization header only in the expected form", () => {
    const k = generateApiKey();
    expect(bearerKey(`Bearer ${k}`)).toBe(k);
    expect(bearerKey(k)).toBeNull();
    expect(bearerKey(`Bearer ${k}x`)).toBeNull();
    expect(bearerKey(null)).toBeNull();
  });
});

describe("webhook signatures", () => {
  const body = '{"type":"sale.created"}';
  it("verify with the right secret and refuse tampering, other secrets and old timestamps", () => {
    const h = signatureHeader("whsec_x", body, 1_765_534_500);
    expect(h).toMatch(/^t=1765534500,v1=[0-9a-f]{64}$/);
    expect(verifySignature("whsec_x", body, h, 1_765_534_560)).toBe(true);
    expect(verifySignature("whsec_x", body + " ", h, 1_765_534_560)).toBe(false);
    expect(verifySignature("whsec_y", body, h, 1_765_534_560)).toBe(false);
    expect(verifySignature("whsec_x", body, h, 1_765_534_500 + 301)).toBe(false);
    expect(verifySignature("whsec_x", body, "t=1,v1=zz", 1)).toBe(false);
  });
});

describe("webhook addresses", () => {
  it("recognises private and special addresses", () => {
    for (const ip of [
      "127.0.0.1",
      "10.1.2.3",
      "172.16.0.1",
      "172.31.255.255",
      "192.168.1.1",
      "169.254.169.254",
      "100.64.0.1",
      "0.0.0.0",
      "::1",
      "fd00::1",
      "fe80::1",
      "::ffff:10.0.0.1",
      "not-an-ip",
    ]) {
      expect(isPrivateAddress(ip), ip).toBe(true);
    }
    for (const ip of ["8.8.8.8", "172.32.0.1", "41.223.1.1", "2c0f:f248::1"]) expect(isPrivateAddress(ip), ip).toBe(false);
  });

  it("must be https on the internet (local testing may allow http and private addresses)", () => {
    expect(webhookUrlProblem("https://erp.example.co.bw/hooks/morekisi")).toBeNull();
    expect(webhookUrlProblem("http://erp.example.co.bw/hook")).toMatch(/https/);
    expect(webhookUrlProblem("https://localhost/hook")).toMatch(/not on the internet/);
    expect(webhookUrlProblem("https://10.0.0.5/hook")).toMatch(/not on the internet/);
    expect(webhookUrlProblem("https://[::1]/hook")).toMatch(/not on the internet/);
    expect(webhookUrlProblem("https://user:pw@example.com/")).toMatch(/password/);
    expect(webhookUrlProblem("example.com/hook")).toMatch(/full address/);
    expect(webhookUrlProblem("http://localhost:4555/hook", true)).toBeNull();
    expect(webhookUrlProblem("ftp://localhost/hook", true)).toMatch(/https/);
  });
});

describe("API input checks", () => {
  it("products: name and price needed to add; only changed fields to update; money in minor units", () => {
    expect(productInput({ name: "Paint 5L", price: 25000 }, false)).toEqual({ ok: true, value: { name: "Paint 5L", unit: "each", sell_price: 25000 } });
    expect(productInput({ name: "Paint" }, false)).toMatchObject({ ok: false, error: expect.stringContaining('"price"') });
    expect(productInput({ price: 250.5 }, true)).toMatchObject({ ok: false });
    expect(productInput({ trade_price: null, active: false }, true)).toEqual({ ok: true, value: { trade_price: null, active: false } });
    expect(productInput({ barcode: "60 0123 4567" }, true)).toEqual({ ok: true, value: { barcode: "6001234567" } });
    expect(productInput({ colour: "red" }, true)).toEqual({ ok: false, error: "Unknown field: colour." });
    expect(productInput({}, true)).toEqual({ ok: false, error: "Nothing to change." });
    expect(productInput([], false)).toEqual({ ok: false, error: "Send a JSON object." });
  });

  it("customers: phone numbers become international (and the WhatsApp id), tags are tidied", () => {
    expect(customerInput({ name: "Kabelo", phone: "71 234 567", tags: ["Builder", "builder "] }, false, BW)).toEqual({
      ok: true,
      value: { name: "Kabelo", phone: "+26771234567", wa_id: "26771234567", tags: ["builder"] },
    });
    expect(customerInput({ name: "K" }, false, BW)).toMatchObject({ ok: false });
    expect(customerInput({ phone: "123" }, true, BW)).toMatchObject({ ok: false, error: expect.stringContaining("phone") });
    expect(customerInput({ phone: null }, true, BW)).toEqual({ ok: true, value: { phone: null, wa_id: null } });
    expect(customerInput({ credit_limit: -1 }, true, BW)).toMatchObject({ ok: false });
  });

  it("sales: a reference is needed, items and payment are checked", () => {
    const ok = saleInput({ reference: REF, payment_method: "orange_money", items: [{ product_id: P1, qty: 2, unit_price: 9000 }] });
    expect(ok).toEqual({ ok: true, value: { reference: REF, method: "orange_money", customerId: null, soldAt: null, items: [{ productId: P1, qty: 2, unitPrice: 9000 }] } });
    expect(saleInput({ payment_method: "cash", items: [{ product_id: P1, qty: 1 }] })).toMatchObject({ ok: false, error: expect.stringContaining('"reference"') });
    expect(saleInput({ reference: REF, payment_method: "credit", items: [{ product_id: P1, qty: 1 }] })).toMatchObject({
      ok: false,
      error: expect.stringContaining("customer_id"),
    });
    expect(saleInput({ reference: REF, payment_method: "bitcoin", items: [{ product_id: P1, qty: 1 }] })).toMatchObject({
      ok: false,
      error: expect.stringContaining("payment_method"),
    });
    expect(saleInput({ reference: REF, payment_method: "cash", items: [] })).toMatchObject({ ok: false });
    expect(saleInput({ reference: REF, payment_method: "cash", items: [{ product_id: P1, qty: 1, colour: "x" }] })).toMatchObject({
      ok: false,
      error: "In items: Unknown field: colour.",
    });
    expect(saleInput({ reference: REF, payment_method: "cash", sold_at: "2999-01-01T00:00:00Z", items: [{ product_id: P1, qty: 1 }] })).toMatchObject({
      ok: false,
      error: expect.stringContaining("future"),
    });
  });

  it("payments and stock counts", () => {
    expect(paymentInput({ customer_id: P1, amount: 5000, method: "myzaka" }, BW)).toEqual({ ok: true, value: { customerId: P1, amount: 5000, method: "myzaka", reference: null } });
    expect(paymentInput({ customer_id: P1, amount: 5000, method: "credit" }, BW)).toMatchObject({ ok: false });
    expect(paymentInput({ customer_id: P1, amount: 0, method: "cash" }, BW)).toMatchObject({ ok: false });
    expect(stockCountInput({ items: [{ product_id: P1, counted: 12 }] })).toEqual({ ok: true, value: { items: [{ product_id: P1, counted: 12 }], branchId: null } });
    expect(
      stockCountInput({
        items: [
          { product_id: P1, counted: 1 },
          { product_id: P1, counted: 2 },
        ],
      }),
    ).toMatchObject({ ok: false });
    expect(stockCountInput({ items: [{ product_id: P1, counted: -1 }] })).toMatchObject({ ok: false });
  });

  it("list parameters: limit, page cursor and the resource's own filters", () => {
    expect(listParams(new URLSearchParams(""), [])).toEqual({ ok: true, value: { limit: 50, after: null, filters: {} } });
    expect(listParams(new URLSearchParams(`limit=10&starting_after=${P1}&from=2026-12-01&active=false`), ["from", "active"])).toEqual({
      ok: true,
      value: { limit: 10, after: P1, filters: { from: "2026-12-01T00:00:00.000Z", active: false } },
    });
    expect(listParams(new URLSearchParams("limit=500"), [])).toMatchObject({ ok: false });
    expect(listParams(new URLSearchParams("colour=red"), ["from"])).toMatchObject({ ok: false, error: expect.stringContaining("Unknown filter") });
    expect(listParams(new URLSearchParams("from=yesterday"), ["from"])).toMatchObject({ ok: false });
  });
});
