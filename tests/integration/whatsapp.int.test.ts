/**
 * End-to-end: WhatsApp messages → real engine → real Supabase (local Docker stack) → database.
 * Only the AI is scripted (FakeAI) and WhatsApp sending is captured instead of calling Meta.
 *
 *   docker compose up -d && npm run test:integration
 */
import { readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
import { beforeAll, describe, expect, it } from "vitest";
import { supabaseRepo } from "@/lib/db/supabase-repo";
import { handleInbound, handleUserIdChange } from "@/lib/engine/handle";
import type { OutboundMessage } from "@/lib/whatsapp/outbound";
import { FakeAI } from "../fake-shop";
import { parseSocialWebhook } from "@/lib/social/meta";
import { recordSocialEvents } from "@/lib/social/receive";
import { confirmOrangePayment, startOrangePayment } from "@/lib/payments/orange-money-service";
import type { FetchLike } from "@/lib/payments/orange-money";

const env = Object.fromEntries(
  readFileSync("docker/local.env", "utf8")
    .split("\n")
    .filter((l) => /^[A-Z_]+=/.test(l))
    .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]),
);
const URL_ = process.env.SUPABASE_TEST_URL ?? "http://localhost:8000";
const db = createClient(URL_, env.SERVICE_ROLE_KEY, { auth: { persistSession: false } });
const repo = supabaseRepo(db);

const SHOP_NUMBER = "100000000000001"; // seeded wa_accounts row
const STAFF = "26771234568"; // Kago Sello (staff)
const OWNER = "26771234567"; // Neo Molefe (owner)
const CUSTOMER = `2677${Date.now() % 10_000_000}`.padEnd(11, "0"); // a new customer each run
const run = Date.now();

const sent: { to: string; msg: OutboundMessage }[] = [];
const files: { filename: string; data: Buffer }[] = [];
let n = 0;

async function say(
  from: string,
  content: string | { kind: "button" | "list"; id: string; title: string } | { kind: "image"; mediaId: string; caption?: string },
  ai: FakeAI | null = null,
  who: { phone?: string | null; userId?: string } = {},
) {
  return handleInbound(
    {
      repo,
      ai,
      messengerFor: () => ({
        send: async (to, msg) => (sent.push({ to, msg }), { ok: true, messageId: `out-${run}-${++n}` }),
        sendFile: async (_to, file) => (files.push({ filename: file.filename, data: file.data }), { ok: true, messageId: `file-${run}-${++n}` }),
        downloadMedia: async (mediaId) => ({ data: Buffer.from(`picture ${mediaId}`), mimeType: "image/png" }),
      }),
    },
    {
      phoneNumberId: SHOP_NUMBER,
      from,
      ...("phone" in who && { phone: who.phone }),
      ...(who.userId && { userId: who.userId }),
      profileName: "Integration Test",
      messageId: `in-${run}-${++n}`,
      timestamp: new Date(),
      content: typeof content === "string" ? { kind: "text", text: content } : content,
      raw: {},
    },
  );
}
const lastText = () => {
  const m = sent.at(-1)!.msg;
  return m.type === "text" ? m.text : "body" in m ? m.body : "";
};
const onHand = async (sku: string) => {
  const { data: p } = await db.from("products").select("id").eq("sku", sku).single();
  const { data: s } = await db.from("product_stock").select("on_hand").eq("product_id", p!.id).single();
  return Number(s!.on_hand);
};

beforeAll(async () => {
  const { error } = await db.from("businesses").select("id").limit(1);
  if (error) throw new Error(`Local Supabase not reachable at ${URL_} — run "docker compose up -d" first (${error.message})`);
});

