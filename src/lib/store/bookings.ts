/**
 * Booking a service on WhatsApp:
 *   📅 Book → service → who with (if several people take bookings) → day → time → ✅ Book it
 * and "my bookings" to change the time or cancel. Free times come from opening hours, each person's
 * hours and existing bookings (src/lib/bookings/slots.ts); the database refuses overlaps, so two
 * customers can never get the same slot. A service with a deposit is held for 2 hours while the
 * customer pays by link.
 */
import { curOf } from "@/lib/engine/currency";
import type { Currency } from "@/lib/countries";
import { formatMoney } from "@/lib/money";
import { dayLabel, daysWithSlots, freeSlots, localTime, slotIsFree } from "@/lib/bookings/slots";
import { alertMessage } from "@/lib/engine/alerts";
import type { BookingInfo, BookingSetup, BookingState, Context, Customer, ServiceInfo } from "@/lib/engine/types";

export const BK = {
  start: "bk:start",
  mine: "bk:mine",
  ok: "bk:ok",
  no: "bk:no",
  service: (id: string) => `bk:svc:${id}`,
  who: (id: string | null) => `bk:who:${id ?? "any"}`,
  day: (date: string) => `bk:day:${date}`,
  more: (date: string, offset: number) => `bk:more:${date}:${offset}`,
  time: (iso: string) => `bk:time:${iso}`,
  view: (id: string) => `bk:view:${id}`,
  move: (id: string) => `bk:move:${id}`,
  cancel: (id: string) => `bk:cancel:${id}`,
  cancelYes: (id: string) => `bk:cancelyes:${id}`,
} as const;

const HOUR = 60 * 60 * 1000;

async function setBooking(ctx: Context, booking: BookingState | undefined, step?: string) {
  ctx.conversation.state = { ...ctx.conversation.state, booking, step };
  await ctx.repo.updateConversation(ctx.conversation.id, { state: ctx.conversation.state });
}

