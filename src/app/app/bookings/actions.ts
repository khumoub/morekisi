"use server";
import { after } from "next/server";
import { revalidatePath } from "next/cache";
import { requireRole } from "@/lib/auth/session";
import { adminClient } from "@/lib/db/server";
import { userClient } from "@/lib/db/user";
import { toE164, toWaId } from "@/lib/phone";
import { zonedTime } from "@/lib/bookings/slots";
import { notifyBookingCustomer } from "@/lib/bookings/service";
import type { ActionResult } from "@/components/action-form";

const str = (form: FormData, key: string) => String(form.get(key) ?? "").trim();
const METHODS = ["cash", "card", "orange_money", "myzaka", "smega", "eft", "credit"] as const;

function friendly(message: string) {
  if (/slot_taken|bookings_no_overlap/.test(message)) return "That person already has a booking at that time. Choose another time or person.";
  if (message.includes("choose who")) return "Choose who the booking is with.";
  if (message.includes("passed")) return "That time has already passed.";
  return message;
}

/** A booking made by staff (phone call, walk-in): confirmed straight away, no deposit asked. */
export async function newBooking(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  const { current } = await requireRole("staff");
  const biz = current.businessId;
  const db = await userClient();
  const admin = adminClient();

  const serviceId = str(form, "service_id");
  const staffId = str(form, "staff_id") || null;
  const date = str(form, "date");
  const time = str(form, "time");
  if (!serviceId) return { error: "Choose a service." };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(time)) return { error: "Choose the day and time." };

  const name = str(form, "customer_name").slice(0, 120);
  const rawPhone = str(form, "customer_phone");
  const phone = rawPhone ? toE164(rawPhone) : null;
  if (rawPhone && !phone) return { error: `"${rawPhone}" is not a phone number. Use e.g. 71 234 567.` };
  if (!name && !phone) return { error: "Enter the customer's name or phone number." };

  let customer: { id: string } | null = null;
  if (phone) ({ data: customer } = await db.from("customers").select("id").eq("business_id", biz).eq("wa_id", toWaId(phone)).maybeSingle());
  if (!customer && name && !phone) ({ data: customer } = await db.from("customers").select("id").eq("business_id", biz).ilike("name", name).limit(1).maybeSingle());
  if (!customer) {
    const { data, error } = await db
      .from("customers")
      .insert({ business_id: biz, name: name || rawPhone, phone, wa_id: phone ? toWaId(phone) : null, source: "manual" })
      .select("id")
      .single();
    if (error) return { error: error.message };
    customer = data;
  }

  const { data: b } = await db.from("businesses").select("timezone").eq("id", biz).single();
  const { data, error } = await admin.rpc("create_booking", {
    p_business: biz,
    p_customer: customer.id,
    p_service: serviceId,
    p_staff: staffId,
    p_starts_at: zonedTime(date, time, b?.timezone ?? "Africa/Gaborone").toISOString(),
    p_source: "dashboard",
    p_notes: str(form, "notes") || null,
    p_user: current.userId,
  });
  if (error) return { error: friendly(error.message) };
  const booking = data as { id: string; booking_no: string };
  if (form.get("notify") === "on" && phone) after(() => notifyBookingCustomer(biz, booking.id, "booked").catch((err) => console.error("booking notice failed", err)));
  revalidatePath("/app/bookings");
  return { success: `Booked: ${booking.booking_no}.${form.get("notify") === "on" && phone ? " The customer is told on WhatsApp." : ""}` };
}

/** Done (records the sale), no-show, or cancel, from the day view. */
export async function bookingAction(form: FormData): Promise<void> {
  const { current } = await requireRole("staff");
  const id = str(form, "id");
  const action = str(form, "action");
  const db = await userClient();
  const { data: b } = await db.from("bookings").select("id").eq("business_id", current.businessId).eq("id", id).maybeSingle();
  if (!b) return;
  const admin = adminClient();
  if (action === "complete") {
    const method = str(form, "method") as (typeof METHODS)[number];
    if (!METHODS.includes(method)) return;
    const { error } = await admin.rpc("complete_booking", { p_booking: id, p_user: current.userId, p_method: method });
    if (error) throw new Error(error.message);
  } else if (action === "no_show" || action === "cancel") {
    const { error } = await admin.rpc("cancel_booking", { p_booking: id, p_reason: action === "cancel" ? "cancelled by the shop" : "did not come", p_no_show: action === "no_show" });
    if (error) throw new Error(error.message);
    if (action === "cancel") after(() => notifyBookingCustomer(current.businessId, id, "cancelled").catch((err) => console.error("booking notice failed", err)));
  }
  revalidatePath("/app/bookings");
}