describe("WhatsApp → engine → local Supabase", () => {
  it("routes staff to the back office and answers stock from the real database", async () => {
    expect(await say(STAFF, "stock rebar y12")).toBe("office");
    expect(lastText()).toMatch(/\*Rebar Y12 6m\*: \d+ each/);
  });

  it("records a credit sale with confirmation, sends a real invoice PDF, and updates stock and balance", async () => {
    const msg = `sold 2 cement 42.5 and 1 rebar to tlotlo on credit (${run})`;
    const ai = new FakeAI({
      [msg]: {
        intent: "record_sale",
        items: [
          { product: "Cement 42.5N 50kg", qty: 2, unit_price: null },
          { product: "Rebar Y12 6m", qty: 1, unit_price: null },
        ],
        customer: "tlotlo",
        payment_method: "credit",
      },
    });
    const cementBefore = await onHand("CEM425");
    const { data: prices } = await db.from("products").select("sku, sell_price").in("sku", ["CEM425", "Y12"]);
    const price = (sku: string) => Number(prices!.find((p) => p.sku === sku)!.sell_price);
    const total = 2 * price("CEM425") + price("Y12");
    const pula = `P${(total / 100).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ",")}`;
    const { data: balBefore } = await db.from("customer_balances").select("balance").eq("name", "Tlotlo Ntsima").single();

    await say(STAFF, msg, ai);
    expect(lastText()).toContain("🧾 *Sale — Tlotlo Ntsima*");
    expect(lastText()).toContain("2 × Cement 42.5N 50kg");
    const { data: pending } = await db.from("pending_actions").select("kind").eq("user_id", "d1000000-0000-0000-0000-000000000002");
    expect(pending).toEqual([{ kind: "sale" }]);

    await say(STAFF, { kind: "button", id: "pa:yes", title: "✅ Confirm" }, ai);
    expect(lastText()).toContain(`: ${pula}.`);
    expect(lastText()).toMatch(/✅ Saved as \*INV-\d{5}\*/);
    expect(files.at(-1)!.filename).toMatch(/^INV-\d{5}\.pdf$/);
    expect(files.at(-1)!.data.subarray(0, 5).toString()).toBe("%PDF-");

    expect(await onHand("CEM425")).toBe(cementBefore - 2);
    const { data: balAfter } = await db.from("customer_balances").select("balance").eq("name", "Tlotlo Ntsima").single();
    expect(Number(balAfter!.balance)).toBe(Number(balBefore!.balance) + total);
    const { count } = await db.from("pending_actions").select("*", { count: "exact", head: true }).eq("user_id", "d1000000-0000-0000-0000-000000000002");
    expect(count).toBe(0);
  });

  it("records a payment and receives stock", async () => {
    const pay = `tlotlo paid 100 orange money (${run})`;
    const receive = `received 10 nails (${run})`;
    const ai = new FakeAI({
      [pay]: { intent: "record_payment", customer: "tlotlo", amount: 100, payment_method: "orange_money" },
      [receive]: { intent: "stock_in", items: [{ product: "Nails 75mm 1kg", qty: 10, unit_price: 21 }], supplier: "Test Supplier" },
    });
    await say(STAFF, pay, ai);
    await say(STAFF, "yes", ai);
    expect(lastText()).toMatch(/✅ Payment saved \(\*RCPT-\d{5}\*\): P100\.00 from Tlotlo Ntsima/);

    const before = await onHand("NAIL75");
    await say(STAFF, receive, ai);
    await say(STAFF, "ok", ai);
    expect(await onHand("NAIL75")).toBe(before + 10);
    const { data: cost } = await db.from("products").select("cost_price").eq("sku", "NAIL75").single();
    expect(Number(cost!.cost_price)).toBe(2100);
  });

  it("reports sales with profit for the owner only", async () => {
    const ai = new FakeAI({ "sales today": { intent: "report", period: "today" } });
    await say(OWNER, "sales today", ai);
    expect(lastText()).toContain("Gross profit");
    await say(STAFF, "sales today", ai);
    expect(lastText()).not.toContain("profit");
  });

  it("creates a customer from a new WhatsApp number and remembers the conversation", async () => {
    expect(await say(CUSTOMER, "hi")).toBe("store");
    expect(lastText()).toContain("Welcome to *Demo Hardware*");
    const { data: c } = await db.from("customers").select("name, source").eq("wa_id", CUSTOMER).single();
    expect(c).toEqual({ name: "Integration Test", source: "whatsapp" });
    const { data: conv } = await db.from("conversations").select("id").eq("wa_id", CUSTOMER).single();
    const history = await repo.recentMessages(conv!.id, 10);
    expect(history.map((h) => h.direction)).toEqual(["in", "out"]);
  });
});

describe("quotations on the real database", () => {
  it("creates a quotation PDF, then converts it to a sale at the quoted price", async () => {
    const make = `quote mpho 3 paint at 850 (${run})`;
    const ai = new FakeAI({
      [make]: { intent: "create_quote", items: [{ product: "Plascon Wall Paint White 20L", qty: 3, unit_price: 850 }], customer: `Mpho Test ${run}` },
    });
    await say(OWNER, make, ai);
    // Earlier runs leave similar names behind; then the bot asks which customer: pick "someone else".
    if (lastText().includes("Which customer")) await say(OWNER, { kind: "list", id: "pick:new", title: "Someone else" }, ai);
    expect(lastText()).toContain("📝 *Quotation");
    await say(OWNER, "yes", ai);
    const quoteNo = /Quotation \*(QT-\d{5})\*/.exec(lastText())![1];
    expect(files.at(-1)!.filename).toBe(`${quoteNo}.pdf`);
    const paintBefore = await onHand("PW20");

    const accept = `${quoteNo} accepted, cash`;
    const ai2 = new FakeAI({ [accept]: { intent: "accept_quote", quote_no: quoteNo, payment_method: "cash" } });
    await say(OWNER, accept, ai2);
    expect(lastText()).toContain(`Sale from ${quoteNo}`);
    await say(OWNER, { kind: "button", id: "pa:yes", title: "✅ Confirm" }, ai2);
    expect(lastText()).toMatch(new RegExp(`✅ ${quoteNo} accepted and saved as \\*INV-\\d{5}\\*: P2,550\\.00\\.`));
    expect(await onHand("PW20")).toBe(paintBefore - 3);
    const { data: q } = await db.from("quotations").select("status").eq("quote_no", quoteNo).single();
    expect(q!.status).toBe("accepted");
  });
});