const minutesLabel = (m: number) => (m < 60 ? `${m} min` : m % 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m / 60} h`);

function when(iso: string, tz: string) {
  const d = new Date(iso);
  const date = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
  return `${dayLabel(date)} at ${localTime(d, tz)}`;
}

/** One booking as text, for the customer. */
export function bookingSummary(b: BookingInfo, tz: string, cur: Currency): string {
  return [
    `📅 *${b.serviceName}* · ${b.bookingNo}`,
    when(b.startsAt, tz) + (b.staffName ? ` with ${b.staffName}` : ""),
    b.status === "pending" ? `⏳ Waiting for the ${formatMoney(b.deposit - b.depositPaid, cur)} deposit` : "✅ Confirmed",
  ].join("\n");
}

/** Tells the owners/managers and the person the booking is with. */
async function alertBookingStaff(ctx: Context, b: BookingInfo, text: string) {
  const staff = await ctx.repo.staffToAlert(ctx.business.id, ["owner", "manager", "staff"]);
  for (const s of staff) {
    if (s.role === "owner" || s.role === "manager" || s.userId === b.staffId) {
      await ctx.sendTo(s.waId, alertMessage(s, ctx.now, ctx.business.name, text));
    }
  }
}

function serviceFromText(services: ServiceInfo[], text: string): ServiceInfo | undefined {
  const t = text.toLowerCase();
  return services.filter((s) => t.includes(s.name.toLowerCase())).sort((a, b) => b.name.length - a.name.length)[0];
}

export async function startBooking(ctx: Context, text?: string): Promise<void> {
  const setup = await ctx.repo.bookingSetup(ctx.business.id);
  if (setup.services.length === 0) {
    await ctx.reply({ type: "buttons", body: "Sorry, bookings can't be made on WhatsApp yet. Our team can help you.", buttons: [{ id: "store:human", title: "Talk to a person" }] });
    return;
  }
  const named = text ? serviceFromText(setup.services, text) : undefined;
  if (named) return chooseService(ctx, setup, named.id);
  if (setup.services.length === 1) return chooseService(ctx, setup, setup.services[0].id);
  await setBooking(ctx, {}, "booking");
  const shown = setup.services.slice(0, 10);
  await ctx.reply({
    type: "list",
    body: setup.services.length > 10 ? `What would you like to book?\n\nShowing 10 of ${setup.services.length}. Type “book” and the service name to find others.` : "What would you like to book?",
    button: "Choose service",
    sections: [{ rows: shown.map((s) => ({ id: BK.service(s.id), title: s.name, description: `${formatMoney(s.price, curOf(ctx))} · ${minutesLabel(s.minutes)}${s.deposit ? ` · deposit ${formatMoney(s.deposit, curOf(ctx))}` : ""}` })) }],
  });
}

async function chooseService(ctx: Context, setup: BookingSetup, serviceId: string, rescheduleId?: string) {
  const service = setup.services.find((s) => s.id === serviceId);
  if (!service) return startBooking(ctx);
  if (setup.staff.length > 1 && !rescheduleId) {
    await setBooking(ctx, { serviceId }, "booking");
    await ctx.reply({
      type: "list",
      body: `*${service.name}*: who would you like?`,
      button: "Choose person",
      sections: [{ rows: [{ id: BK.who(null), title: "Anyone available", description: "The most free times" }, ...setup.staff.slice(0, 9).map((s) => ({ id: BK.who(s.id), title: s.name }))] }],
    });
    return;
  }
  const staffId = rescheduleId ? (ctx.conversation.state.booking?.staffId ?? null) : (setup.staff[0]?.id ?? null);
  await setBooking(ctx, { serviceId, staffId, rescheduleId }, "booking");
  return showDays(ctx, setup);
}

async function showDays(ctx: Context, setup?: BookingSetup) {
  setup ??= await ctx.repo.bookingSetup(ctx.business.id);
  const st = ctx.conversation.state.booking ?? {};
  const service = setup.services.find((s) => s.id === st.serviceId);
  if (!service) return startBooking(ctx);
  const busy = await ctx.repo.busyTimes(ctx.business.id, ctx.now, new Date(ctx.now.getTime() + (setup.rules.maxDaysAhead + 2) * 24 * HOUR));
  const days = daysWithSlots(setup.rules, setup.staff, busy, service.minutes, ctx.now, st.staffId);
  if (days.length === 0) {
    await ctx.reply({
      type: "buttons",
      body: `Sorry, there are no free times for *${service.name}* in the next ${setup.rules.maxDaysAhead} days.`,
      buttons: [{ id: "store:human", title: "Talk to a person" }],
    });
    return;
  }
  await ctx.reply({
    type: "list",
    body: `*${service.name}* (${minutesLabel(service.minutes)}, ${formatMoney(service.price, curOf(ctx))}). Which day?`,
    button: "Choose day",
    sections: [{ rows: days.map((d) => ({ id: BK.day(d.date), title: dayLabel(d.date), description: `${d.count} time${d.count === 1 ? "" : "s"} free` })) }],
  });
}

async function showTimes(ctx: Context, date: string, offset = 0, intro?: string) {
  const setup = await ctx.repo.bookingSetup(ctx.business.id);
  const st = ctx.conversation.state.booking ?? {};
  const service = setup.services.find((s) => s.id === st.serviceId);
  if (!service) return startBooking(ctx);
  await setBooking(ctx, { ...st, date }, "booking");
  const busy = await ctx.repo.busyTimes(ctx.business.id, ctx.now, new Date(ctx.now.getTime() + (setup.rules.maxDaysAhead + 2) * 24 * HOUR));
  const slots = freeSlots(setup.rules, setup.staff, busy, service.minutes, date, ctx.now, st.staffId);
  if (slots.length === 0) return showDays(ctx, setup);
  const rest = slots.slice(offset);
  const shown = rest.length > 10 ? rest.slice(0, 9) : rest;
  const names = new Map(setup.staff.map((s) => [s.id, s.name]));
  const anyone = setup.staff.length > 1 && !st.staffId;
  await ctx.reply({
    type: "list",
    body: `${intro ? `${intro}\n\n` : ""}*${service.name}* on ${dayLabel(date)}. What time?`,
    button: "Choose time",
    sections: [
      {
        rows: [
          ...shown.map((s) => ({ id: BK.time(s.start.toISOString()), title: localTime(s.start, setup.rules.timezone), ...(anyone && s.staffId && { description: `with ${names.get(s.staffId)}` }) })),
          ...(rest.length > 10 ? [{ id: BK.more(date, offset + 9), title: "⏩ Later times" }] : []),
        ],
      },
    ],
  });
}

async function pickTime(ctx: Context, iso: string) {
  const setup = await ctx.repo.bookingSetup(ctx.business.id);
  const st = ctx.conversation.state.booking ?? {};
  const service = setup.services.find((s) => s.id === st.serviceId);
  const start = new Date(iso);
  if (!service || Number.isNaN(start.getTime())) return startBooking(ctx);
  const busy = await ctx.repo.busyTimes(ctx.business.id, ctx.now, new Date(ctx.now.getTime() + (setup.rules.maxDaysAhead + 2) * 24 * HOUR));
  const slot = slotIsFree(setup.rules, setup.staff, busy, service.minutes, start, ctx.now, st.staffId);
  const date = st.date ?? new Intl.DateTimeFormat("en-CA", { timeZone: setup.rules.timezone }).format(start);
  if (!slot) return showTimes(ctx, date, 0, "Sorry, that time was just taken.");
  await setBooking(ctx, { ...st, startsAt: iso, staffId: slot.staffId, date }, "booking");
  const staffName = setup.staff.find((s) => s.id === slot.staffId)?.name;
  await ctx.reply({
    type: "buttons",
    body: [
      st.rescheduleId ? "🔁 *Move your booking to:*" : "📅 *Please check your booking*",
      "",
      `*${service.name}* (${minutesLabel(service.minutes)})`,
      `${when(iso, setup.rules.timezone)}${staffName ? ` with ${staffName}` : ""}`,
      ...(st.rescheduleId ? [] : [`Price: ${formatMoney(service.price, curOf(ctx))}`, ...(service.deposit ? [`Deposit to secure it: ${formatMoney(service.deposit, curOf(ctx))} (pay by link, within 2 hours)`] : [])]),
    ].join("\n"),
    buttons: [
      { id: BK.ok, title: st.rescheduleId ? "✅ Move it" : "✅ Book it" },
      { id: BK.no, title: "❌ Not now" },
    ],
  });
}

async function confirmBooking(ctx: Context, customer: Customer) {
  const st = ctx.conversation.state.booking ?? {};
  if (!st.serviceId || !st.startsAt) return startBooking(ctx);
  const tz = (await ctx.repo.bookingSetup(ctx.business.id)).rules.timezone;
  let b: BookingInfo;
  try {
    b = st.rescheduleId
      ? await ctx.repo.rescheduleBooking(st.rescheduleId, new Date(st.startsAt), st.staffId ?? null)
      : await ctx.repo.createBooking({ businessId: ctx.business.id, customerId: customer.id, serviceId: st.serviceId, staffId: st.staffId ?? null, startsAt: new Date(st.startsAt), source: "whatsapp" });
  } catch (err) {
    if ((err as Error).message === "slot_taken") return showTimes(ctx, st.date ?? st.startsAt.slice(0, 10), 0, "Sorry, someone has just booked that time.");
    console.error("booking failed", err);
    await ctx.reply({ type: "text", text: "Sorry, the booking couldn't be made just now. Please try again, or tap *Talk to a person*." });
    return;
  }
  await setBooking(ctx, undefined, undefined);
  const at = `${when(b.startsAt, tz)}${b.staffName ? ` with ${b.staffName}` : ""}`;

  if (st.rescheduleId) {
    await ctx.reply({ type: "text", text: `✅ Done! *${b.serviceName}* (${b.bookingNo}) is now ${at}.` });
    await alertBookingStaff(ctx, b, `🔁 *Booking moved* ${b.bookingNo}: ${b.customerName}, ${b.serviceName}, now ${at}.`);
    return;
  }
  if (b.status === "pending") {
    const url = await ctx.repo
      .createPaymentLink({ businessId: ctx.business.id, customerId: customer.id, kind: "booking", targetId: b.id, amount: b.deposit, description: `deposit for booking ${b.bookingNo}` })
      .catch(() => null);
    await ctx.reply({
      type: "text",
      text: [
        `📅 *${b.serviceName}* is held for you, ${at} (${b.bookingNo}).`,
        "",
        url ? `Please pay the *${formatMoney(b.deposit, curOf(ctx))}* deposit within 2 hours to secure it:\n${url}` : `Please pay the *${formatMoney(b.deposit, curOf(ctx))}* deposit within 2 hours to secure it. Our team will tell you how.`,
        "",
        "The deposit comes off the price on the day.",
      ].join("\n"),
    });
  } else {
    await ctx.reply({
      type: "text",
      text: `✅ Booked! *${b.serviceName}*, ${at} (${b.bookingNo}).\n\nWe'll remind you before. Type *my bookings* to change or cancel.`,
    });
  }
  await alertBookingStaff(ctx, b, `📅 *New booking* ${b.bookingNo}: ${b.customerName}, ${b.serviceName}, ${at}.${b.status === "pending" ? ` Waiting for the ${formatMoney(b.deposit, curOf(ctx))} deposit.` : ""}`);
}

