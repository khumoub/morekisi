import { describe, expect, it } from "vitest";
import { DEFAULT_HOURS, daysWithSlots, formatHours, freeSlots, localTime, parseHoursText, slotIsFree, weekdayOf, zonedTime, type SlotRules } from "@/lib/bookings/slots";
import { bookingNotice, bookingNoticeText, reminderDue } from "@/lib/bookings/notify";
import { CUSTOMER, OWNER, STAFF, fakeShop } from "./fake-shop";

const TZ = "Africa/Gaborone"; // UTC+2
const rules: SlotRules = { hours: DEFAULT_HOURS, slotMinutes: 30, minNoticeMinutes: 60, maxDaysAhead: 14, timezone: TZ };
const staff = [
  { id: "a", name: "Kago", hours: null },
  { id: "b", name: "Neo", hours: { ...DEFAULT_HOURS, mon: ["12:00", "17:00"] as [string, string] } },
];
const MON = "2026-12-14";
const SUNDAY_NIGHT = new Date("2026-12-13T20:00:00Z");

describe("booking times", () => {
  it("converts local times in the business's time zone", () => {
    expect(zonedTime(MON, "08:00", TZ).toISOString()).toBe("2026-12-14T06:00:00.000Z");
    expect(localTime(new Date("2026-12-14T06:30:00Z"), TZ)).toBe("08:30");
    expect(weekdayOf(MON)).toBe("mon");
  });

  it("lists free starts that fit before closing, skipping booked times and the notice period", () => {
    const one = [staff[0]];
    const slots = freeSlots(rules, one, [], 60, MON, SUNDAY_NIGHT);
    expect(localTime(slots[0].start, TZ)).toBe("08:00");
    expect(localTime(slots.at(-1)!.start, TZ)).toBe("16:00"); // 16:00 + 60 min = closing
    expect(slots).toHaveLength(17);

    const busy = [{ staffId: "a", start: zonedTime(MON, "09:00", TZ), end: zonedTime(MON, "10:00", TZ) }];
    const times = freeSlots(rules, one, busy, 60, MON, SUNDAY_NIGHT).map((s) => localTime(s.start, TZ));
    expect(times).not.toContain("08:30"); // would run into 09:00
    expect(times).not.toContain("09:30");
    expect(times).toContain("10:00");

    const now = zonedTime(MON, "11:10", TZ);
    expect(localTime(freeSlots(rules, one, [], 60, MON, now)[0].start, TZ)).toBe("12:30"); // an hour's notice
    expect(freeSlots(rules, one, [], 60, "2026-12-20", SUNDAY_NIGHT)).toEqual([]); // Sunday closed
    expect(freeSlots(rules, one, [], 60, "2027-02-01", SUNDAY_NIGHT)).toEqual([]); // too far ahead
  });

  it("“anyone” uses each person's own hours and gives the slot to whoever is least busy", () => {
    const morning = freeSlots(rules, staff, [], 30, MON, SUNDAY_NIGHT).find((s) => localTime(s.start, TZ) === "09:00")!;
    expect(morning.staffId).toBe("a"); // Neo starts at 12:00 on Mondays
    const busy = [{ staffId: "a", start: zonedTime(MON, "08:00", TZ), end: zonedTime(MON, "12:00", TZ) }];
    const noon = freeSlots(rules, staff, busy, 30, MON, SUNDAY_NIGHT).find((s) => localTime(s.start, TZ) === "13:00")!;
    expect(noon.staffId).toBe("b");
    expect(freeSlots(rules, staff, [], 30, MON, SUNDAY_NIGHT, "b").every((s) => s.staffId === "b")).toBe(true);
    expect(slotIsFree(rules, staff, busy, 30, zonedTime(MON, "09:00", TZ), SUNDAY_NIGHT, "a")).toBeNull();
  });

  it("with nobody set to take bookings, the business itself is one calendar", () => {
    const busy = [{ staffId: null, start: zonedTime(MON, "08:00", TZ), end: zonedTime(MON, "09:00", TZ) }];
    const slots = freeSlots(rules, [], busy, 30, MON, SUNDAY_NIGHT);
    expect(localTime(slots[0].start, TZ)).toBe("09:00");
    expect(slots[0].staffId).toBeNull();
  });

  it("lists the next open days", () => {
    const days = daysWithSlots(rules, [staff[0]], [], 60, SUNDAY_NIGHT);
    expect(days[0]).toEqual({ date: MON, count: 17 });
    expect(days.map((d) => d.date)).not.toContain("2026-12-20");
    expect(days).toHaveLength(9);
  });

  it("reads and writes opening hours as text", () => {
    const { hours, errors } = parseHoursText("Mon-Fri 8:00-17:30\nSat 08:00 - 13:00\nsunday closed");
    expect(errors).toEqual([]);
    expect(hours).toMatchObject({ mon: ["08:00", "17:30"], fri: ["08:00", "17:30"], sat: ["08:00", "13:00"], sun: null });
    expect(formatHours(hours)).toBe("Mon-Fri 08:00-17:30\nSat 08:00-13:00\nSun closed");
    expect(parseHoursText("Mon 17:00-08:00").errors[0]).toContain("closing time");
    expect(parseHoursText("weekdays nine to five").errors).toHaveLength(1);
  });
});

