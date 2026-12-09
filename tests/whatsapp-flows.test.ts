import { describe, expect, it } from "vitest";
import { buildPayload } from "@/lib/whatsapp/outbound";
import { parseWebhook } from "@/lib/whatsapp/inbound";
import { checkoutFlowJson, checkoutFlowMessage, parseCheckoutFlowReply, publishCheckoutFlow } from "@/lib/whatsapp/flows";
import { CUSTOMER, fakeShop } from "./fake-shop";

const AREAS = [
  { name: "Tlokweng", fee: 15000 },
  { name: "Block 8", fee: 0 },
];

describe("WhatsApp Flows: payloads", () => {
  it("builds the interactive flow message with the areas as data", () => {
    const msg = checkoutFlowMessage("123456", "conv-1", "Molefe Hardware", AREAS);
    const p = buildPayload("26771234567", msg) as { type: string; interactive: { type: string; action: { name: string; parameters: Record<string, unknown> } } };
    expect(p.type).toBe("interactive");
    expect(p.interactive.type).toBe("flow");
    expect(p.interactive.action.name).toBe("flow");
    expect(p.interactive.action.parameters).toMatchObject({
      flow_message_version: "3",
      flow_id: "123456",
      flow_token: "checkout:conv-1",
      flow_cta: "Delivery details",
      flow_action: "navigate",
      flow_action_payload: {
        screen: "DELIVERY",
        data: {
          has_areas: true,
          shop: "Molefe Hardware",
          areas: [
            { id: "a0", title: "Tlokweng", description: "Delivery P150.00" },
            { id: "a1", title: "Block 8", description: "Free delivery" },
            { id: "other", title: "Somewhere else", description: "The shop will confirm the fee" },
          ],
        },
      },
    });
  });

  it("declares every dynamic field the message sends, with examples", () => {
    const screen = (checkoutFlowJson().screens as { id: string; data: Record<string, { __example__: unknown }> }[])[0];
    expect(screen.id).toBe("DELIVERY");
    for (const k of ["areas", "has_areas", "shop"]) expect(screen.data[k].__example__).toBeDefined();
    const data = checkoutFlowMessage("1", "c", "S", AREAS);
    expect(Object.keys((data as { data: object }).data).sort()).toEqual(Object.keys(screen.data).sort());
  });

  it("reads the nfm_reply webhook as a flow message", () => {
    const body = {
      object: "whatsapp_business_account",
      entry: [
        {
          changes: [
            {
              field: "messages",
              value: {
                metadata: { phone_number_id: "PN" },
                contacts: [{ wa_id: "26771234567", profile: { name: "Tumelo" } }],
                messages: [
                  {
                    from: "26771234567",
                    id: "wamid.1",
                    timestamp: "1765000000",
                    type: "interactive",
                    interactive: { type: "nfm_reply", nfm_reply: { name: "flow", body: "Sent", response_json: '{"flow_token":"checkout:c1","fulfilment":"collection"}' } },
                  },
                ],
              },
            },
          ],
        },
      ],
    };
    const [m] = parseWebhook(body).messages;
    expect(m.content).toEqual({ kind: "flow", responseJson: '{"flow_token":"checkout:c1","fulfilment":"collection"}' });
  });

  it("parses answers, taking fees from the shop's list, not the form", () => {
    const r = (o: object) => parseCheckoutFlowReply(JSON.stringify({ flow_token: "checkout:c1", ...o }), AREAS, "c1");
    expect(r({ fulfilment: "collection", address: "ignored" })).toEqual({ ok: true, fulfilment: "collection" });
    expect(r({ fulfilment: "delivery", area: "a0", address: " Plot 5 " })).toEqual({ ok: true, fulfilment: "delivery", area: "Tlokweng", fee: 15000, address: "Plot 5" });
    expect(r({ fulfilment: "delivery", area: "other", address: "Mogoditshane" })).toEqual({ ok: true, fulfilment: "delivery", area: null, fee: null, address: "Mogoditshane" });
    expect(r({ fulfilment: "delivery", area: "a9" })).toEqual({ ok: true, fulfilment: "delivery", area: null, fee: null, address: null });
    expect(r({ fulfilment: "teleport" })).toEqual({ ok: false, reason: "invalid" });
    expect(parseCheckoutFlowReply("not json", AREAS)).toEqual({ ok: false, reason: "invalid" });
    expect(parseCheckoutFlowReply('{"flow_token":"survey:1"}', AREAS)).toEqual({ ok: false, reason: "not_checkout" });
    expect(parseCheckoutFlowReply('{"flow_token":"checkout:old","fulfilment":"collection"}', AREAS, "c1")).toEqual({ ok: false, reason: "not_checkout" });
  });

  it("publishes the Flow and passes on Meta's validation errors", async () => {
    const calls: { url: string; body: Record<string, unknown> }[] = [];
    const ok = async (url: string, init: { body: string }) => (calls.push({ url, body: JSON.parse(init.body) }), { ok: true, status: 200, json: async () => ({ id: "9988", success: true }) });
    await expect(publishCheckoutFlow({ wabaId: "W1", accessToken: "t", apiVersion: "v23.0" }, ok)).resolves.toBe("9988");
    expect(calls[0].url).toBe("https://graph.facebook.com/v23.0/W1/flows");
    expect(calls[0].body).toMatchObject({ name: "Morekisi checkout", categories: ["OTHER"], publish: true });
    expect(JSON.parse(calls[0].body.flow_json as string).version).toBe("7.3");

    const bad = async () => ({ ok: true, status: 200, json: async () => ({ id: "1", validation_errors: [{ error: "INVALID_PROPERTY", message: "Dropdown needs data-source" }] }) });
    await expect(publishCheckoutFlow({ wabaId: "W1", accessToken: "t", apiVersion: "v23.0" }, bad)).rejects.toThrow("Dropdown needs data-source");
  });
});