export async function showMyBookings(ctx: Context, customer: Customer): Promise<void> {
  const list = await ctx.repo.customerBookings(customer.id);
  const tz = (await ctx.repo.bookingSetup(ctx.business.id)).rules.timezone;
  if (list.length === 0) {
    await ctx.reply({ type: "buttons", body: "You have no upcoming bookings.", buttons: [{ id: BK.start, title: "📅 Book now" }] });
    return;
  }
  if (list.length === 1) return showBooking(ctx, list[0], tz);
  await ctx.reply({
    type: "list",
    body: `Your upcoming bookings:\n\n${list.map((b) => bookingSummary(b, tz, curOf(ctx))).join("\n\n")}`,
    button: "Change one",
    sections: [{ rows: list.map((b) => ({ id: BK.view(b.id), title: `${b.serviceName}`.slice(0, 24), description: when(b.startsAt, tz) })) }],
  });
}

async function showBooking(ctx: Context, b: BookingInfo, tz: string) {
  await ctx.reply({
    type: "buttons",
    body: bookingSummary(b, tz, curOf(ctx)),
    buttons: [
      { id: BK.move(b.id), title: "🔁 Change time" },
      { id: BK.cancel(b.id), title: "❌ Cancel booking" },
      { id: BK.start, title: "📅 Book another" },
    ],
  });
}

