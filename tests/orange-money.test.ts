import { beforeEach, describe, expect, it } from "vitest";
import {
  clearOrangeTokenCache,
  createWebPayment,
  orangeMoneySettings,
  parseCredentials,
  parseNotification,
  transactionStatus,
  type FetchLike,
  type OrangeMoneyConfig,
} from "@/lib/payments/orange-money";

const cfg: OrangeMoneyConfig = { apiBase: "https://api.orange.test", country: "bw", currency: "BWP", clientId: "cid", clientSecret: "csec", merchantKey: "mk1" };

/** A fake Orange: records calls, answers from a script. */
function fakeOrange(answers: Record<string, { status?: number; body: unknown }>) {
  const calls: { url: string; headers: Record<string, string>; body: string }[] = [];
  const f: FetchLike = async (url, init) => {
    calls.push({ url, headers: init.headers, body: init.body });
    const key = Object.keys(answers).find((k) => url.endsWith(k))!;
    const a = answers[key];
    return { ok: (a.status ?? 200) < 300, status: a.status ?? 200, json: async () => a.body };
  };
  return { f, calls };
}

beforeEach(() => clearOrangeTokenCache());

describe("Orange Money Web Payment", () => {
  it("signs in once, starts a payment in Pula with the merchant key, and returns the tokens", async () => {
    const { f, calls } = fakeOrange({
      "/oauth/v3/token": { body: { access_token: "AT", expires_in: 3600 } },
      "/webpayment": { status: 201, body: { status: 201, message: "OK", pay_token: "PT", payment_url: "https://pay.orange/x", notif_token: "NT" } },
    });
    const p = { orderId: "PAY-1", amount: 18950, returnUrl: "r", cancelUrl: "c", notifUrl: "n", reference: "Demo Hardware" };
    expect(await createWebPayment(cfg, p, f)).toEqual({ paymentUrl: "https://pay.orange/x", payToken: "PT", notifToken: "NT" });
    await createWebPayment(cfg, p, f);
    expect(calls.filter((c) => c.url.endsWith("/oauth/v3/token"))).toHaveLength(1); // token reused
    expect(calls[0].headers.Authorization).toBe(`Basic ${Buffer.from("cid:csec").toString("base64")}`);
    expect(calls[1].url).toBe("https://api.orange.test/orange-money-webpay/bw/v1/webpayment");
    expect(calls[1].headers.Authorization).toBe("Bearer AT");
    expect(JSON.parse(calls[1].body)).toMatchObject({ merchant_key: "mk1", currency: "BWP", order_id: "PAY-1", amount: 189.5, notif_url: "n", lang: "en" });
  });

  it("explains failures", async () => {
    const bad = fakeOrange({ "/oauth/v3/token": { status: 401, body: { error_description: "invalid client" } } });
    await expect(createWebPayment(cfg, { orderId: "x", amount: 100, returnUrl: "", cancelUrl: "", notifUrl: "", reference: "" }, bad.f)).rejects.toThrow(/sign-in failed \(401: invalid client\)/);
    const refused = fakeOrange({ "/oauth/v3/token": { body: { access_token: "AT" } }, "/webpayment": { status: 400, body: { message: "Invalid merchant key" } } });
    await expect(createWebPayment(cfg, { orderId: "x", amount: 100, returnUrl: "", cancelUrl: "", notifUrl: "", reference: "" }, refused.f)).rejects.toThrow(/Invalid merchant key/);
  });

  it("reads the transaction status", async () => {
    const { f, calls } = fakeOrange({ "/oauth/v3/token": { body: { access_token: "AT" } }, "/transactionstatus": { body: { status: "SUCCESS", txnid: "MP2612.1234" } } });
    expect(await transactionStatus(cfg, { orderId: "PAY-1", amount: 18950, payToken: "PT" }, f)).toEqual({ status: "SUCCESS", txnid: "MP2612.1234" });
    expect(JSON.parse(calls[1].body)).toEqual({ order_id: "PAY-1", amount: 189.5, pay_token: "PT" });
    const odd = fakeOrange({ "/oauth/v3/token": { body: { access_token: "AT2" } }, "/transactionstatus": { body: { status: "weird" } } });
    clearOrangeTokenCache();
    expect((await transactionStatus(cfg, { orderId: "x", amount: 1, payToken: "p" }, odd.f)).status).toBe("UNKNOWN");
  });

  it("notifications need a notif_token; saved credentials need all three parts", () => {
    expect(parseNotification({ status: "SUCCESS", notif_token: "NT", txnid: "T1" })).toEqual({ notifToken: "NT", status: "SUCCESS", txnid: "T1" });
    expect(parseNotification({ status: "SUCCESS" })).toBeNull();
    expect(parseNotification("nonsense")).toBeNull();
    expect(parseCredentials(JSON.stringify({ client_id: "a", client_secret: "b", merchant_key: "c" }))).toEqual({ clientId: "a", clientSecret: "b", merchantKey: "c" });
    expect(parseCredentials(JSON.stringify({ client_id: "a" }))).toBeNull();
    expect(parseCredentials("{bad")).toBeNull();
  });

  it("settings: sandbox by default, Morekisi's own account only when all three are set", () => {
    expect(orangeMoneySettings({})).toMatchObject({ apiBase: "https://api.orange.com", country: "dev", currency: "OUV", platform: null });
    expect(orangeMoneySettings({ ORANGE_MONEY_CLIENT_ID: "a", ORANGE_MONEY_CLIENT_SECRET: "b", ORANGE_MONEY_MERCHANT_KEY: "c", ORANGE_MONEY_COUNTRY: "bw" }).platform).toEqual({
      clientId: "a",
      clientSecret: "b",
      merchantKey: "c",
    });
  });
});