describe("WhatsApp Flows: checkout in one form", () => {
  async function toCheckout(shop: ReturnType<typeof fakeShop>) {
    await shop.pick(CUSTOMER, "prod:p1", "Cement 42.5N 50kg");
    await shop.say(CUSTOMER, "2");
    await shop.tap(CUSTOMER, "co:start", "✅ Checkout");
    const m = shop.last();
    if (m.type !== "flow") throw new Error(`expected a flow message, got ${m.type}`);
    return m;
  }

  it("delivery with area and address goes straight to the order summary", async () => {
    const shop = fakeShop({ checkoutFlowId: "F1" });
    const flow = await toCheckout(shop);
    expect(flow.flowId).toBe("F1");
    const { msg } = await shop.say(CUSTOMER, { kind: "flow", responseJson: JSON.stringify({ flow_token: flow.flowToken, fulfilment: "delivery", area: "a0", address: "Plot 5" }) });
    expect(shop.inboundTexts.get(msg.messageId)).toBe("📝 Delivery to Tlokweng: Plot 5");
    expect(shop.lastText()).toContain("🚚 Delivery to Tlokweng: Plot 5");
    expect(shop.lastText()).toContain("Delivery fee: P150.00");
    await shop.tap(CUSTOMER, "co:place");
    expect(shop.orders[0]).toMatchObject({ fulfilment: "delivery", deliveryArea: "Tlokweng", deliveryFee: 15000, deliveryAddress: "Plot 5" });
  });

  it("collection skips the address; delivery without an address asks for one", async () => {
    const shop = fakeShop({ checkoutFlowId: "F1" });
    let flow = await toCheckout(shop);
    await shop.say(CUSTOMER, { kind: "flow", responseJson: JSON.stringify({ flow_token: flow.flowToken, fulfilment: "collection" }) });
    expect(shop.lastText()).toContain("🏪 Collection from the shop");

    flow = await toCheckout(shop);
    await shop.say(CUSTOMER, { kind: "flow", responseJson: JSON.stringify({ flow_token: flow.flowToken, fulfilment: "delivery", area: "a1" }) });
    expect(shop.last().type).toBe("location_request");
    await shop.say(CUSTOMER, "Plot 77, Block 8");
    expect(shop.lastText()).toContain("🚚 Delivery to Block 8: Plot 77, Block 8");
    expect(shop.lastText()).toContain("Delivery fee: free");
  });

  it("typing an answer still works while the form is open, and a stale form restarts checkout", async () => {
    const shop = fakeShop({ checkoutFlowId: "F1" });
    await toCheckout(shop);
    await shop.tap(CUSTOMER, "co:collect", "🏪 Collect from shop");
    expect(shop.lastText()).toContain("🏪 Collection from the shop");
    await shop.say(CUSTOMER, { kind: "flow", responseJson: JSON.stringify({ flow_token: "checkout:someone-else", fulfilment: "collection" }) });
    expect(shop.last().type).toBe("flow");
  });

  it("shops without a Flow keep the step-by-step questions", async () => {
    const shop = fakeShop();
    await shop.pick(CUSTOMER, "prod:p1", "Cement 42.5N 50kg");
    await shop.say(CUSTOMER, "2");
    await shop.tap(CUSTOMER, "co:start");
    expect(shop.last().type).toBe("buttons");
    expect(shop.lastText()).toBe("How would you like to get your order?");
  });
});