const SERVICES = [
  { id: "s1", name: "Haircut", price: 8000, minutes: 45, deposit: 0 },
  { id: "s2", name: "Braids", price: 35000, minutes: 180, deposit: 10000 },
];

describe("booking on WhatsApp", () => {
  const salon = (extra: Parameters<typeof fakeShop>[0] = {}) =>
    fakeShop({ businessType: "services", services: SERVICES, bookable: ["u1", "u2"], now: new Date("2026-12-13T20:00:00Z"), payments: true, ...extra });
  const rowIds = (m: ReturnType<ReturnType<typeof fakeShop>["last"]>) => (m.type === "list" ? m.sections.flatMap((s) => s.rows.map((r) => r.id)) : []);

  it("a services business shows Book and My bookings in the menu", async () => {
    const shop = salon();
    await shop.say(CUSTOMER, "hi");
    const m = shop.last();
    expect(m.type === "buttons" && m.buttons.map((b) => b.id)).toEqual(["bk:start", "bk:mine", "store:human"]);
    expect(shop.lastText()).toContain("Book an appointment");
  });

  it("service → anyone → day → time → booked, and the staff are told", async () => {
    const shop = salon();
    await shop.tap(CUSTOMER, "bk:start");
    expect(rowIds(shop.last())).toEqual(["bk:svc:s1", "bk:svc:s2"]);
    await shop.pick(CUSTOMER, "bk:svc:s1", "Haircut");
    expect(rowIds(shop.last())).toEqual(["bk:who:any", "bk:who:u1", "bk:who:u2"]);
    await shop.pick(CUSTOMER, "bk:who:any");
    expect(rowIds(shop.last())[0]).toBe("bk:day:2026-12-14");
    await shop.pick(CUSTOMER, "bk:day:2026-12-14");
    const times = rowIds(shop.last());
    expect(times[0]).toBe("bk:time:2026-12-14T06:00:00.000Z");
    expect(times.at(-1)).toBe("bk:more:2026-12-14:9");
    await shop.pick(CUSTOMER, times[2]); // 09:00
    expect(shop.lastText()).toContain("*Haircut* (45 min)");
    expect(shop.lastText()).toContain("Mon 14 Dec at 09:00");
    await shop.tap(CUSTOMER, "bk:ok");
    expect(shop.bookings).toHaveLength(1);
    expect(shop.bookings[0]).toMatchObject({ status: "confirmed", serviceId: "s1", startsAt: "2026-12-14T07:00:00.000Z" });
    expect(shop.sentTo(CUSTOMER).at(-1)).toContain("✅ Booked! *Haircut*, Mon 14 Dec at 09:00");
    expect(shop.sentTo(OWNER).at(-1)).toContain("📅 *New booking* BK-00001");
    const withStaff = shop.bookings[0].staffId === "u1" ? STAFF : OWNER;
    expect(shop.sentTo(withStaff).at(-1)).toContain("New booking");
  });

  it("a time taken in the meantime is refused and the times are shown again", async () => {
    const shop = salon({ bookable: ["u1"] });
    await shop.say(CUSTOMER, "I want to book a haircut");
    await shop.pick(CUSTOMER, "bk:day:2026-12-14");
    await shop.pick(CUSTOMER, "bk:time:2026-12-14T06:00:00.000Z");
    await shop.repo.createBooking({ businessId: "b1", customerId: "c-other", serviceId: "s1", staffId: "u1", startsAt: new Date("2026-12-14T06:00:00Z"), source: "dashboard" });
    await shop.tap(CUSTOMER, "bk:ok");
    expect(shop.lastText()).toContain("Sorry, someone has just booked that time.");
    expect(rowIds(shop.last())).not.toContain("bk:time:2026-12-14T06:00:00.000Z");
    expect(shop.bookings).toHaveLength(1);
  });

  it("a deposit holds the booking and sends a payment link", async () => {
    const shop = salon({ bookable: ["u1"] });
    await shop.say(CUSTOMER, "book braids");
    await shop.pick(CUSTOMER, "bk:day:2026-12-14");
    await shop.pick(CUSTOMER, "bk:time:2026-12-14T06:00:00.000Z");
    expect(shop.lastText()).toContain("Deposit to secure it: P100.00");
    await shop.tap(CUSTOMER, "bk:ok");
    expect(shop.bookings[0]).toMatchObject({ status: "pending", deposit: 10000 });
    expect(shop.paymentLinks.at(-1)).toMatchObject({ kind: "booking", targetId: "bk1", amount: 10000 });
    expect(shop.sentTo(CUSTOMER).at(-1)).toContain("pay the *P100.00* deposit within 2 hours");
    expect(shop.sentTo(CUSTOMER).at(-1)).toContain("https://pay.test/PAY-1");
  });

  it("my bookings: change the time, then cancel", async () => {
    const shop = salon({ bookable: ["u1"] });
    await shop.repo.createBooking({ businessId: "b1", customerId: `wc-${CUSTOMER}`, serviceId: "s1", staffId: "u1", startsAt: new Date("2026-12-14T06:00:00Z"), source: "whatsapp" });
    await shop.say(CUSTOMER, "my bookings");
    expect(shop.lastText()).toContain("📅 *Haircut* · BK-00001");
    await shop.tap(CUSTOMER, "bk:move:bk1");
    await shop.pick(CUSTOMER, "bk:day:2026-12-15");
    await shop.pick(CUSTOMER, "bk:time:2026-12-15T08:00:00.000Z");
    expect(shop.lastText()).toContain("🔁 *Move your booking to:*");
    await shop.tap(CUSTOMER, "bk:ok");
    expect(shop.bookings).toHaveLength(1);
    expect(shop.bookings[0].startsAt).toBe("2026-12-15T08:00:00.000Z");
    expect(shop.sentTo(CUSTOMER).at(-1)).toContain("is now Tue 15 Dec at 10:00");
    expect(shop.sentTo(OWNER).at(-1)).toContain("🔁 *Booking moved*");

    await shop.tap(CUSTOMER, "bk:cancel:bk1");
    await shop.tap(CUSTOMER, "bk:cancelyes:bk1");
    expect(shop.bookings[0].status).toBe("cancelled");
    expect(shop.sentTo(CUSTOMER).at(-1)).toContain("is cancelled");
    expect(shop.sentTo(OWNER).at(-1)).toContain("❌ *Booking cancelled*");
  });

  it("customers can't change someone else's booking", async () => {
    const shop = salon({ bookable: ["u1"] });
    await shop.repo.createBooking({ businessId: "b1", customerId: "c-other", serviceId: "s1", staffId: "u1", startsAt: new Date("2026-12-14T06:00:00Z"), source: "dashboard" });
    await shop.tap(CUSTOMER, "bk:cancelyes:bk1");
    expect(shop.bookings[0].status).toBe("confirmed");
    expect(shop.lastText()).toContain("can't be changed");
  });

  it("a business selling both shows Book next to the shop; retail shops are unchanged", async () => {
    const both = salon({ businessType: "both" });
    await both.say(CUSTOMER, "hi");
    const m = both.last();
    expect(m.type === "buttons" && m.buttons.map((b) => b.id)).toEqual(["bk:start", "store:browse", "store:human"]);

    const shop = fakeShop();
    await shop.say(CUSTOMER, "hi");
    const r = shop.last();
    expect(r.type === "buttons" && r.buttons.map((b) => b.id)).toEqual(["store:browse", "store:quote", "store:human"]);
  });
});