describe("customer ordering on the real database", () => {
  it("cart → delivery to a listed area → order waiting for approval, owner alerted", async () => {
    const buyer = `2677${(run + 7) % 10_000_000}`.padEnd(11, "1");
    await say(buyer, "add 2 rebar y10");
    expect(lastText()).toContain("Added 2 × Rebar Y10 6m.");
    await say(buyer, { kind: "button", id: "co:start", title: "✅ Checkout" });
    await say(buyer, { kind: "button", id: "co:delivery", title: "🚚 Delivery" });
    await say(buyer, { kind: "list", id: "area:0", title: "Tlokweng" });
    await say(buyer, "Plot 12, Tlokweng");
    expect(lastText()).toContain("Delivery fee: P150.00");
    await say(buyer, { kind: "button", id: "co:place", title: "✅ Place order" });

    const orderNo = /order \*(ORD-\d{5})\*/.exec(sent.filter((x) => x.to === buyer).map((x) => ("text" in x.msg ? x.msg.text : "")).join("\n"))![1];
    const { data: o } = await db.from("orders").select("status, delivery_area, delivery_fee, items_total, total").eq("order_no", orderNo).single();
    expect(o).toMatchObject({ status: "pending_approval", delivery_area: "Tlokweng" });
    expect(Number(o!.delivery_fee)).toBe(15000);
    expect(Number(o!.total)).toBe(Number(o!.items_total) + 15000);
    expect(sent.some((x) => x.to === OWNER && JSON.stringify(x.msg).includes(`New order ${orderNo}`))).toBe(true);
  });
});

describe("reminders and promotions on the real database", () => {
  it("reminds customers who owe, respects STOP, and sends a promotion to a segment", async () => {
    // Server modules read these; point them at the local stack and log messages instead of calling Meta
    Object.assign(process.env, {
      MOREKISI_SIMULATOR: "true",
      NEXT_PUBLIC_SUPABASE_URL: URL_,
      SUPABASE_SERVICE_ROLE_KEY: env.SERVICE_ROLE_KEY,
      WHATSAPP_VERIFY_TOKEN: "test",
      WHATSAPP_APP_SECRET: "test",
    });
    const { dueReminders, sendReminders, segmentRecipients, sendCampaign } = await import("@/lib/crm/messaging");
    const shopId = "d0000000-0000-0000-0000-000000000001";
    await db.from("customers").update({ last_reminded_at: null, opted_out_at: null }).eq("business_id", shopId);

    const due = await dueReminders(shopId);
    expect(due.map((d) => d.name)).toContain("Kabelo Molefe");
    const kabelo = due.find((d) => d.name === "Kabelo Molefe")!;

    // Kabelo replies STOP → no more reminders
    await say(kabelo.waId, "STOP");
    expect(lastText()).toContain("won't send you reminders");
    expect((await dueReminders(shopId)).map((d) => d.name)).not.toContain("Kabelo Molefe");
    await say(kabelo.waId, "START");

    const r = await sendReminders(shopId);
    expect(r.sent).toBeGreaterThan(0);
    expect((await dueReminders(shopId)).length).toBe(0); // reminded: not due again for N days

    const owing = await segmentRecipients(shopId, { kind: "owing" });
    const { data: c } = await db.from("campaigns").insert({ business_id: shopId, name: `Test ${run}`, message: "Cement P89 until Saturday", segment: { kind: "owing" } }).select("id").single();
    const sent = await sendCampaign(c!.id);
    expect(sent.sent).toBe(owing.length);
    expect((await sendCampaign(c!.id)).sent).toBe(0); // can't send twice
  });
});

describe("lay-bye on the real database", () => {
  it("deposit sets stock aside; WhatsApp instalments; collection becomes a sale", async () => {
    const shopId = "d0000000-0000-0000-0000-000000000001";
    const { data: paint } = await db.from("products").select("id").eq("sku", "PW20").single();
    const availBefore = Number((await db.from("product_stock").select("available").eq("product_id", paint!.id).single()).data!.available);
    const l = await repo.createLayby({ businessId: shopId, userId: "d1000000-0000-0000-0000-000000000002", customerId: "d4000000-0000-0000-0000-000000000003", items: [{ productId: paint!.id, qty: 1, unitPrice: null }], deposit: 10000, method: "cash" });
    expect(l.laybyNo).toMatch(/^LB-\d{5}$/);
    const availAfter = Number((await db.from("product_stock").select("available").eq("product_id", paint!.id).single()).data!.available);
    expect(availAfter).toBe(availBefore - 1);

    await say(STAFF, `${l.laybyNo} paid ${(l.total - 10000) / 100} om`);
    expect(lastText()).toContain("This completes the lay-bye");
    await say(STAFF, "yes");
    const toStaff = sent.filter((x) => x.to === STAFF).map((x) => ("text" in x.msg ? x.msg.text : ""));
    expect(toStaff.at(-1)).toContain("Fully paid: ready to collect");
    await say(STAFF, `${l.laybyNo} collected`);
    await say(STAFF, "yes");
    expect(sent.filter((x) => x.to === STAFF).map((x) => ("text" in x.msg ? x.msg.text : "")).at(-1)).toMatch(/collected\. Invoice \*INV-\d{5}\*/);
    const { data: done } = await db.from("laybys").select("status, sale_id").eq("id", l.id).single();
    expect(done!.status).toBe("collected");
    const { data: sale } = await db.from("sales").select("payment_method").eq("id", done!.sale_id).single();
    expect(sale!.payment_method).toBe("layby");
  });
});

