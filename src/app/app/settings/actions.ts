"use server";
import { randomInt } from "node:crypto";
import { redirect } from "next/navigation";
import { adminClient } from "@/lib/db/server";
import { revalidatePath } from "next/cache";
import { requireRole } from "@/lib/auth/session";
import { userClient } from "@/lib/db/user";
import { parseDeliveryAreas } from "@/lib/delivery-areas";
import { parseHoursText } from "@/lib/bookings/slots";
import { parseMoney } from "@/lib/money";
import { toE164 } from "@/lib/phone";
import { COUNTRY_CODES, country } from "@/lib/countries";
import { publishCheckoutFlow } from "@/lib/whatsapp/flows";
import { tokenFor } from "@/lib/whatsapp/tokens";
import type { ActionResult } from "@/components/action-form";

const str = (form: FormData, key: string) => String(form.get(key) ?? "").trim();
const roles = ["owner", "manager", "staff", "driver"] as const;

// ───────────────────────── Shop settings ─────────────────────────

/** Moves the business to another country (currency, time zone, VAT rate): only before any money is recorded. */
export async function changeCountry(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  const { current } = await requireRole("owner");
  const code = str(form, "country");
  if (!(COUNTRY_CODES as string[]).includes(code)) return { error: "Choose a country." };
  if (code === current.country.code) return { success: `Already set to ${current.country.name}.` };
  const { error } = await adminClient().rpc("set_business_country", { p_business: current.businessId, p_country: code });
  if (error) return { error: error.message.charAt(0).toUpperCase() + error.message.slice(1) + "." };
  revalidatePath("/app", "layout");
  const c = country(code);
  return { success: `Country changed to ${c.name}: prices in ${c.currency.name}, VAT ${c.vatBp / 100}%, time zone ${c.timezone}.` };
}
export async function saveSettings(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  const { current } = await requireRole("owner");
  const cur = current.currency;
  const name = str(form, "name");
  if (name.length < 2) return { error: "Enter the shop's name." };

  const vatRegistered = form.get("vat_registered") === "on";
  const vatNumber = str(form, "vat_number");
  if (vatRegistered && !vatNumber) return { error: "Enter your VAT number, or untick “VAT registered”." };

  const vatRate = Number(str(form, "vat_rate").replace("%", "") || String(current.country.vatBp / 100));
  if (!Number.isFinite(vatRate) || vatRate < 0 || vatRate > 30) return { error: "VAT rate must be between 0 and 30%." };

  const { areas, errors } = parseDeliveryAreas(str(form, "delivery_areas"), cur);
  if (errors.length) return { error: `Delivery areas: ${errors[0]}` };

  const creditLimit = parseMoney(str(form, "credit_approval_limit") || "0", cur);
  if (creditLimit === null) return { error: "Credit approval limit must be an amount." };

  const maxDiscount = Number(str(form, "max_discount").replace("%", "") || "10");
  if (!Number.isFinite(maxDiscount) || maxDiscount < 0 || maxDiscount > 100) return { error: "The staff discount limit must be between 0 and 100%." };

  const time = str(form, "daily_report_time") || "18:00";
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return { error: "Evening summary time must look like 18:00." };

  const perTen = Number(str(form, "loyalty_points_per_10") || "1");
  const pointValue = parseMoney(str(form, "loyalty_point_value") || "0.10", cur);
  const minRedeem = Number(str(form, "loyalty_min_redeem") || "100");
  if (!Number.isFinite(perTen) || perTen < 0 || perTen > 100) return { error: `Loyalty: points per ${cur.symbol}10 must be between 0 and 100.` };
  if (pointValue === null) return { error: "Loyalty: the value of a point must be an amount, like 0.10." };
  if (!Number.isInteger(minRedeem) || minRedeem < 1) return { error: "Loyalty: the minimum to redeem must be a whole number of points." };

  const businessType = str(form, "business_type") || "retail";
  if (!["retail", "services", "both", "group"].includes(businessType)) return { error: "Choose what your business sells." };
  const { hours, errors: hourErrors } = parseHoursText(str(form, "opening_hours"));
  if (hourErrors.length) return { error: `Opening hours: ${hourErrors[0]}` };
  const slotMinutes = Number(str(form, "slot_minutes") || "30");
  const notice = Number(str(form, "booking_notice_minutes") || "60");
  const daysAhead = Number(str(form, "booking_days_ahead") || "14");
  if (![10, 15, 20, 30, 45, 60].includes(slotMinutes)) return { error: "Choose how often booking times start." };
  if (!Number.isInteger(notice) || notice < 0 || notice > 10080) return { error: "Choose the booking notice." };
  if (!Number.isInteger(daysAhead) || daysAhead < 1 || daysAhead > 90) return { error: "Customers can book between 1 and 90 days ahead." };

  const db = await userClient();
  const { error } = await db
    .from("businesses")
    .update({
      name,
      business_type: businessType,
      opening_hours: hours,
      slot_minutes: slotMinutes,
      booking_notice_minutes: notice,
      booking_days_ahead: daysAhead,
      loyalty_enabled: form.get("loyalty_enabled") === "on",
      loyalty_points_per_10: perTen,
      loyalty_point_value: pointValue,
      loyalty_min_redeem: minRedeem,
      trading_name: str(form, "trading_name") || null,
      address: str(form, "address") || null,
      phone: str(form, "phone") || null,
      email: str(form, "email") || null,
      vat_registered: vatRegistered,
      vat_number: vatNumber || null,
      vat_rate_bp: Math.round(vatRate * 100),
      prices_include_vat: form.get("prices_include_vat") === "on",
      invoice_footer: str(form, "invoice_footer") || null,
      payment_details: str(form, "payment_details").slice(0, 500) || null,
      welcome_message: str(form, "welcome_message") || null,
      require_order_approval: form.get("require_order_approval") === "on",
      public_shop_enabled: form.get("public_shop_enabled") === "on",
      credit_approval_limit: creditLimit,
      max_discount_bp: Math.round(maxDiscount * 100),
      daily_report_time: time,
      delivery_areas: areas,
    })
    .eq("id", current.businessId);
  if (error) return { error: error.message };
  revalidatePath("/app", "layout");
  return { success: "Settings saved." };
}

