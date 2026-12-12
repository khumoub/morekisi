import "server-only";
import { adminClient } from "@/lib/db/server";
import { accessFor, type SubscriptionStatus } from "@/lib/billing/access";
import { BOOKING_SELECT, toBooking } from "@/lib/db/supabase-repo";
import { businessContacts } from "@/lib/whatsapp/business-messenger";
import { simulatorEnabled } from "@/lib/simulator";
import { currencyOf } from "@/lib/countries";
import { bookingNotice, reminderDue, type BookingNotice } from "./notify";

const opts = (countryCode: string | null) => ({ template: process.env.WHATSAPP_BOOKING_TEMPLATE, free: simulatorEnabled(), currency: currencyOf(countryCode) });

async function lastInbound(businessId: string, waId: string): Promise<string | null> {
  const { data } = await adminClient().from("conversations").select("last_inbound_at").eq("business_id", businessId).eq("wa_id", waId).maybeSingle();
  return (data?.last_inbound_at as string | null) ?? null;
}

/** Tells the customer about a booking the shop made, moved or cancelled. False when it couldn't be sent. */
export async function notifyBookingCustomer(businessId: string, bookingId: string, kind: BookingNotice, now = new Date()): Promise<boolean> {
  const db = adminClient();
  const [{ data: row }, { data: biz }] = await Promise.all([
    db.from("bookings").select(BOOKING_SELECT).eq("business_id", businessId).eq("id", bookingId).maybeSingle(),
    db.from("businesses").select("name, timezone, country").eq("id", businessId).single(),
  ]);
  if (!row || !biz) return false;
  const b = toBooking(row as Record<string, unknown>);
  if (!b.customerWaId) return false;
  const msg = bookingNotice(kind, b, biz.name, biz.timezone, await lastInbound(businessId, b.customerWaId), now, opts(biz.country));
  if (!msg) return false;
  const contacts = await businessContacts(businessId);
  return contacts.sendTo(b.customerWaId, msg);
}

/** Hourly (cron): reminders, and telling customers whose unpaid hold was released. */
export async function sendBookingReminders(now = new Date()) {
  const db = adminClient();
  await db.rpc("release_unpaid_bookings", { p_business: null });
  const result = { reminded: 0, released: 0, skipped: 0 };

  const { data: rows } = await db
    .from("bookings")
    .select(`${BOOKING_SELECT}, business_id, created_at, reminded_day_at, reminded_soon_at, cancel_reason, released_notified_at`)
    .or(
      `and(status.eq.confirmed,starts_at.gt.${now.toISOString()},starts_at.lt.${new Date(now.getTime() + 48 * 3_600_000).toISOString()}),` +
        `and(status.eq.cancelled,cancel_reason.eq."deposit not paid in time",released_notified_at.is.null,starts_at.gt.${now.toISOString()})`,
    )
    .limit(500);
  if (!rows?.length) return result;

  const ids = [...new Set(rows.map((r) => r.business_id as string))];
  const { data: shops } = await db.from("businesses").select("id, name, timezone, country, plan, status, trial_ends_at, paid_until").in("id", ids);
  const shopById = new Map((shops ?? []).map((s) => [s.id, s]));
  const contacts = new Map<string, Awaited<ReturnType<typeof businessContacts>>>();

  for (const r of rows) {
    const shop = shopById.get(r.business_id as string);
    if (!shop || accessFor({ plan: shop.plan, status: shop.status as SubscriptionStatus, trialEndsAt: shop.trial_ends_at, paidUntil: shop.paid_until }, now).blocked) continue;
    const b = toBooking(r as Record<string, unknown>);
    const released = b.status === "cancelled";
    const kind = released
      ? "released"
      : reminderDue({ startsAt: b.startsAt, createdAt: r.created_at as string, remindedDayAt: r.reminded_day_at as string | null, remindedSoonAt: r.reminded_soon_at as string | null }, now, shop.timezone);
    if (!kind) continue;
    const column = kind === "released" ? "released_notified_at" : kind === "day" ? "reminded_day_at" : "reminded_soon_at";
    const msg = b.customerWaId ? bookingNotice(kind, b, shop.name, shop.timezone, await lastInbound(shop.id, b.customerWaId), now, opts(shop.country)) : null;
    let sent = false;
    if (msg && b.customerWaId) {
      if (!contacts.has(shop.id)) contacts.set(shop.id, await businessContacts(shop.id));
      sent = await contacts.get(shop.id)!.sendTo(b.customerWaId, msg);
    }
    // Mark it either way: a reminder that can't be sent now (no template) shouldn't be retried every hour.
    await db.from("bookings").update({ [column]: now.toISOString() }).eq("id", b.id);
    if (!sent) result.skipped++;
    else if (released) result.released++;
    else result.reminded++;
  }
  return result;
}