describe("WhatsApp usernames on the real database", () => {
  it("remembers staff by user id, so they're still known when their number is hidden", async () => {
    const id = `BW.staff${run}`;
    await say(STAFF, "stock rebar y12", null, { userId: id });
    expect(await say(id, "stock rebar y12", null, { phone: null, userId: id })).toBe("office");
    expect(sent.at(-1)!.to).toBe(id);
    expect(lastText()).toMatch(/\*Rebar Y12 6m\*: \d+ each/);
  });

  it("creates hidden-number customers without a phone and follows a re-issued user id", async () => {
    const id = `BW.cust${run}`;
    expect(await say(id, "hi", null, { phone: null, userId: id })).toBe("store");
    const { data: c } = await db.from("customers").select("id, phone, wa_id, wa_user_id, name").eq("wa_user_id", id).single();
    expect(c).toMatchObject({ phone: null, wa_id: id, name: "Integration Test" });

    await handleUserIdChange(repo, { phoneNumberId: SHOP_NUMBER, previousUserId: id, userId: `${id}b`, phone: null });
    await say(`${id}b`, "hi again", null, { phone: null, userId: `${id}b` });
    const { data: after } = await db.from("customers").select("id, wa_id").eq("wa_user_id", `${id}b`).single();
    expect(after).toEqual({ id: c!.id, wa_id: `${id}b` });
    const { count } = await db.from("conversations").select("id", { count: "exact", head: true }).in("wa_user_id", [id, `${id}b`]);
    expect(count).toBe(1);
  });

  it("links a hidden staff number with a one-time code", async () => {
    const id = `BW.join${run}`;
    await db.from("business_users").update({ link_code: "246810", link_code_expires_at: new Date(Date.now() + 60_000).toISOString() }).eq("phone", `+${OWNER}`);
    await say(id, "join 246810", null, { phone: null, userId: id });
    expect(lastText()).toContain("Linked! Hi Neo Molefe");
    expect(await say(id, "stock rebar y12", null, { phone: null, userId: id })).toBe("office");
    // put the owner back on their phone-learned id for later runs
    await db.from("business_users").update({ wa_user_id: null }).eq("phone", `+${OWNER}`);
  });
});

describe("back-in-stock alerts and reorders on the real database", () => {
  it("a waiting customer is messaged once when stock arrives, and can repeat their last order", async () => {
    const { data: seed } = await db.from("products").select("business_id").eq("sku", "NAIL75").single();
    const name = `Wheelbarrow Test ${run}`;
    const { data: p, error } = await db
      .from("products")
      .insert({ business_id: seed!.business_id, sku: `WB${run}`, name, unit: "each", sell_price: 65000, show_in_shop: true })
      .select("id")
      .single();
    expect(error).toBeNull();

    const buyer = `2677${(run + 11) % 10_000_000}`.padEnd(11, "2");
    await say(buyer, { kind: "list", id: `prod:${p!.id}`, title: name });
    expect(lastText()).toContain("Out of stock right now");
    await say(buyer, { kind: "button", id: `notify:${p!.id}`, title: "🔔 Tell me" });
    expect(lastText()).toContain("We'll message you here");
    await say(buyer, { kind: "button", id: `notify:${p!.id}`, title: "🔔 Tell me" });
    expect(lastText()).toContain("already on the list");

    const receive = `received 5 wheelbarrows (${run})`;
    const ai = new FakeAI({ [receive]: { intent: "stock_in", items: [{ product: name, qty: 5, unit_price: 400 }], supplier: null } });
    await say(STAFF, receive, ai);
    await say(STAFF, "ok", ai);
    expect(lastText()).toContain("🔔 Told 1 waiting customer");
    const alerts = sent.filter((x) => x.to === buyer && JSON.stringify(x.msg).includes("Good news"));
    expect(alerts).toHaveLength(1);
    const { data: rows } = await db.from("stock_alerts").select("notified_at").eq("product_id", p!.id);
    expect(rows).toHaveLength(1);
    expect(rows![0].notified_at).not.toBeNull();

    // order it, then "same as last time" puts it back in the cart
    await say(buyer, { kind: "button", id: `add:${p!.id}`, title: "🛒 Order now" });
    await say(buyer, "1");
    await say(buyer, { kind: "button", id: "co:start", title: "✅ Checkout" });
    await say(buyer, { kind: "button", id: "co:collect", title: "🏪 Collect" });
    await say(buyer, { kind: "button", id: "co:place", title: "✅ Place order" });
    await say(buyer, "where's my order?");
    expect(lastText()).toContain(`1 × ${name}`);
    await say(buyer, "same as last time");
    expect(lastText()).toMatch(/🔁 Same as your order \*ORD-\d{5}\*/);
    expect(lastText()).toContain(`1 × ${name} @ P650.00`);
  });
});