// ───────────────────────── Staff ─────────────────────────
export async function addStaff(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  const { current } = await requireRole("owner");
  const name = str(form, "name");
  const phone = toE164(str(form, "phone"), current.country);
  const role = str(form, "role") as (typeof roles)[number];
  if (name.length < 2) return { error: "Enter the person's name." };
  if (!phone) return { error: "Enter a valid phone number, e.g. 71 234 567." };
  if (!roles.includes(role)) return { error: "Choose a role." };

  const db = await userClient();
  const { data: existing } = await db
    .from("business_users")
    .select("id, active")
    .eq("business_id", current.businessId)
    .eq("phone", phone)
    .maybeSingle();

  const { error } = existing
    ? await db.from("business_users").update({ name, role, active: true }).eq("id", existing.id)
    : await db.from("business_users").insert({ business_id: current.businessId, name, phone, role });
  if (error) return { error: error.message };

  revalidatePath("/app/settings/staff");
  return {
    success: `${name} can now message your shop's WhatsApp number from ${phone} and sign in to the dashboard with it.`,
  };
}

export async function updateStaff(form: FormData): Promise<void> {
  const session = await requireRole("owner");
  const id = str(form, "id");
  const action = str(form, "action");
  const db = await userClient();

  const { data: owners } = await db
    .from("business_users")
    .select("id")
    .eq("business_id", session.current.businessId)
    .eq("role", "owner")
    .eq("active", true);
  const isLastOwner = owners?.length === 1 && owners[0].id === id;

  if (action === "deactivate") {
    if (id === session.current.userId || isLastOwner) return; // never lock the shop out
    await db.from("business_users").update({ active: false }).eq("id", id).eq("business_id", session.current.businessId);
  } else if (action === "activate") {
    await db.from("business_users").update({ active: true }).eq("id", id).eq("business_id", session.current.businessId);
  } else if (roles.includes(action as (typeof roles)[number])) {
    if (isLastOwner && action !== "owner") return;
    await db.from("business_users").update({ role: action }).eq("id", id).eq("business_id", session.current.businessId);
  }
  revalidatePath("/app/settings/staff");
}

/** Who takes bookings, and their hours when they differ from the opening hours. */
export async function saveBookingStaff(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  const session = await requireRole("owner");
  const db = await userClient();
  const { data: people } = await db.from("business_users").select("id, name").eq("business_id", session.current.businessId).eq("active", true).neq("role", "driver");
  for (const p of people ?? []) {
    const text = str(form, `hours_${p.id}`);
    const { hours, errors } = text ? parseHoursText(text) : { hours: null, errors: [] };
    if (errors.length) return { error: `${p.name}'s hours: ${errors[0]}` };
    const { error } = await db
      .from("business_users")
      .update({ bookable: form.get(`bookable_${p.id}`) === "on", work_hours: hours })
      .eq("id", p.id)
      .eq("business_id", session.current.businessId);
    if (error) return { error: error.message };
  }
  revalidatePath("/app/settings/staff");
  return { success: "Saved. Customers can book the people ticked here." };
}