/** A booking of this customer's that can still be changed, or null. */
async function ownBooking(ctx: Context, customer: Customer, id: string) {
  const b = await ctx.repo.bookingById(ctx.business.id, id);
  return b && b.customerId === customer.id && (b.status === "pending" || b.status === "confirmed") ? b : null;
}

/** Handles a booking button or list row; false when the id isn't a booking one. */
export async function handleBookingTap(ctx: Context, customer: Customer, id: string): Promise<boolean> {
  if (!id.startsWith("bk:")) return false;
  const [, action, ...rest] = id.split(":");
  const arg = rest.join(":");
  switch (action) {
    case "start":
      await startBooking(ctx);
      return true;
    case "mine":
      await showMyBookings(ctx, customer);
      return true;
    case "svc":
      await chooseService(ctx, await ctx.repo.bookingSetup(ctx.business.id), arg);
      return true;
    case "who":
      await setBooking(ctx, { ...ctx.conversation.state.booking, staffId: arg === "any" ? null : arg }, "booking");
      await showDays(ctx);
      return true;
    case "day":
      await showTimes(ctx, arg);
      return true;
    case "more": {
      const [date, offset] = [rest[0], Number(rest[1] ?? 0)];
      await showTimes(ctx, date, offset);
      return true;
    }
    case "time":
      await pickTime(ctx, arg);
      return true;
    case "ok":
      await confirmBooking(ctx, customer);
      return true;
    case "no":
      await setBooking(ctx, undefined, undefined);
      await ctx.reply({ type: "text", text: "No problem. Type *book* whenever you're ready." });
      return true;
  }
  const b = await ownBooking(ctx, customer, arg);
  const tz = (await ctx.repo.bookingSetup(ctx.business.id)).rules.timezone;
  if (!b) {
    await ctx.reply({ type: "text", text: "That booking can't be changed any more. Type *my bookings* to see your bookings." });
    return true;
  }
  if (action === "view") await showBooking(ctx, b, tz);
  else if (action === "move") {
    await setBooking(ctx, { serviceId: b.serviceId, staffId: b.staffId, rescheduleId: b.id }, "booking");
    await showDays(ctx);
  } else if (action === "cancel") {
    await ctx.reply({
      type: "buttons",
      body: `Cancel this booking?\n\n${bookingSummary(b, tz, curOf(ctx))}`,
      buttons: [
        { id: BK.cancelYes(b.id), title: "Yes, cancel it" },
        { id: BK.view(b.id), title: "No, keep it" },
      ],
    });
  } else if (action === "cancelyes") {
    await ctx.repo.cancelBooking(b.id, "cancelled by the customer");
    await ctx.reply({
      type: "text",
      text: `✅ Your booking ${b.bookingNo} is cancelled.${b.depositPaid > 0 ? ` Your ${formatMoney(b.depositPaid, curOf(ctx))} deposit stays on your account for next time.` : ""} Type *book* to make a new one.`,
    });
    await alertBookingStaff(ctx, b, `❌ *Booking cancelled* by the customer: ${b.bookingNo}, ${b.customerName}, ${b.serviceName}, ${when(b.startsAt, tz)}.`);
  }
  return true;
}

/** Typed messages about bookings ("book a haircut", "my bookings"); false when it isn't one. */
export async function handleBookingText(ctx: Context, customer: Customer, text: string): Promise<boolean> {
  const t = text.trim().toLowerCase();
  if (/\b(my|our)\s+(bookings?|appointments?|reservations?)\b/.test(t) || /^(cancel|change|move|reschedule)\b.*\b(booking|appointment)\b/.test(t)) {
    await showMyBookings(ctx, customer);
    return true;
  }
  if (/\b(book|booking|appointment|reserve|reservation)\b/.test(t)) {
    await startBooking(ctx, text);
    return true;
  }
  return false;
}