describe("Facebook and Instagram messages on the real database", () => {
  it("records Messenger and Instagram chats in the inbox, once each, with the customer's name", async () => {
    const { data: seed } = await db.from("products").select("business_id").eq("sku", "NAIL75").single();
    const biz = seed!.business_id;
    const pageId = String(9_000_000_000 + (run % 1_000_000_000));
    const igId = String(8_000_000_000 + (run % 1_000_000_000));
    // the seeded shop connects a Page + Instagram (no token needed to receive)
    await db.from("social_accounts").update({ active: false }).eq("business_id", biz);
    const { error } = await db.from("social_accounts").insert([
      { business_id: biz, platform: "messenger", external_id: pageId, page_id: pageId, name: "Demo Page" },
      { business_id: biz, platform: "instagram", external_id: igId, page_id: pageId, name: "@demo" },
    ]);
    expect(error).toBeNull();

    const psid = `7${run}`;
    const fb = { object: "page", entry: [{ id: pageId, messaging: [{ sender: { id: psid }, recipient: { id: pageId }, timestamp: Date.now(), message: { mid: `m_${run}`, text: "Is the shop open Sunday?" } }] }] };
    const profile = async () => ({ name: "Boitumelo Dube", username: null });
    expect(await recordSocialEvents(db, parseSocialWebhook(fb), profile)).toBe(1);
    expect(await recordSocialEvents(db, parseSocialWebhook(fb), profile)).toBe(0); // Meta retry

    const ig = { object: "instagram", entry: [{ id: igId, messaging: [{ sender: { id: psid }, recipient: { id: igId }, timestamp: Date.now(), message: { mid: `ig_${run}`, text: "price of wheelbarrow?" } }] }] };
    expect(await recordSocialEvents(db, parseSocialWebhook(ig), async () => ({ name: null, username: "boi.dube" }))).toBe(1);

    // a Page nobody connected is ignored
    const stranger = { object: "page", entry: [{ id: "123456789", messaging: [{ sender: { id: "1" }, recipient: { id: "123456789" }, timestamp: 1, message: { mid: `x_${run}`, text: "hi" } }] }] };
    expect(await recordSocialEvents(db, parseSocialWebhook(stranger), profile)).toBe(0);

    const { data: convs } = await db.from("conversations").select("channel, wa_id, mode, unread_count, customers(name, wa_id)").in("wa_id", [`fb:${psid}`, `ig:${psid}`]).order("channel");
    expect(convs!.map((c) => [c.channel, c.mode, c.unread_count, (c.customers as unknown as { name: string }).name])).toEqual([
      ["instagram", "human", 1, "@boi.dube"],
      ["messenger", "human", 1, "Boitumelo Dube"],
    ]);
    expect(convs!.every((c) => (c.customers as unknown as { wa_id: string | null }).wa_id === null)).toBe(true);
  });
});

describe("Orange Money on the real database", () => {
  it("a subscription paid with Orange Money counts only after Orange confirms it, and only once", async () => {
    const { data: seed } = await db.from("products").select("business_id").eq("sku", "NAIL75").single();
    const biz = seed!.business_id;
    const { data: before } = await db.from("businesses").select("plan, status, paid_until, trial_ends_at").eq("id", biz).single();
    Object.assign(process.env, { ORANGE_MONEY_CLIENT_ID: "cid", ORANGE_MONEY_CLIENT_SECRET: "sec", ORANGE_MONEY_MERCHANT_KEY: "mk", ORANGE_MONEY_API: "https://orange.test" });
    let status = "PENDING";
    const fake: FetchLike = async (url) => ({
      ok: true,
      status: 200,
      json: async () =>
        url.endsWith("/token")
          ? { access_token: "AT", expires_in: 3600 }
          : url.endsWith("/webpayment")
            ? { pay_token: `PT${run}`, payment_url: "https://orange.test/pay", notif_token: `NT${run}` }
            : { status, txnid: `MP${run}` },
    });
    try {
      await db.from("businesses").update({ plan: "starter" }).eq("id", biz);
      const cfg = { apiBase: "https://orange.test", country: "dev", currency: "OUV", clientId: "cid", clientSecret: "sec", merchantKey: "mk" };
      const { ref, url } = await startOrangePayment(db, cfg, { businessId: biz, kind: "subscription", customerId: null, targetId: null, amount: 19900, months: 1, description: "Starter plan, 1 month", reference: "Morekisi" }, fake);
      expect(url).toBe("https://orange.test/pay");

      // a forged notification (unknown token) is ignored
      expect(await confirmOrangePayment(db, { notifToken: "made-up" }, fake)).toEqual({ state: "unknown", ref: null });
      // Orange hasn't finished yet
      expect((await confirmOrangePayment(db, { notifToken: `NT${run}` }, fake)).state).toBe("pending");
      status = "SUCCESS";
      const ok = await confirmOrangePayment(db, { notifToken: `NT${run}` }, fake);
      expect(ok).toMatchObject({ state: "paid", ref, txnid: `MP${run}`, already: false });
      await db.rpc("apply_online_payment", { p_ref: ref, p_method: "orange_money", p_provider_ref: `MP${run}` });
      expect(await confirmOrangePayment(db, { ref }, fake)).toMatchObject({ state: "paid", already: true });

      const { data: after } = await db.from("businesses").select("status, paid_until").eq("id", biz).single();
      expect(after!.status).toBe("active");
      expect(new Date(after!.paid_until).getTime()).toBeGreaterThan(Date.now() + 27 * 86_400_000);
      const { data: ev } = await db.from("billing_events").select("amount, detail").eq("business_id", biz).eq("kind", "payment").like("detail", `${ref}%`);
      expect(ev).toEqual([{ amount: 19900, detail: `${ref} / MP${run}` }]);
    } finally {
      // put the demo shop back as it was for the other tests
      await db.from("businesses").update({ plan: before!.plan, status: before!.status, paid_until: before!.paid_until, trial_ends_at: before!.trial_ends_at }).eq("id", biz);
    }
  });
});

