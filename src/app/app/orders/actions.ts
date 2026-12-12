"use server";
import { ALL_SALE_METHODS } from "@/lib/countries";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth/session";
import { userClient } from "@/lib/db/user";
import type { PaymentMethod } from "@/lib/engine/types";
import { parseMoney } from "@/lib/money";
import { acceptOrder, assignDriver, completeOrder, rejectOrder, updateOrderStatus, type OrderDeps, type OrderResult } from "@/lib/orders/service";
import { businessContacts } from "@/lib/whatsapp/business-messenger";
import type { ActionResult } from "@/components/action-form";

/** Dashboard order actions: same rules and customer messages as on WhatsApp. */

const METHODS: readonly string[] = ALL_SALE_METHODS;

async function prepare(form: FormData) {
  const session = await getSession();
  const orderId = String(form.get("id") ?? "");
  // RLS: the order must belong to one of the user's shops, and to the current one
  const db = await userClient();
  const { data } = await db.from("orders").select("id").eq("id", orderId).eq("business_id", session.current.businessId).maybeSingle();
  if (!data) return null;
  const contacts = await businessContacts(session.current.businessId);
  const deps: OrderDeps = {
    repo: contacts.repo,
    businessId: session.current.businessId,
    shopName: session.current.businessName,
    currency: session.current.currency,
    now: new Date(),
    sendTo: contacts.sendTo,
    sendFileTo: contacts.sendFileTo,
  };
  return { deps, orderId, userId: session.current.userId };
}

function done(r: OrderResult): ActionResult {
  if (!r.ok) return { error: r.message };
  revalidatePath("/app");
  // The order moves to another section after an action, so show the result at the top of the page.
  redirect(`/app/orders?done=${encodeURIComponent(r.message.replace(/\*/g, ""))}`);
}

export async function accept(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  const p = await prepare(form);
  if (!p) return { error: "Order not found." };
  const raw = String(form.get("fee") ?? "").trim();
  const fee = raw === "" ? null : parseMoney(raw, p.deps.currency);
  if (raw !== "" && fee === null) return { error: "Delivery fee must be an amount, e.g. 150 (or 0 for free)." };
  return done(await acceptOrder(p.deps, p.orderId, p.userId, fee));
}

export async function reject(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  const p = await prepare(form);
  if (!p) return { error: "Order not found." };
  const reason = String(form.get("reason") ?? "").trim();
  if (reason.length < 3) return { error: "Give a reason. The customer will see it." };
  return done(await rejectOrder(p.deps, p.orderId, p.userId, reason));
}

export async function setStatus(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  const p = await prepare(form);
  if (!p) return { error: "Order not found." };
  const status = String(form.get("status") ?? "");
  if (!["ready", "out_for_delivery", "cancelled"].includes(status)) return { error: "Unknown status." };
  return done(await updateOrderStatus(p.deps, p.orderId, status as "ready" | "out_for_delivery" | "cancelled"));
}

export async function complete(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  const p = await prepare(form);
  if (!p) return { error: "Order not found." };
  const method = String(form.get("method") ?? "");
  if (!METHODS.includes(method)) return { error: "Choose how the customer paid." };
  return done(await completeOrder(p.deps, p.orderId, p.userId, method as PaymentMethod));
}

export async function assign(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  const p = await prepare(form);
  if (!p) return { error: "Order not found." };
  const driverId = String(form.get("driver") ?? "");
  const driver = (await p.deps.repo.staffToAlert(p.deps.businessId, ["driver"])).find((d) => d.userId === driverId);
  if (!driver) return { error: "Choose a driver." };
  return done(await assignDriver(p.deps, p.orderId, driver));
}
