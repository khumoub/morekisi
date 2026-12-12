/**
 * WhatsApp Flows: a form that opens inside WhatsApp. Morekisi uses one for checkout, so the customer
 * picks delivery or collection, their area and address on one screen instead of answering three
 * questions. Shops without a Flow get the step-by-step questions, which also stay available as a
 * fallback (typing "delivery" still works while the form is open).
 *
 * The Flow has no endpoint: the areas are sent with the message (flow_action_payload.data) and the
 * answers come back as an "nfm_reply" message whose response_json holds the form's payload.
 * Pure, so it can be unit-tested.
 */

import type { OutboundMessage } from "./outbound";
import { BWP, formatMoney } from "@/lib/money";
import type { Currency } from "@/lib/countries";

export const CHECKOUT_SCREEN = "DELIVERY";
export const CHECKOUT_TOKEN_PREFIX = "checkout:";
/** The Area dropdown's row for a place that isn't on the shop's list. */
export const OTHER_AREA = "other";

/** Flow JSON for the checkout form. Published once per WhatsApp Business Account. */
export function checkoutFlowJson(): Record<string, unknown> {
  return {
    version: "7.3",
    screens: [
      {
        id: CHECKOUT_SCREEN,
        title: "Delivery details",
        terminal: true,
        success: true,
        data: {
          areas: {
            type: "array",
            items: { type: "object", properties: { id: { type: "string" }, title: { type: "string" }, description: { type: "string" } } },
            __example__: [
              { id: "a0", title: "Gaborone", description: "Delivery P50.00" },
              { id: OTHER_AREA, title: "Somewhere else", description: "The shop will confirm the fee" },
            ],
          },
          has_areas: { type: "boolean", __example__: true },
          shop: { type: "string", __example__: "Demo Hardware" },
        },
        layout: {
          type: "SingleColumnLayout",
          children: [
            { type: "TextBody", text: "How would you like to get your order from ${data.shop}?" },
            {
              type: "RadioButtonsGroup",
              name: "fulfilment",
              label: "Delivery or collection",
              required: true,
              "data-source": [
                { id: "delivery", title: "Delivery" },
                { id: "collection", title: "Collect from the shop" },
              ],
            },
            { type: "Dropdown", name: "area", label: "Delivery area", required: false, visible: "${data.has_areas}", "data-source": "${data.areas}" },
            {
              type: "TextArea",
              name: "address",
              label: "Delivery address",
              required: false,
              "max-length": 300,
              "helper-text": "Plot number, street or a landmark. Leave empty if you're collecting.",
            },
            {
              type: "Footer",
              label: "Continue",
              "on-click-action": {
                name: "complete",
                payload: { fulfilment: "${form.fulfilment}", area: "${form.area}", address: "${form.address}" },
              },
            },
          ],
        },
      },
    ],
  };
}

export interface FlowArea {
  name: string;
  fee: number; // thebe
}


/** The interactive message that opens the checkout form, with the shop's delivery areas. */
export function checkoutFlowMessage(flowId: string, conversationId: string, shop: string, areas: FlowArea[], cur: Currency = BWP): OutboundMessage {
  const rows = [
    ...areas.slice(0, 50).map((a, i) => ({ id: `a${i}`, title: a.name.slice(0, 30), description: a.fee === 0 ? "Free delivery" : `Delivery ${formatMoney(a.fee, cur)}` })),
    { id: OTHER_AREA, title: "Somewhere else", description: "The shop will confirm the fee" },
  ];
  return {
    type: "flow",
    body: "How would you like to get your order? Tap *Delivery details* to choose, or reply *delivery* or *collect*.",
    cta: "Delivery details",
    flowId,
    flowToken: `${CHECKOUT_TOKEN_PREFIX}${conversationId}`,
    screen: CHECKOUT_SCREEN,
    data: { areas: rows, has_areas: areas.length > 0, shop },
  };
}

export type CheckoutFlowAnswer =
  | { ok: true; fulfilment: "collection" }
  | { ok: true; fulfilment: "delivery"; area: string | null; fee: number | null; address: string | null }
  | { ok: false; reason: "not_checkout" | "invalid" };

/**
 * Reads the submitted checkout form. Areas are looked up again in the shop's current list, so the fee
 * always comes from the database, never from the form. An unknown or "other" area means staff set the fee.
 */
export function parseCheckoutFlowReply(responseJson: string, areas: FlowArea[], conversationId?: string): CheckoutFlowAnswer {
  let j: Record<string, unknown>;
  try {
    j = JSON.parse(responseJson) as Record<string, unknown>;
  } catch {
    return { ok: false, reason: "invalid" };
  }
  if (!j || typeof j !== "object") return { ok: false, reason: "invalid" };
  const token = typeof j.flow_token === "string" ? j.flow_token : "";
  if (!token.startsWith(CHECKOUT_TOKEN_PREFIX)) return { ok: false, reason: "not_checkout" };
  if (conversationId && token !== `${CHECKOUT_TOKEN_PREFIX}${conversationId}`) return { ok: false, reason: "not_checkout" };

  const s = (k: string) => (typeof j[k] === "string" ? (j[k] as string).trim() : "");
  const fulfilment = s("fulfilment");
  if (fulfilment === "collection") return { ok: true, fulfilment: "collection" };
  if (fulfilment !== "delivery") return { ok: false, reason: "invalid" };

  const areaId = s("area");
  const m = /^a(\d+)$/.exec(areaId);
  const area = m ? areas[Number(m[1])] : undefined;
  const address = s("address").slice(0, 300) || null;
  return { ok: true, fulfilment: "delivery", area: area?.name ?? null, fee: area ? area.fee : null, address };
}

type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body: string }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

/**
 * Creates and publishes the checkout Flow in the shop's WhatsApp Business Account
 * (POST /{waba_id}/flows) and returns its id. Meta's validation errors are passed on.
 */
export async function publishCheckoutFlow(
  cfg: { wabaId: string; accessToken: string; apiVersion: string },
  fetchImpl: FetchLike = fetch as unknown as FetchLike,
): Promise<string> {
  const res = await fetchImpl(`https://graph.facebook.com/${cfg.apiVersion}/${cfg.wabaId}/flows`, {
    method: "POST",
    headers: { Authorization: `Bearer ${cfg.accessToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ name: "Morekisi checkout", categories: ["OTHER"], flow_json: JSON.stringify(checkoutFlowJson()), publish: true }),
  });
  const j = (await res.json().catch(() => ({}))) as {
    id?: string;
    success?: boolean;
    validation_errors?: { error?: string; message?: string }[];
    error?: { message?: string; error_user_msg?: string };
  };
  const problems = (j.validation_errors ?? []).map((e) => e.message ?? e.error).filter(Boolean);
  if (!res.ok || !j.id || problems.length) {
    const why = j.error?.error_user_msg || j.error?.message || problems.join("; ");
    throw new Error(`WhatsApp didn't publish the checkout form (${res.status}${why ? `: ${why}` : ""}).`);
  }
  return j.id;
}