describe("bookings on the real database", () => {
  it("a customer books a service on WhatsApp, can't double-book the slot, then moves and cancels it", async () => {
    const { data: seed } = await db.from("products").select("business_id").eq("sku", "NAIL75").single();
    const biz = seed!.business_id;
    const { data: before } = await db.from("businesses").select("business_type").eq("id", biz).single();
    const { data: owner } = await db.from("business_users").select("id, bookable").eq("business_id", biz).eq("phone", `+${OWNER}`).single();
    const { data: svc } = await db
      .from("products")
      .insert({ business_id: biz, name: `Fitting ${run}`, sell_price: 15000, kind: "service", track_stock: false, duration_minutes: 60, deposit: 0 })
      .select("id")
      .single();
    try {
      await db.from("businesses").update({ business_type: "both" }).eq("id", biz);
      await db.from("business_users").update({ bookable: true }).eq("id", owner!.id);
      const customer = `2677${(run + 7) % 10_000_000}`.padEnd(11, "0");

      await say(customer, `I want to book fitting ${run}`);
      let m = sent.at(-1)!.msg;
      const day = m.type === "list" ? m.sections[0].rows[0].id : "";
      expect(day).toMatch(/^bk:day:\d{4}-\d{2}-\d{2}$/);
      await say(customer, { kind: "list", id: day, title: "day" });
      m = sent.at(-1)!.msg;
      const time = m.type === "list" ? m.sections[0].rows[0].id : "";
      expect(time).toMatch(/^bk:time:/);
      await say(customer, { kind: "list", id: time, title: "time" });
      await say(customer, { kind: "button", id: "bk:ok", title: "Book it" });
      expect(sent.filter((x) => x.to === customer).at(-1)!.msg).toMatchObject({ type: "text" });

      const { data: rows } = await db.from("bookings").select("id, status, staff_id, starts_at, booking_no").eq("service_id", svc!.id);
      expect(rows).toHaveLength(1);
      expect(rows![0]).toMatchObject({ status: "confirmed", staff_id: owner!.id });
      const booked = rows![0];

      // the same slot can't be booked again, even straight through the repo
      const { data: c } = await db.from("customers").select("id").eq("business_id", biz).eq("wa_id", customer).single();
      await expect(repo.createBooking({ businessId: biz, customerId: c!.id, serviceId: svc!.id, staffId: owner!.id, startsAt: new Date(booked.starts_at), source: "dashboard" })).rejects.toThrow("slot_taken");

      const mine = await repo.customerBookings(c!.id);
      expect(mine.map((b) => [b.bookingNo, b.serviceName, b.staffName])).toEqual([[booked.booking_no, `Fitting ${run}`, "Neo Molefe"]]);
      const later = new Date(new Date(booked.starts_at).getTime() + 2 * 3_600_000);
      expect((await repo.rescheduleBooking(booked.id, later)).startsAt).toBe(later.toISOString().replace(".000Z", "+00:00"));
      await say(customer, { kind: "button", id: `bk:cancelyes:${booked.id}`, title: "Yes" });
      const { data: done } = await db.from("bookings").select("status, cancel_reason").eq("id", booked.id).single();
      expect(done).toEqual({ status: "cancelled", cancel_reason: "cancelled by the customer" });
    } finally {
      await db.from("bookings").delete().eq("service_id", svc!.id);
      await db.from("products").delete().eq("id", svc!.id);
      await db.from("businesses").update({ business_type: before!.business_type }).eq("id", biz);
      await db.from("business_users").update({ bookable: owner!.bookable }).eq("id", owner!.id);
    }
  });
});

