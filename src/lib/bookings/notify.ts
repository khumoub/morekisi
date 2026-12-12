/**
 * Messages to customers about their bookings: reminders (the day before and ~2 hours before),
 * bookings made or changed by the shop, and unpaid holds that were released.
 *
 * Inside WhatsApp's 24-hour window these are normal messages with a "My bookings" button. Outside it
 * they need the Meta-approved utility template WHATSAPP_BOOKING_TEMPLATE, body e.g.
 *   "Hello {{1}}, about your booking at {{2}}: {{3}}"
 * Without a template, a customer outside the window isn't messaged (WhatsApp would refuse it).
 * Pure, so it can be unit-tested.
 */
import { inServiceWindow, templateSafe } from "@/lib/engine/alerts";
import { BWP, formatMoney } from "@/lib/money";
import type { Currency } from "@/lib/countries";
import type { BookingInfo } from "@/lib/engine/types";
import type { OutboundMessage } from "@/lib/whatsapp/outbound";
import { addDays, dayLabel, localDate, localTime } from "./slots";

export type BookingNotice = "day" | "soon" | "booked" | "moved" | "cancelled" | "released";

export function bookingWhen(b: Pick<BookingInfo, "startsAt" | "staffName">, tz: string): string {
  const at = new Date(b.startsAt);
  return `${dayLabel(localDate(at, tz))} at ${localTime(at, tz)}${b.staffName ? ` with ${b.staffName}` : ""}`;
}

/** The sentence about the booking, also used as the template's {{3}}. */
export function bookingNoticeText(kind: BookingNotice, b: BookingInfo, tz: string, cur: Currency = BWP): string {
  const what = `${b.serviceName} (${b.bookingNo}), ${bookingWhen(b, tz)}`;
  switch (kind) {
    case "day":
      return `see you tomorrow: ${what}.`;
    case "soon":
      return `see you soon: ${what}.`;
    case "booked":
      return `you're booked: ${what}.`;
    case "moved":
      return `your booking has been moved: ${what}.`;
    case "cancelled":
      return `your booking ${b.serviceName} (${b.bookingNo}), ${bookingWhen(b, tz)} has been cancelled.${b.depositPaid > 0 ? ` Your ${formatMoney(b.depositPaid, cur)} deposit stays on your account.` : ""}`;
    case "released":
      return `the time we held for ${b.serviceName} (${b.bookingNo}), ${bookingWhen(b, tz)} was released because the deposit wasn't paid in time.`;
  }
}

export function bookingNotice(
  kind: BookingNotice,
  b: BookingInfo,
  shop: string,
  tz: string,
  lastInboundAt: string | null,
  now: Date,
  opts: { template?: string; free?: boolean; currency?: Currency } = {},
): OutboundMessage | null {
  const first = b.customerName.split(" ")[0] || "there";
  const text = bookingNoticeText(kind, b, tz, opts.currency);
  if (opts.free || inServiceWindow(lastInboundAt, now)) {
    const body = `Hello ${first}, ${text}${kind === "day" || kind === "soon" || kind === "booked" || kind === "moved" ? "\n\nNeed to change it? Tap below or type *my bookings*." : kind === "released" ? "\n\nType *book* to choose another time." : ""}`;
    return {
      type: "buttons",
      body: `📅 *${shop}*\n${body}`,
      buttons: kind === "released" || kind === "cancelled" ? [{ id: "bk:start", title: "📅 Book again" }] : [{ id: "bk:mine", title: "🗓️ My bookings" }],
    };
  }
  if (!opts.template) return null;
  return {
    type: "template",
    name: opts.template,
    language: process.env.WHATSAPP_TEMPLATE_LANG ?? "en",
    category: "utility",
    components: [{ type: "body", parameters: [first, shop, text].map((p) => ({ type: "text" as const, text: templateSafe(p) })) }],
  };
}

/**
 * Which reminder is due now for a confirmed booking (null = none):
 * "day" on the day before, in the daytime (08:00–20:00); "soon" about 1–3 hours before.
 * Bookings made shortly before don't get the reminder they'd only just have read.
 */
export function reminderDue(
  b: { startsAt: string; createdAt: string; remindedDayAt: string | null; remindedSoonAt: string | null },
  now: Date,
  tz: string,
): "day" | "soon" | null {
  const start = new Date(b.startsAt);
  const created = new Date(b.createdAt).getTime();
  const hoursLeft = (start.getTime() - now.getTime()) / 3_600_000;
  if (hoursLeft > 0.75 && hoursLeft <= 3 && !b.remindedSoonAt && start.getTime() - created > 4 * 3_600_000) return "soon";
  const hour = Number(localTime(now, tz).slice(0, 2));
  const tomorrow = addDays(localDate(now, tz), 1) === localDate(start, tz);
  if (tomorrow && hour >= 8 && hour < 20 && !b.remindedDayAt && now.getTime() - created > 2 * 3_600_000) return "day";
  return null;
}