/**
 * A one-time code for a person whose WhatsApp hides their number behind a username: they send
 * "join 123456" to the shop's number and their WhatsApp account is linked to them. 24 hours, single use.
 */
export async function makeLinkCode(form: FormData): Promise<void> {
  const session = await requireRole("owner");
  const id = str(form, "id");
  const db = adminClient();
  const { data: person } = await db.from("business_users").select("id, name").eq("id", id).eq("business_id", session.current.businessId).eq("active", true).maybeSingle();
  if (!person) redirect("/app/settings/staff");
  for (let attempt = 0; attempt < 5; attempt++) {
    const code = String(randomInt(100000, 1000000));
    const { error } = await db
      .from("business_users")
      .update({ link_code: code, link_code_expires_at: new Date(Date.now() + 86_400_000).toISOString() })
      .eq("id", person!.id);
    if (!error) redirect(`/app/settings/staff?code=${code}&for=${encodeURIComponent(person!.name)}`);
  }
  redirect("/app/settings/staff");
}

// ───────────────────────── WhatsApp ─────────────────────────
export async function connectWhatsApp(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  const { current } = await requireRole("owner");
  const phoneNumberId = str(form, "phone_number_id");
  const wabaId = str(form, "waba_id");
  const displayPhone = str(form, "display_phone");
  const token = str(form, "access_token");
  if (!/^\d{6,20}$/.test(phoneNumberId)) return { error: "Phone number ID is the long number from Meta's WhatsApp → API setup page." };
  if (!/^\d{6,20}$/.test(wabaId)) return { error: "WhatsApp Business Account ID should be digits only." };
  if (!toE164(displayPhone, current.country)) return { error: `Enter the shop's WhatsApp number, e.g. +${current.country.dialCode} ${current.country.examplePhone.replace(/^0/, "")}.` };

  const db = await userClient();
  const { error } = await db.rpc("connect_wa_account", {
    p_business: current.businessId,
    p_phone_number_id: phoneNumberId,
    p_waba_id: wabaId,
    p_display_phone: toE164(displayPhone, current.country),
    p_token: token || null,
  });
  if (error) return { error: error.message };
  revalidatePath("/app", "layout");
  return { success: "WhatsApp connected. Send “hi” to your shop's number to test it." };
}

export async function disconnectWhatsApp(): Promise<ActionResult> {
  const { current } = await requireRole("owner");
  const db = await userClient();
  const { error } = await db.rpc("disconnect_wa_account", { p_business: current.businessId });
  if (error) return { error: error.message };
  revalidatePath("/app", "layout");
  return { success: "WhatsApp disconnected. Messages to the number will no longer be answered." };
}

// ───────────────────────── WhatsApp Flows (checkout form) ─────────────────────────
export async function createCheckoutFlow(): Promise<ActionResult> {
  const { current } = await requireRole("owner");
  const admin = adminClient();
  const { data: account } = await admin.from("wa_accounts").select("phone_number_id, waba_id").eq("business_id", current.businessId).eq("active", true).maybeSingle();
  if (!account) return { error: "Connect a WhatsApp number first." };
  let flowId: string;
  try {
    flowId = await publishCheckoutFlow({
      wabaId: account.waba_id,
      accessToken: await tokenFor(admin, account.phone_number_id, process.env.WHATSAPP_ACCESS_TOKEN),
      apiVersion: process.env.WHATSAPP_API_VERSION ?? "v23.0",
    });
  } catch (err) {
    return { error: (err as Error).message };
  }
  const { error } = await (await userClient()).rpc("set_checkout_flow", { p_business: current.businessId, p_flow_id: flowId });
  if (error) return { error: error.message };
  revalidatePath("/app/settings/whatsapp");
  return { success: "Checkout form published. Customers now see it when they check out." };
}

