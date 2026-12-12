import { BWP } from "@/lib/money";
import type { Country, Currency } from "@/lib/countries";
import { inServiceWindow, templateSafe } from "@/lib/engine/alerts";
import type { OutboundMessage } from "@/lib/whatsapp/outbound";
import { formatMoney } from "@/lib/money";
import type { Repo, StockAlert } from "@/lib/engine/types";

/**
 * Back-in-stock alerts: customers who tapped "🔔 Tell me when it's in" get one message when the
 * product is available again. Inside WhatsApp's 24-hour window it's a normal message with an
 * "Order now" button; outside it, the Meta-approved template WHATSAPP_STOCK_TEMPLATE
 * (body e.g. "Hello {{1}}, good news: {{2}} is back in stock at {{3}}.") — without a template
 * those customers wait (requests lapse after 30 days) rather than getting a message WhatsApp would refuse.
 */
export function backInStockMessage(a: StockAlert, shop: string, now: Date, opts: { template?: string; free?: boolean; currency?: Currency } = {}): OutboundMessage | null {
  const first = a.customerName.split(" ")[0];
  if (opts.free || inServiceWindow(a.lastInboundAt, now)) {
    return {
      type: "buttons",
      body: `🔔 Good news ${first}! *${a.productName}* is back in stock at *${shop}*: ${formatMoney(a.price, opts.currency ?? BWP)} / ${a.unit}.`,
      buttons: [
        { id: `add:${a.productId}`, title: "🛒 Order now" },
        { id: "store:browse", title: "Browse products" },
      ],
    };
  }
  if (!opts.template) return null;
  return {
    type: "template",
    name: opts.template,
    language: process.env.WHATSAPP_TEMPLATE_LANG ?? "en",
    category: "marketing", // Meta treats "back in stock" as marketing
    components: [{ type: "body", parameters: [first, a.productName, shop].map((p) => ({ type: "text" as const, text: templateSafe(p) })) }],
  };
}

export interface StockAlertResult {
  sent: number;
  waiting: number; // outside the 24-hour window and no template: kept for later
  failed: number;
  products: string[];
}

/** Sends every due alert for a shop. Safe to call often (each request is messaged once). */
export async function notifyBackInStock(
  repo: Repo,
  sendTo: (waId: string, msg: OutboundMessage) => Promise<boolean>,
  business: { id: string; name: string; country?: Country },
  now: Date = new Date(),
  opts: { template?: string; free?: boolean } = { template: process.env.WHATSAPP_STOCK_TEMPLATE },
): Promise<StockAlertResult> {
  const result: StockAlertResult = { sent: 0, waiting: 0, failed: 0, products: [] };
  if (!repo.dueStockAlerts || !repo.markStockAlertsNotified) return result;
  const due = await repo.dueStockAlerts(business.id);
  const sentIds: string[] = [];
  for (const a of due) {
    const msg = backInStockMessage(a, business.name, now, { ...opts, currency: business.country?.currency });
    if (!msg) {
      result.waiting++;
      continue;
    }
    if (await sendTo(a.waId, msg)) {
      sentIds.push(a.alertId);
      result.sent++;
      if (!result.products.includes(a.productName)) result.products.push(a.productName);
    } else result.failed++;
  }
  if (sentIds.length) await repo.markStockAlertsNotified(sentIds);
  return result;
}