describe("job cards on the real database", () => {
  it("staff quote a repair, the customer approves on WhatsApp, and collection invoices the parts and labour", async () => {
    const { data: seed } = await db.from("products").select("id, business_id").eq("sku", "NAIL75").single();
    const biz = seed!.business_id;
    const { data: before } = await db.from("businesses").select("business_type").eq("id", biz).single();
    const { data: owner } = await db.from("business_users").select("id").eq("business_id", biz).eq("phone", `+${OWNER}`).single();
    const customer = `2677${(run + 11) % 10_000_000}`.padEnd(11, "0");
    let jobId = "";
    try {
      await db.from("businesses").update({ business_type: "both" }).eq("id", biz);
      await say(customer, "hi"); // the customer exists and is inside the 24-hour window
      const { data: c } = await db.from("customers").select("id").eq("business_id", biz).eq("wa_id", customer).single();
      const { data: job, error } = await db.rpc("create_job_card", {
        p_business: biz, p_user: owner!.id, p_customer: c!.id, p_item: `Gate motor ${run}`, p_item_ref: "SN-1", p_problem: "Won't open", p_staff: owner!.id,
      });
      expect(error).toBeNull();
      jobId = (job as { id: string }).id;
      await db.from("job_card_lines").insert([
        { job_id: jobId, kind: "part", product_id: seed!.id, description: "Nails", qty: 1, unit_price: 5000 },
        { job_id: jobId, kind: "labour", description: "Repair", qty: 1, unit_price: 25000 },
      ]);
      await db.rpc("set_job_status", { p_job: jobId, p_status: "quoted" });

      const mine = await repo.customerJobs(c!.id);
      expect(mine.map((j) => [j.item, j.status, j.total, j.staffName, j.lines.length])).toEqual([[`Gate motor ${run}`, "quoted", (await db.rpc("job_total", { p_job: jobId })).data, "Neo Molefe", 2]]);

      await say(customer, { kind: "button", id: `job:ok:${jobId}`, title: "✅ Approve" });
      const reply = sent.filter((x) => x.to === customer).at(-1)!.msg;
      expect(reply.type === "text" && reply.text).toContain("We'll go ahead");
      const alert = sent.filter((x) => x.to === OWNER).at(-1)!.msg;
      expect(JSON.stringify(alert)).toContain("Quote approved");
      const { data: approved } = await db.from("job_cards").select("status").eq("id", jobId).single();
      expect(approved!.status).toBe("approved");

      const nailsBefore = await onHand("NAIL75");
      const { data: sale, error: collectErr } = await db.rpc("collect_job", { p_job: jobId, p_user: owner!.id, p_method: "cash" });
      expect(collectErr).toBeNull();
      expect(await onHand("NAIL75")).toBe(nailsBefore - 1);
      const { data: items } = await db.from("sale_items").select("description, line_total").eq("sale_id", (sale as { id: string }).id).order("line_total");
      expect(items!.map((i) => i.description)).toEqual(["Nails", "Repair"]);
    } finally {
      if (jobId) {
        const { data: j } = await db.from("job_cards").select("sale_id").eq("id", jobId).single();
        await db.from("job_cards").delete().eq("id", jobId);
        if (j?.sale_id) {
          await db.from("stock_movements").delete().eq("sale_id", j.sale_id);
          await db.from("sale_items").delete().eq("sale_id", j.sale_id);
          await db.from("sales").delete().eq("id", j.sale_id);
        }
      }
      await db.from("businesses").update({ business_type: before!.business_type }).eq("id", biz);
    }
  });
});