export async function saveCheckoutFlow(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  const { current } = await requireRole("owner");
  const flowId = str(form, "flow_id");
  if (flowId && !/^[A-Za-z0-9_-]{1,64}$/.test(flowId)) return { error: "The Flow ID is the number shown in WhatsApp Manager → Flows." };
  const { error } = await (await userClient()).rpc("set_checkout_flow", { p_business: current.businessId, p_flow_id: flowId });
  if (error) return { error: error.message };
  revalidatePath("/app/settings/whatsapp");
  return { success: flowId ? "Checkout form saved." : "Checkout form turned off. The bot asks the checkout questions one by one." };
}

// ───────────────────────── Facebook Messenger & Instagram ─────────────────────────
export async function connectSocial(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  const { current } = await requireRole("owner");
  const pageId = str(form, "page_id");
  const pageName = str(form, "page_name");
  const instagramId = str(form, "instagram_id");
  const instagramName = str(form, "instagram_name").replace(/^@/, "");
  const token = str(form, "access_token");
  if (!/^\d{5,30}$/.test(pageId)) return { error: "Page ID is the number under your Page's About → Page transparency (or in Meta Business Suite)." };
  if (instagramId && !/^\d{5,30}$/.test(instagramId)) return { error: "Instagram account ID should be digits only." };

  const db = await userClient();
  const { error } = await db.rpc("connect_social_account", {
    p_business: current.businessId,
    p_platform: "messenger",
    p_external_id: pageId,
    p_page_id: pageId,
    p_name: pageName,
    p_token: token || null,
  });
  if (error) return { error: error.message.includes("token is needed") ? "Paste the Page access token." : error.message };
  if (instagramId) {
    const { error: igErr } = await db.rpc("connect_social_account", {
      p_business: current.businessId,
      p_platform: "instagram",
      p_external_id: instagramId,
      p_page_id: pageId,
      p_name: instagramName ? `@${instagramName}` : "",
      p_token: token || null,
    });
    if (igErr) return { error: igErr.message.includes("token is needed") ? "Paste the Page access token." : igErr.message };
  } else {
    await db.rpc("disconnect_social_account", { p_business: current.businessId, p_platform: "instagram" });
  }
  revalidatePath("/app/settings/social");
  return { success: `Connected. Send a message to your Page${instagramId ? " and Instagram account" : ""} to test it; it will show in the Inbox.` };
}

export async function disconnectSocial(): Promise<ActionResult> {
  const { current } = await requireRole("owner");
  const db = await userClient();
  for (const platform of ["messenger", "instagram"]) {
    const { error } = await db.rpc("disconnect_social_account", { p_business: current.businessId, p_platform: platform });
    if (error) return { error: error.message };
  }
  revalidatePath("/app/settings/social");
  return { success: "Facebook and Instagram disconnected. Earlier chats stay in the Inbox." };
}

// ───────────────────────── Orange Money (customers pay the shop) ─────────────────────────
export async function connectOrangeMoney(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  const { current } = await requireRole("owner");
  if (current.country.code !== "BW") return { error: "Orange Money checkout is only available in Botswana." };
  const label = str(form, "label");
  const clientId = str(form, "client_id");
  const clientSecret = str(form, "client_secret");
  const merchantKey = str(form, "merchant_key");
  const any = clientId || clientSecret || merchantKey;
  if (any && !(clientId && clientSecret && merchantKey)) return { error: "Fill in all three: client ID, client secret and merchant key (or none, to keep the saved ones)." };
  if (any && [clientId, clientSecret, merchantKey].some((v) => v.length > 300 || /\s/.test(v))) return { error: "Those details don't look right: copy them again from Orange." };
  const db = await userClient();
  const { error } = await db.rpc("connect_payment_account", {
    p_business: current.businessId,
    p_provider: "orange_money",
    p_label: label,
    p_secret: any ? JSON.stringify({ client_id: clientId, client_secret: clientSecret, merchant_key: merchantKey }) : null,
  });
  if (error) return { error: error.message.includes("details are needed") ? "Enter the client ID, client secret and merchant key from Orange." : error.message };
  revalidatePath("/app/settings/payments");
  return { success: "Orange Money connected. “Pay now” links in WhatsApp messages now go to your Orange Money account." };
}

export async function disconnectOrangeMoney(): Promise<ActionResult> {
  const { current } = await requireRole("owner");
  const db = await userClient();
  const { error } = await db.rpc("disconnect_payment_account", { p_business: current.businessId, p_provider: "orange_money" });
  if (error) return { error: error.message };
  revalidatePath("/app/settings/payments");
  return { success: "Orange Money disconnected. Messages no longer include a “Pay now” link." };
}