describe("booking reminders", () => {
  const b = {
    id: "bk1", bookingNo: "BK-00007", status: "confirmed" as const, serviceId: "s1", serviceName: "Haircut", staffId: "u1", staffName: "Kago",
    startsAt: "2026-12-15T07:00:00.000Z", endsAt: "2026-12-15T07:45:00.000Z", price: 8000, deposit: 0, depositPaid: 0, holdUntil: null,
    customerId: "c1", customerName: "Lesego Kgosi", customerWaId: "26772000002",
  };
  const created = "2026-12-10T10:00:00Z";
  const due = (now: string, extra: Partial<{ createdAt: string; remindedDayAt: string | null; remindedSoonAt: string | null }> = {}) =>
    reminderDue({ startsAt: b.startsAt, createdAt: created, remindedDayAt: null, remindedSoonAt: null, ...extra }, new Date(now), TZ);

  it("the day before in the daytime, and about two hours before", () => {
    expect(due("2026-12-14T05:00:00Z")).toBeNull(); // 07:00 local: too early in the morning
    expect(due("2026-12-14T06:00:00Z")).toBe("day"); // 08:00 local the day before
    expect(due("2026-12-14T18:30:00Z")).toBeNull(); // 20:30 local
    expect(due("2026-12-14T08:00:00Z", { remindedDayAt: "2026-12-14T06:00:00Z" })).toBeNull();
    expect(due("2026-12-15T05:00:00Z")).toBe("soon"); // 2 hours before
    expect(due("2026-12-15T06:30:00Z")).toBeNull(); // too close
    expect(due("2026-12-15T05:00:00Z", { createdAt: "2026-12-15T04:00:00Z" })).toBeNull(); // just booked
  });

  it("is a normal message inside the 24-hour window, the utility template outside it, or nothing", () => {
    const now = new Date("2026-12-14T08:00:00Z");
    const inside = bookingNotice("day", b, "Glow Salon", TZ, "2026-12-14T07:00:00Z", now);
    expect(inside?.type === "buttons" && inside.body).toContain("Hello Lesego, see you tomorrow: Haircut (BK-00007), Tue 15 Dec at 09:00 with Kago.");
    expect(inside?.type === "buttons" && inside.buttons[0].id).toBe("bk:mine");
    const outside = bookingNotice("day", b, "Glow Salon", TZ, "2026-12-01T07:00:00Z", now, { template: "booking_update" });
    expect(outside).toMatchObject({ type: "template", name: "booking_update", category: "utility" });
    expect(outside?.type === "template" && outside.components?.[0].parameters.map((p) => p.text)).toEqual(["Lesego", "Glow Salon", "see you tomorrow: Haircut (BK-00007), Tue 15 Dec at 09:00 with Kago."]);
    expect(bookingNotice("day", b, "Glow Salon", TZ, null, now)).toBeNull();
    expect(bookingNoticeText("released", b, TZ)).toContain("was released because the deposit wasn't paid in time");
  });
});