describe("proof of payment on the real database", () => {
  it("a customer's screenshot is matched to their order and confirmed by the owner, who can't confirm it twice", async () => {
    const { data: seed } = await db.from("products").select("business_id").eq("sku", "NAIL75").single();
    const biz = seed!.business_id;
    const customer = `2677${(run + 13) % 10_000_000}`.padEnd(11, "0");
    const ai = new FakeAI();
    let proofId = "";
    let orderId = "";
    try {
      await say(customer, "hi");
      const { data: c } = await db.from("customers").select("id").eq("business_id", biz).eq("wa_id", customer).single();
      const { data: o } = await db
        .from("orders")
        .insert({ business_id: biz, order_no: `ORD-T${run % 100000}`, customer_id: c!.id, status: "confirmed", fulfilment: "collection", items_total: 12345, total: 12345 })
        .select("id")
        .single();
      orderId = o!.id;
      ai.proof = { is_payment_proof: true, successful: true, amount: 123.45, currency: "BWP", channel: "myzaka", reference: `MZ${run}`, date: null, paid_to: null, payer: null };
      await say(customer, { kind: "image", mediaId: `pop-${run}` }, ai);
      const { data: proof } = await db.from("payment_proofs").select("id, amount, method, kind, target_id, status, warnings").eq("customer_id", c!.id).single();
      expect(proof).toMatchObject({ amount: 12345, method: "myzaka", kind: "order", target_id: orderId, status: "pending" });
      proofId = proof!.id;
      const reply = sent.filter((x) => x.to === customer).at(-1)!.msg;
      expect(reply.type === "text" && reply.text).toContain("We've received your proof of payment of *P123.45*");

      await say(OWNER, { kind: "button", id: `pop:ok:${proofId}`, title: "✅ Received" });
      const { data: after } = await db.from("orders").select("paid_online").eq("id", orderId).single();
      expect(after!.paid_online).toBe(true);
      const { data: bal } = await db.from("customer_balances").select("balance").eq("customer_id", c!.id).single();
      expect(Number(bal!.balance)).toBe(-12345);
      await say(OWNER, { kind: "button", id: `pop:ok:${proofId}`, title: "✅ Received" });
      expect(lastText()).toContain("already been confirmed");

      // the same screenshot again is flagged
      await say(customer, { kind: "image", mediaId: `pop-${run}` }, ai);
      const { data: again } = await db.from("payment_proofs").select("warnings").eq("customer_id", c!.id).eq("status", "pending").single();
      expect(again!.warnings[0]).toMatch(/^The same picture was sent before/);
    } finally {
      const { data: c } = await db.from("customers").select("id").eq("business_id", biz).eq("wa_id", customer).maybeSingle();
      if (c) {
        const { data: proofs } = await db.from("payment_proofs").select("receipt_id").eq("customer_id", c.id);
        await db.from("payment_proofs").delete().eq("customer_id", c.id);
        await db.from("receipts").delete().in("id", (proofs ?? []).map((p) => p.receipt_id));
        await db.from("payments").delete().eq("customer_id", c.id);
        await db.from("payment_requests").delete().eq("customer_id", c.id);
      }
      if (orderId) await db.from("orders").delete().eq("id", orderId);
    }
  });
});

describe("savings groups and burial societies on the real database", () => {
  it("a member checks what they owe, pays by screenshot, and the treasurer's tap records it in the group book", async () => {
    const { data: seed } = await db.from("products").select("business_id").eq("sku", "NAIL75").single();
    const biz = seed!.business_id;
    const member = `2677${(run + 17) % 10_000_000}`.padEnd(11, "0");
    const ai = new FakeAI();
    try {
      await db.from("businesses").update({ business_type: "group" }).eq("id", biz);
      const { error: rulesError } = await db.rpc("set_group_settings", {
        p_business: biz, p_kind: "both", p_contribution: 10000, p_due_day: 1, p_joining_fee: 0, p_model: "accumulating",
        p_interest_bp: 2000, p_cover: 500000, p_dependent_cover: 300000, p_waiting: 3, p_arrears: 2,
      });
      expect(rulesError).toBeNull();

      await say(member, "hi");
      expect(lastText()).toContain("We couldn't find you on the member list");

      const { data: c } = await db.from("customers").select("id").eq("business_id", biz).eq("wa_id", member).single();
      const now = new Date();
      const joined = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 2, 1)).toISOString().slice(0, 10);
      const { data: m, error } = await db.rpc("add_group_member", { p_business: biz, p_customer: c!.id, p_joined: joined, p_user: null });
      expect(error).toBeNull();

      await say(member, "my balance");
      expect(lastText()).toContain("*Owed: P300.00* (3 months behind)");

      ai.proof = { is_payment_proof: true, successful: true, amount: 300, currency: "BWP", channel: "orange_money", reference: `OM${run}`, date: null, paid_to: null, payer: null };
      await say(member, { kind: "image", mediaId: `grp-${run}` }, ai);
      const { data: proof } = await db.from("payment_proofs").select("id, kind, target_id").eq("customer_id", c!.id).single();
      expect(proof).toMatchObject({ kind: "contribution", target_id: (m as { id: string }).id });

      await say(OWNER, { kind: "button", id: `pop:ok:${proof!.id}`, title: "✅ Received" });
      const { data: entries } = await db.from("group_entries").select("kind, amount, reference").eq("member_id", (m as { id: string }).id);
      expect(entries).toEqual([{ kind: "contribution", amount: 30000, reference: `OM${run}` }]);
      const { count } = await db.from("payments").select("id", { count: "exact", head: true }).eq("customer_id", c!.id);
      expect(count).toBe(0); // a group's money never lands on a customer account

      await say(member, "balance");
      expect(lastText()).toContain("✅ Up to date");
    } finally {
      const { data: c } = await db.from("customers").select("id").eq("business_id", biz).eq("wa_id", member).maybeSingle();
      if (c) {
        const { data: proofs } = await db.from("payment_proofs").select("receipt_id").eq("customer_id", c.id);
        await db.from("group_entries").delete().eq("business_id", biz);
        await db.from("payment_proofs").delete().eq("customer_id", c.id);
        await db.from("receipts").delete().in("id", (proofs ?? []).map((p) => p.receipt_id));
        await db.from("payment_requests").delete().eq("customer_id", c.id);
        await db.from("group_members").delete().eq("customer_id", c.id);
      }
      await db.from("group_rates").delete().eq("business_id", biz);
      await db.from("businesses").update({ business_type: "retail", group_kind: null }).eq("id", biz);
    }
  });
});
