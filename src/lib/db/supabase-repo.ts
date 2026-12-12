import "server-only";
import { accessFor, aiAllowed, type SubscriptionStatus } from "@/lib/billing/access";
import { usageMonth } from "@/lib/billing/usage";
import type { SupabaseClient } from "@supabase/supabase-js";
import { contentText, displayWaId, isPhoneWaId, type InboundMessage } from "@/lib/whatsapp/inbound";
import type { OutboundMessage } from "@/lib/whatsapp/outbound";
import type { Earlier, PaymentTarget } from "@/lib/payments/proof-match";
import type { BookingInfo, Business, BusinessType, Conversation, JobInfo, ProofInfo, ConversationState, LaybyInfo, OrderInfo, Party, ProductMatch, Repo, Role, StaffUser } from "@/lib/engine/types";
import { localDate, normaliseHours } from "@/lib/bookings/slots";
import { country } from "@/lib/countries";
import { GROUP_RULE_COLS, toPosition, toRules, type Rate } from "@/lib/groups/rows";
import type { InvoiceData } from "@/lib/pdf/invoice";
import { getGateway } from "@/lib/payments/gateway";
import { orangeConfigFor, startOrangePayment } from "@/lib/payments/orange-money-service";

const UNIQUE_VIOLATION = "23505";

function fail(op: string, error: { message: string } | null): never {
  throw new Error(`${op}: ${error?.message ?? "unknown error"}`);
}

function outboundText(msg: OutboundMessage): string {
  switch (msg.type) {
    case "text":
      return msg.text;
    case "buttons":
    case "list":
    case "location_request":
    case "flow":
      return msg.body;
    case "document":
      return `[document ${msg.filename}]`;
    case "template": {
      const params = (msg.components ?? []).flatMap((c) => c.parameters.map((p) => p.text));
      return `[template ${msg.name}] ${params.join(" | ")}`.trim();
    }
  }
}

const ORDER_SELECT =
  "id, order_no, status, fulfilment, delivery_area, delivery_address, delivery_lat, delivery_lng, delivery_fee, items_total, total, customer_id, created_at, reject_reason, sale_id, driver_id, paid_online, customers(name, wa_id), driver:business_users!orders_driver_id_fkey(name), order_items(description, qty, unit_price, line_total, id)";

interface OrderRow {
  id: string;
  order_no: string;
  status: OrderInfo["status"];
  fulfilment: OrderInfo["fulfilment"];
  delivery_area: string | null;
  delivery_address: string | null;
  delivery_lat: number | null;
  delivery_lng: number | null;
  driver_id: string | null;
  driver: unknown;
  delivery_fee: number;
  items_total: number;
  total: number;
  customer_id: string;
  created_at: string;
  reject_reason: string | null;
  sale_id: string | null;
  paid_online: boolean;
  customers: unknown;
  order_items: unknown;
}

function toOrder(r: OrderRow): OrderInfo {
  const c = r.customers as { name: string; wa_id: string | null } | null;
  const items = (r.order_items as { description: string; qty: number; unit_price: number; line_total: number; id: number }[])
    .sort((a, b) => a.id - b.id)
    .map((i) => ({ description: i.description, qty: Number(i.qty), unitPrice: Number(i.unit_price), lineTotal: Number(i.line_total) }));
  return {
    id: r.id,
    orderNo: r.order_no,
    status: r.status,
    fulfilment: r.fulfilment,
    deliveryArea: r.delivery_area,
    deliveryAddress: r.delivery_address,
    deliveryLat: r.delivery_lat,
    deliveryLng: r.delivery_lng,
    driverId: r.driver_id,
    driverName: (r.driver as { name: string } | null)?.name ?? null,
    deliveryFee: Number(r.delivery_fee),
    itemsTotal: Number(r.items_total),
    total: Number(r.total),
    customerId: r.customer_id,
    customerName: c?.name ?? "Customer",
    customerWaId: c?.wa_id ?? null,
    createdAt: r.created_at,
    rejectReason: r.reject_reason,
    saleId: r.sale_id,
    paidOnline: r.paid_online,
    items,
  };
}

const LAYBY_SELECT = "id, layby_no, status, total, paid, due_date, customer_id, customers(name, wa_id), layby_items(description, qty, id)";

function toLayby(r: Record<string, unknown>): LaybyInfo {
  const c = r.customers as { name: string; wa_id: string | null } | null;
  return {
    id: r.id as string,
    laybyNo: r.layby_no as string,
    status: r.status as LaybyInfo["status"],
    total: Number(r.total),
    paid: Number(r.paid),
    dueDate: r.due_date as string,
    customerId: r.customer_id as string,
    customerName: c?.name ?? "Customer",
    customerWaId: c?.wa_id ?? null,
    items: (r.layby_items as { description: string; qty: number; id: number }[]).sort((a, b) => a.id - b.id).map((i) => ({ description: i.description, qty: Number(i.qty) })),
  };
}

export const BOOKING_SELECT =
  "id, booking_no, status, service_id, staff_id, starts_at, ends_at, price, deposit, deposit_paid, hold_until, customer_id, products(name), business_users!bookings_staff_id_fkey(name), customers(name, wa_id)";

export function toBooking(r: Record<string, unknown>): BookingInfo {
  const one = <T,>(v: unknown) => (Array.isArray(v) ? v[0] : v) as T | null;
  return {
    id: r.id as string,
    bookingNo: r.booking_no as string,
    status: r.status as BookingInfo["status"],
    serviceId: r.service_id as string,
    serviceName: one<{ name: string }>(r.products)?.name ?? "Service",
    staffId: (r.staff_id as string | null) ?? null,
    staffName: one<{ name: string }>(r.business_users)?.name ?? null,
    startsAt: r.starts_at as string,
    endsAt: r.ends_at as string,
    price: Number(r.price),
    deposit: Number(r.deposit),
    depositPaid: Number(r.deposit_paid),
    holdUntil: (r.hold_until as string | null) ?? null,
    customerId: r.customer_id as string,
    customerName: one<{ name: string }>(r.customers)?.name ?? "Customer",
    customerWaId: one<{ wa_id: string | null }>(r.customers)?.wa_id ?? null,
  };
}

export const JOB_SELECT =
  "id, job_no, status, item, item_ref, problem, promised_on, staff_id, customer_id, paid, created_at, business_users!job_cards_staff_id_fkey(name), customers(name, wa_id), job_card_lines(id, kind, description, qty, unit_price)";

export function toJob(r: Record<string, unknown>, total: number): JobInfo {
  const one = <T,>(v: unknown) => (Array.isArray(v) ? v[0] : v) as T | null;
  const lines = ((r.job_card_lines as { id: number; kind: "part" | "labour"; description: string; qty: number; unit_price: number }[] | null) ?? []).sort((a, b) => a.id - b.id);
  return {
    id: r.id as string,
    jobNo: r.job_no as string,
    status: r.status as JobInfo["status"],
    item: r.item as string,
    itemRef: (r.item_ref as string | null) ?? null,
    problem: (r.problem as string | null) ?? null,
    promisedOn: (r.promised_on as string | null) ?? null,
    staffId: (r.staff_id as string | null) ?? null,
    staffName: one<{ name: string }>(r.business_users)?.name ?? null,
    customerId: r.customer_id as string,
    customerName: one<{ name: string }>(r.customers)?.name ?? "Customer",
    customerWaId: one<{ wa_id: string | null }>(r.customers)?.wa_id ?? null,
    lines: lines.map((l) => ({ kind: l.kind, description: l.description, qty: Number(l.qty), unitPrice: Number(l.unit_price) })),
    total,
    paid: Number(r.paid),
    createdAt: r.created_at as string,
  };
}

export const PROOF_SELECT =
  "id, status, customer_id, amount, method, reference, kind, target_id, target_label, warnings, confirmed_amount, created_at, customers(name, wa_id)";

export function toProof(r: Record<string, unknown>): ProofInfo {
  const c = (Array.isArray(r.customers) ? r.customers[0] : r.customers) as { name: string; wa_id: string | null } | null;
  return {
    id: r.id as string,
    status: r.status as ProofInfo["status"],
    customerId: r.customer_id as string,
    customerName: c?.name ?? "Customer",
    customerWaId: c?.wa_id ?? null,
    amount: r.amount === null ? null : Number(r.amount),
    method: (r.method as ProofInfo["method"]) ?? null,
    reference: (r.reference as string | null) ?? null,
    kind: (r.kind as ProofInfo["kind"]) ?? null,
    targetId: (r.target_id as string | null) ?? null,
    targetLabel: (r.target_label as string | null) ?? null,
    warnings: (r.warnings as string[] | null) ?? [],
    confirmedAmount: r.confirmed_amount === null ? null : Number(r.confirmed_amount),
    createdAt: r.created_at as string,
  };
}

/** Jobs with their totals (VAT included). */
export async function loadJobs(db: SupabaseClient, rows: Record<string, unknown>[]): Promise<JobInfo[]> {
  if (rows.length === 0) return [];
  const { data, error } = await db.from("job_card_totals").select("job_id, total").in("job_id", rows.map((r) => r.id as string));
  if (error) throw new Error(`job totals: ${error.message}`);
  const totals = new Map((data ?? []).map((t) => [t.job_id as string, Number(t.total)]));
  return rows.map((r) => toJob(r, totals.get(r.id as string) ?? 0));
}

/** The engine's Repo, backed by Supabase with the service-role client. */
const BUSINESS_COLS = "id, name, welcome_message, business_type, country, plan, status, trial_ends_at, paid_until, plans(ai_calls)";
interface BusinessRow {
  id: string;
  name: string;
  welcome_message: string | null;
  business_type: BusinessType;
  country: string;
  plan: string;
  status: SubscriptionStatus;
  trial_ends_at: string;
  paid_until: string | null;
  plans: { ai_calls: number | null } | null;
}

export function supabaseRepo(db: SupabaseClient): Repo {
  /** A business as the engine needs it: paused or not, and whether its AI allowance is used up. */
  async function toBusiness(b: BusinessRow, checkoutFlowId: string | null): Promise<Business> {
    const access = accessFor({ plan: b.plan, status: b.status, trialEndsAt: b.trial_ends_at, paidUntil: b.paid_until });
    const aiLimit = b.plans?.ai_calls ?? null;
    let used = 0;
    if (aiLimit !== null) {
      const { data: u, error: uErr } = await db.from("usage_monthly").select("ai_calls").eq("business_id", b.id).eq("month", usageMonth()).maybeSingle();
      if (uErr) fail("business usage", uErr);
      used = u?.ai_calls ?? 0;
    }
    return {
      id: b.id,
      name: b.name,
      welcomeMessage: b.welcome_message,
      paused: access.blocked,
      aiAllowed: aiAllowed(used, aiLimit),
      checkoutFlowId,
      businessType: b.business_type,
      country: country(b.country),
    };
  }

  return {
    async findAccount(phoneNumberId) {
      const { data, error } = await db
        .from("wa_accounts")
        .select(`phone_number_id, token_secret_id, checkout_flow_id, businesses(${BUSINESS_COLS})`)
        .eq("phone_number_id", phoneNumberId)
        .eq("active", true)
        .maybeSingle();
      if (error) fail("findAccount", error);
      if (!data) return null;
      return {
        business: await toBusiness(data.businesses as unknown as BusinessRow, (data.checkout_flow_id as string | null) ?? null),
        account: { phoneNumberId: data.phone_number_id, tokenSecretId: data.token_secret_id },
      };
    },

    async staffMemberships(phoneE164, userId) {
      if (!phoneE164 && !userId) return [];
      const who = [phoneE164 && `phone.eq.${phoneE164}`, userId && `wa_user_id.eq.${userId}`].filter(Boolean).join(",");
      const { data, error } = await db
        .from("business_users")
        .select(`id, name, role, businesses(${BUSINESS_COLS}, wa_accounts(checkout_flow_id, active))`)
        .eq("active", true)
        .or(who)
        .order("created_at");
      if (error) fail("staffMemberships", error);
      const out: { business: Business; staff: StaffUser }[] = [];
      for (const m of data ?? []) {
        const b = m.businesses as unknown as BusinessRow & { wa_accounts: { checkout_flow_id: string | null; active: boolean }[] };
        if (out.some((o) => o.business.id === b.id)) continue;
        const flow = b.wa_accounts?.find((a) => a.active)?.checkout_flow_id ?? null;
        out.push({ business: await toBusiness(b, flow), staff: { id: m.id, name: m.name, role: m.role as Role } });
      }
      return out;
    },

    async officeChoice(waId) {
      const { data, error } = await db.from("office_choices").select("business_id").eq("wa_id", waId).maybeSingle();
      if (error) fail("officeChoice", error);
      return data?.business_id ?? null;
    },

    async setOfficeChoice(waId, businessId) {
      const { error } = await db.from("office_choices").upsert({ wa_id: waId, business_id: businessId, updated_at: new Date().toISOString() });
      if (error) fail("setOfficeChoice", error);
    },

    async businessAccount(businessId) {
      const { data, error } = await db.from("wa_accounts").select("phone_number_id, token_secret_id").eq("business_id", businessId).eq("active", true).maybeSingle();
      if (error) fail("businessAccount", error);
      return data ? { phoneNumberId: data.phone_number_id, tokenSecretId: data.token_secret_id } : null;
    },

    async createQuickProduct(businessId, name, price) {
      const cols = "id, name, unit, sell_price";
      const { data: existing } = await db.from("products").select(cols).eq("business_id", businessId).ilike("name", name.replace(/[%_\\]/g, "\\$&")).eq("active", true).limit(1).maybeSingle();
      let row = existing;
      if (!row) {
        const { data, error } = await db.from("products").insert({ business_id: businessId, name, unit: "each", sell_price: price, track_stock: false }).select(cols).single();
        if (error || !data) fail("createQuickProduct", error ?? { message: "no row" });
        row = data!;
      }
      return { id: row.id, name: row.name, unit: row.unit, price: Number(row.sell_price), onHand: 0, available: 0, reorderLevel: 0, trackStock: false };
    },

    async requestStockAlert(businessId, customerId, productId) {
      const { error } = await db.from("stock_alerts").insert({ business_id: businessId, customer_id: customerId, product_id: productId });
      if (error?.code === UNIQUE_VIOLATION) return false;
      if (error) fail("requestStockAlert", error);
      return true;
    },

    async dueStockAlerts(businessId) {
      await db.rpc("expire_stock_alerts", { p_business: businessId });
      const { data, error } = await db.rpc("due_stock_alerts", { p_business: businessId });
      if (error) fail("dueStockAlerts", error);
      return ((data ?? []) as {
        alert_id: string; customer_id: string; customer_name: string; wa_id: string; last_inbound_at: string | null;
        product_id: string; product_name: string; unit: string; price: number;
      }[]).map((r) => ({
        alertId: r.alert_id,
        customerId: r.customer_id,
        customerName: r.customer_name,
        waId: r.wa_id,
        lastInboundAt: r.last_inbound_at,
        productId: r.product_id,
        productName: r.product_name,
        unit: r.unit,
        price: Number(r.price),
      }));
    },

    async markStockAlertsNotified(alertIds) {
      const { error } = await db.from("stock_alerts").update({ notified_at: new Date().toISOString() }).in("id", alertIds);
      if (error) fail("markStockAlertsNotified", error);
    },

    async lastPurchase(businessId, customerId) {
      const [orders, sales] = await Promise.all([
        db.from("orders").select("order_no, created_at, order_items(product_id, description, qty)").eq("business_id", businessId).eq("customer_id", customerId)
          .not("status", "in", "(rejected,cancelled)").order("created_at", { ascending: false }).limit(1).maybeSingle(),
        db.from("sales").select("invoice_no, created_at, sale_items(product_id, description, qty)").eq("business_id", businessId).eq("customer_id", customerId)
          .eq("status", "completed").eq("kind", "sale").order("created_at", { ascending: false }).limit(1).maybeSingle(),
      ]);
      if (orders.error) fail("lastPurchase", orders.error);
      if (sales.error) fail("lastPurchase", sales.error);
      type Line = { product_id: string; description: string; qty: number };
      const o = orders.data as { order_no: string; created_at: string; order_items: Line[] } | null;
      const sl = sales.data as { invoice_no: string; created_at: string; sale_items: Line[] } | null;
      // an order becomes a sale when it's completed: prefer whichever is newer
      const pick = o && (!sl || o.created_at >= sl.created_at) ? { ref: o.order_no, date: o.created_at, lines: o.order_items } : sl ? { ref: sl.invoice_no, date: sl.created_at, lines: sl.sale_items } : null;
      if (!pick) return null;
      const ids = [...new Set(pick.lines.map((l) => l.product_id))];
      const { data: live } = await db.from("products").select("id, name").in("id", ids).eq("active", true).eq("show_in_shop", true);
      const names = new Map((live ?? []).map((p) => [p.id, p.name]));
      const qty = new Map<string, number>();
      for (const l of pick.lines) if (names.has(l.product_id)) qty.set(l.product_id, (qty.get(l.product_id) ?? 0) + Number(l.qty));
      return { ref: pick.ref, date: pick.date, items: [...qty].map(([productId, q]) => ({ productId, name: names.get(productId)!, qty: q })) };
    },

    async recordAiUsage(businessId) {
      const { error } = await db.rpc("bump_usage", { p_business: businessId, p_kind: "ai_calls", p_n: 1 });
      if (error) fail("recordAiUsage", error);
    },

    async logInbound(businessId, msg: InboundMessage, party: Party | null, conversationId?: string) {
      const { error } = await db.from("wa_messages").insert({
        wa_message_id: msg.messageId,
        business_id: businessId,
        conversation_id: conversationId ?? null,
        user_id: party?.kind === "staff" ? party.user.id : null,
        direction: "in",
        phone: msg.from,
        body: contentText(msg.content),
        payload: msg.raw,
      });
      if (error?.code === UNIQUE_VIOLATION) return false;
      if (error) fail("logInbound", error);
      return true;
    },

    async setInboundText(waMessageId, text) {
      await db.from("wa_messages").update({ body: text }).eq("wa_message_id", waMessageId);
    },

    async findStaff(businessId, phoneE164, userId) {
      const cols = "id, name, role, wa_user_id";
      if (phoneE164) {
        const { data, error } = await db.from("business_users").select(cols).eq("business_id", businessId).eq("phone", phoneE164).eq("active", true).maybeSingle();
        if (error) fail("findStaff", error);
        if (data) {
          if (userId && data.wa_user_id !== userId) {
            // remember their user id, so we still know them if they later hide their number
            await db.from("business_users").update({ wa_user_id: userId }).eq("id", data.id).then(() => undefined, () => undefined);
          }
          return { id: data.id, name: data.name, role: data.role };
        }
      }
      if (!userId) return null;
      const { data, error } = await db.from("business_users").select(cols).eq("business_id", businessId).eq("wa_user_id", userId).eq("active", true).maybeSingle();
      if (error) fail("findStaff", error);
      return data ? { id: data.id, name: data.name, role: data.role } : null;
    },

    async linkStaffByCode(businessId, code, userId) {
      const { data: id, error } = await db.rpc("link_staff_by_code", { p_business: businessId, p_code: code, p_user_id: userId });
      if (error) fail("linkStaffByCode", error);
      if (!id) return null;
      const { data } = await db.from("business_users").select("id, name, role").eq("id", id).single();
      return data;
    },

    async changeWaUserId(businessId, previousUserId, userId, phone) {
      const { error } = await db.rpc("change_wa_user_id", { p_business: businessId, p_previous: previousUserId, p_current: userId, p_new_phone: phone });
      if (error) fail("changeWaUserId", error);
    },

    async getOrCreateCustomer(businessId, waId, profileName, userId) {
      const isPhone = isPhoneWaId(waId);
      const find = async () => {
        const byAddress = await db.from("customers").select("id, name, wa_id, wa_user_id").eq("business_id", businessId).eq("wa_id", waId).maybeSingle();
        if (byAddress.error) fail("getOrCreateCustomer", byAddress.error);
        if (byAddress.data || !userId) return byAddress.data;
        const byUser = await db.from("customers").select("id, name, wa_id, wa_user_id").eq("business_id", businessId).eq("wa_user_id", userId).maybeSingle();
        if (byUser.error) fail("getOrCreateCustomer", byUser.error);
        return byUser.data;
      };
      const existing = await find();
      if (existing) {
        const patch: Record<string, unknown> = { last_seen_at: new Date().toISOString() };
        if (userId && existing.wa_user_id !== userId) patch.wa_user_id = userId;
        // they were only known by user id and now their number is visible: switch to the phone
        if (isPhone && existing.wa_id !== waId && !isPhoneWaId(existing.wa_id)) Object.assign(patch, { wa_id: waId, phone: `+${waId}` });
        await db.from("customers").update(patch).eq("id", existing.id).then(() => undefined, () => undefined);
        return { id: existing.id, name: existing.name };
      }
      const created = await db
        .from("customers")
        .insert({
          business_id: businessId,
          wa_id: waId,
          wa_user_id: userId ?? null,
          phone: isPhone ? `+${waId}` : null,
          name: profileName?.trim() || displayWaId(waId),
          source: "whatsapp",
          last_seen_at: new Date().toISOString(),
        })
        .select("id, name")
        .single();
      if (created.error?.code === UNIQUE_VIOLATION) {
        // Two messages from a new customer arrived at once; the other request created the row.
        const again = await find();
        if (again) return { id: again.id, name: again.name };
      }
      if (created.error) fail("getOrCreateCustomer", created.error);
      return created.data!;
    },

    async getOrCreateConversation(businessId, waId, party, userId) {
      const cols = "id, mode, state, wa_id, wa_user_id";
      const find = async () => {
        const byAddress = await db.from("conversations").select(cols).eq("business_id", businessId).eq("wa_id", waId).maybeSingle();
        if (byAddress.error) fail("getOrCreateConversation", byAddress.error);
        if (byAddress.data || !userId) return byAddress.data;
        const byUser = await db.from("conversations").select(cols).eq("business_id", businessId).eq("wa_user_id", userId).maybeSingle();
        if (byUser.error) fail("getOrCreateConversation", byUser.error);
        return byUser.data;
      };
      const link = {
        customer_id: party.kind === "customer" ? party.customer.id : null,
        user_id: party.kind === "staff" ? party.user.id : null,
      };
      let row = await find();
      if (row) {
        const patch: Record<string, unknown> = { ...link };
        if (userId && row.wa_user_id !== userId) patch.wa_user_id = userId;
        if (isPhoneWaId(waId) && row.wa_id !== waId && !isPhoneWaId(row.wa_id)) patch.wa_id = waId;
        const { error } = await db.from("conversations").update(patch).eq("id", row.id);
        if (error) fail("getOrCreateConversation", error);
      } else {
        const created = await db.from("conversations").insert({ business_id: businessId, wa_id: waId, wa_user_id: userId ?? null, ...link }).select(cols).single();
        if (created.error?.code === UNIQUE_VIOLATION) row = await find();
        else if (created.error) fail("getOrCreateConversation", created.error);
        else row = created.data;
        if (!row) fail("getOrCreateConversation", { message: "conversation vanished" });
      }
      return { id: row!.id, mode: row!.mode, state: (row!.state ?? {}) as ConversationState } satisfies Conversation;
    },

    async updateConversation(conversationId, patch) {
      const now = new Date().toISOString();
      const update: Record<string, unknown> = { updated_at: now };
      if (patch.mode) update.mode = patch.mode;
      if (patch.state) update.state = patch.state;
      if (patch.inbound) update.last_inbound_at = now;
      const { error } = await db.from("conversations").update(update).eq("id", conversationId);
      if (error) fail("updateConversation", error);
      if (patch.inbound) {
        // unread counter for the inbox; a failure here must not break message handling
        await db.rpc("increment_unread", { p_conversation: conversationId }).then(() => undefined, () => undefined);
      }
    },

    async logOutbound(businessId, conversationId, to, msg, waMessageId, sentBy) {
      const { error } = await db.from("wa_messages").insert({
        sent_by: sentBy ?? null,
        wa_message_id: waMessageId ?? null,
        business_id: businessId,
        conversation_id: conversationId,
        direction: "out",
        phone: to,
        body: outboundText(msg),
        payload: msg,
        status: waMessageId ? "sent" : "failed",
      });
      if (error) fail("logOutbound", error);
    },

    async matchProducts(businessId, query, opts) {
      const { data: matches, error } = await db.rpc("match_products", {
        p_business: businessId,
        p_query: query,
        p_limit: 5,
      });
      if (error) fail("matchProducts", error);
      const ids = (matches as { id: string }[]).map((m) => m.id);
      if (ids.length === 0) return [];

      const [products, stock] = await Promise.all([
        db.from("products").select("id, name, unit, sell_price, show_in_shop, track_stock").in("id", ids),
        db.from("product_stock").select("product_id, on_hand, available, reorder_level").in("product_id", ids),
      ]);
      if (products.error) fail("matchProducts/products", products.error);
      if (stock.error) fail("matchProducts/stock", stock.error);

      const byId = new Map(products.data.map((p) => [p.id, p]));
      const stockById = new Map(stock.data.map((s) => [s.product_id, s]));
      return ids
        .map((id): (ProductMatch & { showInShop: boolean }) | null => {
          const p = byId.get(id);
          const s = stockById.get(id);
          if (!p) return null;
          return {
            id,
            name: p.name,
            unit: p.unit,
            price: Number(p.sell_price),
            onHand: Number(s?.on_hand ?? 0),
            available: Number(s?.available ?? 0),
            reorderLevel: Number(s?.reorder_level ?? 0),
            trackStock: p.track_stock,
            showInShop: p.show_in_shop,
          };
        })
        .filter((m): m is ProductMatch & { showInShop: boolean } => m !== null && (!opts?.shopOnly || m.showInShop));
    },

    async listCategories(businessId) {
      const { data, error } = await db
        .from("categories")
        .select("id, name")
        .eq("business_id", businessId)
        .order("sort_order")
        .order("name");
      if (error) fail("listCategories", error);
      return data;
    },

    async shopProducts(businessId, categoryId) {
      const { data, error } = await db.rpc("shop_products", {
        p_business: businessId,
        p_category: categoryId ?? null,
      });
      if (error) fail("shopProducts", error);
      return (data as { id: string; name: string; unit: string; price: number; available: number }[]).map((p) => ({
        id: p.id,
        name: p.name,
        unit: p.unit,
        price: Number(p.price),
        available: Number(p.available),
      }));
    },

    async recentMessages(conversationId, limit) {
      const { data, error } = await db
        .from("wa_messages")
        .select("direction, body, created_at, id")
        .eq("conversation_id", conversationId)
        .order("created_at", { ascending: false })
        .order("id", { ascending: false })
        .limit(limit);
      if (error) fail("recentMessages", error);
      return data.reverse().map((m) => ({ direction: m.direction as "in" | "out", text: m.body ?? "" }));
    },

    async catalogue(businessId) {
      const { data, error } = await db
        .from("products")
        .select("name, unit")
        .eq("business_id", businessId)
        .eq("active", true)
        .eq("track_stock", true)
        .order("name")
        .limit(1000);
      if (error) fail("catalogue", error);
      return data;
    },

    async stockLevels(productIds) {
      if (productIds.length === 0) return [];
      const { data, error } = await db
        .from("product_stock")
        .select("product_id, name, unit, available, reorder_level, low_stock, track_stock")
        .in("product_id", productIds);
      if (error) fail("stockLevels", error);
      return data
        .filter((r) => r.track_stock)
        .map((r) => ({
          productId: r.product_id,
          name: r.name,
          unit: r.unit,
          available: Number(r.available),
          reorderLevel: Number(r.reorder_level),
          lowStock: Boolean(r.low_stock),
        }));
    },

    async lowStock(businessId, limit) {
      const { data, error } = await db
        .from("product_stock")
        .select("product_id, name, unit, available, reorder_level, low_stock")
        .eq("business_id", businessId)
        .eq("low_stock", true)
        .order("available")
        .limit(limit);
      if (error) fail("lowStock", error);
      return data.map((r) => ({
        productId: r.product_id,
        name: r.name,
        unit: r.unit,
        available: Number(r.available),
        reorderLevel: Number(r.reorder_level),
        lowStock: true,
      }));
    },

    async shopSettings(businessId) {
      const { data, error } = await db
        .from("businesses")
        .select("vat_registered, vat_rate_bp, prices_include_vat, max_discount_bp, timezone, credit_approval_limit, require_order_approval, delivery_areas")
        .eq("id", businessId)
        .single();
      if (error) fail("shopSettings", error);
      return {
        vatRegistered: data.vat_registered,
        vatRateBp: data.vat_rate_bp,
        pricesIncludeVat: data.prices_include_vat,
        maxDiscountBp: data.max_discount_bp,
        timezone: data.timezone,
        creditApprovalLimit: Number(data.credit_approval_limit),
        requireOrderApproval: data.require_order_approval,
        deliveryAreas: ((data.delivery_areas ?? []) as { name: string; fee: number }[]).map((a) => ({ name: a.name, fee: Number(a.fee) })),
      };
    },

    async matchCustomers(businessId, query) {
      const { data, error } = await db.rpc("match_customers", { p_business: businessId, p_query: query, p_limit: 6 });
      if (error) fail("matchCustomers", error);
      return (data as { id: string; name: string; phone: string | null; score: number }[]).map((c) => ({ ...c, score: Number(c.score) }));
    },

    async tradePrices(customerId, productIds) {
      if (!productIds.length) return {};
      const { data: c, error } = await db.from("customers").select("trade").eq("id", customerId).maybeSingle();
      if (error) fail("tradePrices", error);
      if (!c?.trade) return {};
      const { data, error: pErr } = await db.from("products").select("id, trade_price").in("id", productIds).not("trade_price", "is", null);
      if (pErr) fail("tradePrices", pErr);
      return Object.fromEntries((data ?? []).map((p) => [p.id, Number(p.trade_price)]));
    },

    async createCustomer(businessId, name) {
      const { data, error } = await db
        .from("customers")
        .insert({ business_id: businessId, name, source: "manual" })
        .select("id, name")
        .single();
      if (error) fail("createCustomer", error);
      return data;
    },

    async customerBalance(customerId) {
      const { data, error } = await db
        .from("customer_balances")
        .select("balance, credit_limit")
        .eq("customer_id", customerId)
        .single();
      if (error) fail("customerBalance", error);
      return { balance: Number(data.balance), creditLimit: Number(data.credit_limit) };
    },

    async topDebtors(businessId, limit) {
      const { data, error } = await db
        .from("customer_balances")
        .select("name, balance, oldest_unpaid")
        .eq("business_id", businessId)
        .gt("balance", 0)
        .order("balance", { ascending: false })
        .limit(limit);
      if (error) fail("topDebtors", error);
      return data.map((d) => ({ name: d.name, balance: Number(d.balance), oldestUnpaid: d.oldest_unpaid }));
    },

    async getPending(userId) {
      const { data, error } = await db
        .from("pending_actions")
        .select("kind, payload, expires_at")
        .eq("user_id", userId)
        .maybeSingle();
      if (error) fail("getPending", error);
      return data ? { kind: data.kind, payload: data.payload, expiresAt: new Date(data.expires_at) } : null;
    },

    async savePending(businessId, userId, kind, payload) {
      const { error } = await db.from("pending_actions").upsert(
        {
          business_id: businessId,
          user_id: userId,
          kind,
          payload,
          expires_at: new Date(Date.now() + 15 * 60_000).toISOString(),
          created_at: new Date().toISOString(),
        },
        { onConflict: "user_id" },
      );
      if (error) fail("savePending", error);
    },

    async clearPending(userId) {
      const { error } = await db.from("pending_actions").delete().eq("user_id", userId);
      if (error) fail("clearPending", error);
    },

    async createSale({ businessId, userId, customerId, method, items }) {
      const { data, error } = await db.rpc("create_sale", {
        p_business: businessId,
        p_user: userId,
        p_customer: customerId,
        p_method: method,
        p_items: items.map((i) => ({
          product_id: i.productId,
          qty: i.qty,
          ...(i.unitPrice !== null && { unit_price: i.unitPrice }),
        })),
        p_channel: "whatsapp",
      });
      if (error) fail("createSale", error);
      const sale = data as { id: string; invoice_no: string; total: number };
      return { id: sale.id, invoiceNo: sale.invoice_no, total: Number(sale.total) };
    },

    async recordPayment({ businessId, userId, customerId, amount, method }) {
      const { data, error } = await db.rpc("record_payment", {
        p_business: businessId,
        p_user: userId,
        p_customer: customerId,
        p_amount: amount,
        p_method: method,
      });
      if (error) fail("recordPayment", error);
      return { receiptNo: (data as { receipt_no: string }).receipt_no };
    },

    async stockIn({ businessId, userId, productId, qty, unitCost, supplier }) {
      const { error } = await db.rpc("stock_in", {
        p_business: businessId,
        p_user: userId,
        p_product: productId,
        p_qty: qty,
        p_unit_cost: unitCost,
        p_supplier: supplier,
      });
      if (error) fail("stockIn", error);
    },

    async invoiceData(saleId) {
      const { data, error } = await db.rpc("invoice_data", { p_sale: saleId });
      if (error) fail("invoiceData", error);
      return data as InvoiceData;
    },

    async salesSummary(businessId, from, to) {
      const { data, error } = await db.rpc("sales_summary", {
        p_business: businessId,
        p_from: from.toISOString(),
        p_to: to.toISOString(),
      });
      if (error) fail("salesSummary", error);
      const r = (data as Record<string, number>[])[0] ?? {};
      return {
        count: Number(r.sales_count ?? 0),
        revenue: Number(r.revenue ?? 0),
        vat: Number(r.vat ?? 0),
        grossProfit: Number(r.gross_profit ?? 0),
        creditSales: Number(r.credit_sales ?? 0),
      };
    },

    async topProducts(businessId, from, to, limit) {
      const { data, error } = await db.rpc("top_products", {
        p_business: businessId,
        p_from: from.toISOString(),
        p_to: to.toISOString(),
        p_limit: limit,
      });
      if (error) fail("topProducts", error);
      return (data as { name: string; qty: number; revenue: number }[]).map((t) => ({
        name: t.name,
        qty: Number(t.qty),
        revenue: Number(t.revenue),
      }));
    },

    async createQuote({ businessId, userId, customerId, customerName, items }) {
      const { data, error } = await db.rpc("create_quote", {
        p_business: businessId,
        p_user: userId,
        p_customer: customerId,
        p_customer_name: customerName,
        p_items: items.map((i) => ({ product_id: i.productId, qty: i.qty, ...(i.unitPrice !== null && { unit_price: i.unitPrice }) })),
      });
      if (error) fail("createQuote", error);
      const q = data as { id: string; quote_no: string; total: number; valid_until: string };
      return { id: q.id, quoteNo: q.quote_no, total: Number(q.total), validUntil: q.valid_until };
    },

    async quoteData(quoteId) {
      const { data, error } = await db.rpc("quote_data", { p_quote: quoteId });
      if (error) fail("quoteData", error);
      return data as InvoiceData;
    },

    async findQuote(businessId, quoteNo) {
      const { data, error } = await db
        .from("quotations")
        .select("id, quote_no, status, total, valid_until, customer_id, customer_name, customers(name), quotation_items(description, qty, unit_price, line_total, id)")
        .eq("business_id", businessId)
        .eq("quote_no", quoteNo)
        .maybeSingle();
      if (error) fail("findQuote", error);
      if (!data) return null;
      const today = new Date().toISOString().slice(0, 10);
      const items = (data.quotation_items as { description: string; qty: number; unit_price: number; line_total: number; id: number }[])
        .sort((a, b) => a.id - b.id)
        .map((i) => ({ description: i.description, qty: Number(i.qty), unitPrice: Number(i.unit_price), lineTotal: Number(i.line_total) }));
      return {
        id: data.id,
        quoteNo: data.quote_no,
        status: data.status === "open" && data.valid_until < today ? "expired" : data.status,
        total: Number(data.total),
        validUntil: data.valid_until,
        customerId: data.customer_id,
        customerName: (data.customers as unknown as { name: string } | null)?.name ?? data.customer_name,
        items,
      };
    },

    async convertQuote({ quoteId, userId, method }) {
      const { data, error } = await db.rpc("convert_quote", { p_quote: quoteId, p_user: userId, p_method: method });
      if (error) fail("convertQuote", error);
      const sale = data as { id: string; invoice_no: string; total: number };
      return { id: sale.id, invoiceNo: sale.invoice_no, total: Number(sale.total) };
    },

    async productById(businessId, productId) {
      const [{ data: p }, { data: st }] = await Promise.all([
        db.from("products").select("id, name, unit, sell_price, track_stock").eq("business_id", businessId).eq("id", productId).eq("active", true).maybeSingle(),
        db.from("product_stock").select("on_hand, available, reorder_level").eq("product_id", productId).maybeSingle(),
      ]);
      if (!p) return null;
      return {
        id: p.id,
        name: p.name,
        unit: p.unit,
        price: Number(p.sell_price),
        onHand: Number(st?.on_hand ?? 0),
        available: Number(st?.available ?? 0),
        reorderLevel: Number(st?.reorder_level ?? 0),
        trackStock: p.track_stock,
      };
    },

    async cart(businessId, customerId) {
      const { data: cart } = await db.from("carts").select("id").eq("business_id", businessId).eq("customer_id", customerId).maybeSingle();
      if (!cart) return [];
      const { data, error } = await db.from("cart_items").select("qty, product_id, products(name, unit, sell_price, track_stock, active)").eq("cart_id", cart.id);
      if (error) fail("cart", error);
      const ids = data.map((d) => d.product_id);
      const { data: st } = ids.length ? await db.from("product_stock").select("product_id, available").in("product_id", ids) : { data: [] };
      const avail = new Map((st ?? []).map((x) => [x.product_id, Number(x.available)]));
      return data
        .map((d) => {
          const p = d.products as unknown as { name: string; unit: string; sell_price: number; track_stock: boolean; active: boolean };
          return p.active
            ? { productId: d.product_id, name: p.name, unit: p.unit, price: Number(p.sell_price), qty: Number(d.qty), available: avail.get(d.product_id) ?? 0, trackStock: p.track_stock }
            : null;
        })
        .filter((x): x is NonNullable<typeof x> => x !== null)
        .sort((a, b) => a.name.localeCompare(b.name));
    },

    async cartSet(businessId, customerId, productId, qty) {
      const { error } = await db.rpc("cart_set_item", { p_business: businessId, p_customer: customerId, p_product: productId, p_qty: qty });
      if (error) fail("cartSet", error);
    },

    async placeOrder({ businessId, customerId, fulfilment, area, fee, address, lat, lng }) {
      const { data, error } = await db.rpc("place_order", {
        p_business: businessId,
        p_customer: customerId,
        p_fulfilment: fulfilment,
        p_delivery_area: area,
        p_delivery_fee: fee,
        p_address: address,
        p_lat: lat,
        p_lng: lng,
      });
      if (error) fail("placeOrder", error);
      return (await this.orderById((data as { id: string }).id))!;
    },

    async customerOrders(customerId, limit) {
      const { data, error } = await db.from("orders").select(ORDER_SELECT).eq("customer_id", customerId).order("created_at", { ascending: false }).limit(limit);
      if (error) fail("customerOrders", error);
      return (data as unknown as OrderRow[]).map(toOrder);
    },

    async setOptOut(customerId, optedOut) {
      const { error } = await db.from("customers").update({ opted_out_at: optedOut ? new Date().toISOString() : null }).eq("id", customerId);
      if (error) fail("setOptOut", error);
    },

    async customerInvoices(customerId, limit) {
      const { data, error } = await db
        .from("sales")
        .select("id, invoice_no, total, created_at, payment_method")
        .eq("customer_id", customerId)
        .eq("status", "completed")
        .eq("kind", "sale")
        .order("created_at", { ascending: false })
        .limit(limit);
      if (error) fail("customerInvoices", error);
      return data.map((d) => ({ id: d.id, invoiceNo: d.invoice_no, total: Number(d.total), createdAt: d.created_at, method: d.payment_method }));
    },

    async findOrder(businessId, orderNo) {
      const { data, error } = await db.from("orders").select(ORDER_SELECT).eq("business_id", businessId).eq("order_no", orderNo).maybeSingle();
      if (error) fail("findOrder", error);
      return data ? toOrder(data as unknown as OrderRow) : null;
    },

    async orderById(orderId) {
      const { data, error } = await db.from("orders").select(ORDER_SELECT).eq("id", orderId).maybeSingle();
      if (error) fail("orderById", error);
      return data ? toOrder(data as unknown as OrderRow) : null;
    },

    async openOrders(businessId) {
      const { data, error } = await db
        .from("orders")
        .select(ORDER_SELECT)
        .eq("business_id", businessId)
        .in("status", ["pending_approval", "confirmed", "ready", "out_for_delivery"])
        .order("created_at")
        .limit(20);
      if (error) fail("openOrders", error);
      return (data as unknown as OrderRow[]).map(toOrder);
    },

    async approveOrder(orderId, userId, deliveryFee) {
      const { error } = await db.rpc("approve_order", { p_order: orderId, p_user: userId, p_delivery_fee: deliveryFee });
      if (error) fail("approveOrder", error);
      return (await this.orderById(orderId))!;
    },

    async rejectOrder(orderId, userId, reason) {
      const { error } = await db.rpc("reject_order", { p_order: orderId, p_user: userId, p_reason: reason });
      if (error) fail("rejectOrder", error);
      return (await this.orderById(orderId))!;
    },

    async setOrderStatus(orderId, status) {
      const { error } = await db.rpc("set_order_status", { p_order: orderId, p_status: status });
      if (error) fail("setOrderStatus", error);
      return (await this.orderById(orderId))!;
    },

    async completeOrder(orderId, userId, method) {
      const { data, error } = await db.rpc("complete_order", { p_order: orderId, p_user: userId, p_method: method });
      if (error) fail("completeOrder", error);
      const sale = data as { id: string; invoice_no: string; total: number };
      return { id: sale.id, invoiceNo: sale.invoice_no, total: Number(sale.total) };
    },

    async createPaymentLink({ businessId, customerId, kind, targetId, amount, description }) {
      if (amount <= 0) return null;
      // A shop with its own Orange Money account: customers pay the shop directly
      const orange = await orangeConfigFor(db, { businessId }).catch((err) => (console.error("orange money config", err), null));
      if (orange) {
        let q = db.from("payment_requests").select("url").eq("business_id", businessId).eq("customer_id", customerId).eq("kind", kind).eq("amount", amount).eq("status", "pending").eq("provider", "orange_money");
        q = targetId ? q.eq("target_id", targetId) : q.is("target_id", null);
        // Orange's checkout links expire, so only reuse a recent one
        const { data: recent } = await q.gte("created_at", new Date(Date.now() - 30 * 60_000).toISOString()).limit(1).maybeSingle();
        if (recent?.url) return recent.url;
        const { data: shop } = await db.from("businesses").select("name").eq("id", businessId).single();
        try {
          const { url } = await startOrangePayment(db, orange, { businessId, kind, customerId, targetId, amount, description, reference: shop?.name ?? "Morekisi" });
          return url;
        } catch (err) {
          console.error("orange money: couldn't start a payment", err);
          return null; // the message goes out without a link; the customer can still pay by the details on the invoice
        }
      }
      const gateway = getGateway();
      if (!gateway) return null;
      // Reuse an unpaid link for the same thing and amount instead of creating duplicates
      let q = db.from("payment_requests").select("url").eq("business_id", businessId).eq("customer_id", customerId).eq("kind", kind).eq("amount", amount).eq("status", "pending");
      q = targetId ? q.eq("target_id", targetId) : q.is("target_id", null);
      const { data: existing } = await q.not("url", "is", null).limit(1).maybeSingle();
      if (existing?.url) return existing.url;
      const ref = `PAY-${crypto.randomUUID().replace(/-/g, "").slice(0, 10).toUpperCase()}`;
      const { data: c } = await db.from("customers").select("phone").eq("id", customerId).single();
      const { url, providerRef } = await gateway.createCheckout({ ref, amount, description, customerPhone: c?.phone ?? null });
      const { error } = await db.from("payment_requests").insert({ business_id: businessId, ref, kind, target_id: targetId, customer_id: customerId, amount, description, provider: gateway.name, provider_ref: providerRef, url });
      if (error) fail("createPaymentLink", error);
      return url;
    },

    async bookingSetup(businessId) {
      const [b, services, staff] = await Promise.all([
        db.from("businesses").select("timezone, opening_hours, slot_minutes, booking_notice_minutes, booking_days_ahead").eq("id", businessId).single(),
        db.from("products").select("id, name, sell_price, duration_minutes, deposit").eq("business_id", businessId).eq("kind", "service").eq("active", true).eq("show_in_shop", true).order("name"),
        db.from("business_users").select("id, name, work_hours").eq("business_id", businessId).eq("active", true).eq("bookable", true).order("created_at"),
      ]);
      if (b.error) fail("bookingSetup", b.error);
      if (services.error) fail("bookingSetup services", services.error);
      if (staff.error) fail("bookingSetup staff", staff.error);
      return {
        rules: {
          hours: normaliseHours(b.data.opening_hours),
          slotMinutes: b.data.slot_minutes,
          minNoticeMinutes: b.data.booking_notice_minutes,
          maxDaysAhead: b.data.booking_days_ahead,
          timezone: b.data.timezone,
        },
        services: services.data.map((x) => ({ id: x.id, name: x.name, price: Number(x.sell_price), minutes: x.duration_minutes ?? 30, deposit: Number(x.deposit) })),
        staff: staff.data.map((x) => ({ id: x.id, name: x.name, hours: x.work_hours ? normaliseHours(x.work_hours) : null })),
      };
    },

    async busyTimes(businessId, from, to) {
      const { data, error } = await db
        .from("bookings")
        .select("staff_id, starts_at, ends_at, status, hold_until, deposit, deposit_paid")
        .eq("business_id", businessId)
        .in("status", ["pending", "confirmed"])
        .lt("starts_at", to.toISOString())
        .gt("ends_at", from.toISOString());
      if (error) fail("busyTimes", error);
      // A hold whose deposit wasn't paid in time is released on the next booking: treat it as free already.
      const now = Date.now();
      return data.filter((x) => !(x.status === "pending" && x.hold_until && new Date(x.hold_until).getTime() < now && Number(x.deposit_paid) < Number(x.deposit))).map((x) => ({ staffId: x.staff_id, start: new Date(x.starts_at), end: new Date(x.ends_at) }));
    },

    async createBooking({ businessId, customerId, serviceId, staffId, startsAt, source, notes, userId }) {
      const { data, error } = await db.rpc("create_booking", {
        p_business: businessId,
        p_customer: customerId,
        p_service: serviceId,
        p_staff: staffId,
        p_starts_at: startsAt.toISOString(),
        p_source: source,
        p_notes: notes ?? null,
        p_user: userId ?? null,
      });
      if (error) throw new Error(/slot_taken|bookings_no_overlap/.test(error.message) ? "slot_taken" : error.message);
      return (await this.bookingById(businessId, (data as { id: string }).id))!;
    },

    async customerBookings(customerId) {
      const { data, error } = await db
        .from("bookings")
        .select(BOOKING_SELECT)
        .eq("customer_id", customerId)
        .in("status", ["pending", "confirmed"])
        .gt("ends_at", new Date().toISOString())
        .order("starts_at")
        .limit(10);
      if (error) fail("customerBookings", error);
      return data.map((r) => toBooking(r as Record<string, unknown>));
    },

    async bookingById(businessId, bookingId) {
      const { data } = await db.from("bookings").select(BOOKING_SELECT).eq("business_id", businessId).eq("id", bookingId).maybeSingle();
      return data ? toBooking(data as Record<string, unknown>) : null;
    },

    async rescheduleBooking(bookingId, startsAt, staffId) {
      const { data, error } = await db.rpc("reschedule_booking", { p_booking: bookingId, p_starts_at: startsAt.toISOString(), p_staff: staffId ?? null });
      if (error) throw new Error(/slot_taken|bookings_no_overlap/.test(error.message) ? "slot_taken" : error.message);
      const b = data as { id: string; business_id: string };
      return (await this.bookingById(b.business_id, b.id))!;
    },

    async cancelBooking(bookingId, reason) {
      const { data, error } = await db.rpc("cancel_booking", { p_booking: bookingId, p_reason: reason });
      if (error) fail("cancelBooking", error);
      const b = data as { id: string; business_id: string };
      return (await this.bookingById(b.business_id, b.id))!;
    },

    async paymentTargets(customerId) {
      const { data, error } = await db.rpc("payment_targets", { p_customer: customerId });
      if (error) fail("paymentTargets", error);
      return ((data ?? []) as { kind: PaymentTarget["kind"]; target_id: string | null; label: string; due: number }[]).map((t) => ({ kind: t.kind, targetId: t.target_id, label: t.label, due: Number(t.due) }));
    },

    async groupMember(businessId, customerId) {
      const { data: m } = await db.from("group_members").select("id").eq("business_id", businessId).eq("customer_id", customerId).maybeSingle();
      if (!m) return null;
      const [biz, rates, positions, loans, repaid, deps] = await Promise.all([
        db.from("businesses").select(GROUP_RULE_COLS).eq("id", businessId).single(),
        db.from("group_rates").select("from_month, amount").eq("business_id", businessId),
        db.rpc("group_positions", { p_business: businessId }),
        db.from("group_loans").select("id, loan_no, total_due, due_on").eq("member_id", m.id).eq("status", "open").order("issued_on"),
        db.from("group_entries").select("loan_id, amount").eq("member_id", m.id).eq("kind", "loan_repayment").is("voided_at", null),
        db.from("group_dependents").select("id", { count: "exact", head: true }).eq("member_id", m.id).is("removed_on", null),
      ]);
      if (biz.error) fail("groupMember", biz.error);
      if (positions.error) fail("groupMember", positions.error);
      const row = ((positions.data ?? []) as Record<string, unknown>[]).find((p) => p.member_id === m.id);
      if (!row) return null;
      const today = localDate(new Date(), biz.data.timezone as string);
      const paid = new Map<string, number>();
      for (const r of repaid.data ?? []) paid.set(r.loan_id as string, (paid.get(r.loan_id as string) ?? 0) + Number(r.amount));
      return {
        rules: toRules(biz.data, (rates.data ?? []) as Rate[], today),
        position: toPosition(row),
        loans: (loans.data ?? []).map((l) => ({ id: l.id as string, loanNo: l.loan_no as string, owed: Number(l.total_due) - (paid.get(l.id as string) ?? 0), dueOn: l.due_on as string })),
        dependants: deps.count ?? 0,
        today,
      };
    },

    async proofSettings(businessId) {
      const { data, error } = await db.from("businesses").select("name, trading_name, payment_details, invoice_footer, timezone").eq("id", businessId).single();
      if (error) fail("proofSettings", error);
      return { names: [data.name, data.trading_name].filter(Boolean) as string[], paymentDetails: data.payment_details ?? data.invoice_footer ?? null, timezone: data.timezone };
    },

    async earlierProofs(businessId, reference, sha256) {
      const earlier = (r: { created_at: string; status: string; customers: unknown } | null): Earlier | null => {
        if (!r) return null;
        const c = (Array.isArray(r.customers) ? r.customers[0] : r.customers) as { name: string } | null;
        return { createdAt: r.created_at, status: r.status as Earlier["status"], customerName: c?.name ?? "a customer" };
      };
      const cols = "created_at, status, customers(name)";
      const [photo, ref, online] = await Promise.all([
        db.from("payment_proofs").select(cols).eq("business_id", businessId).eq("image_sha256", sha256).order("created_at", { ascending: false }).limit(1).maybeSingle(),
        reference
          ? db.from("payment_proofs").select(cols).eq("business_id", businessId).ilike("reference", reference.replace(/[%_\\]/g, "\\$&")).neq("status", "rejected").order("created_at", { ascending: false }).limit(1).maybeSingle()
          : Promise.resolve({ data: null }),
        reference
          ? db.from("payment_requests").select("paid_at, customers(name)").eq("business_id", businessId).eq("status", "paid").neq("provider", "proof").ilike("provider_ref", reference.replace(/[%_\\]/g, "\\$&")).limit(1).maybeSingle()
          : Promise.resolve({ data: null }),
      ]);
      const paidOnline = online.data as { paid_at: string; customers: unknown } | null;
      return {
        samePhoto: earlier(photo.data as never),
        sameReference: earlier(ref.data as never) ?? (paidOnline ? earlier({ created_at: paidOnline.paid_at, status: "confirmed", customers: paidOnline.customers }) : null),
      };
    },

    async createPaymentProof({ businessId, customerId, receiptId, sha256, caption, facts, target, warnings }) {
      const { data, error } = await db
        .from("payment_proofs")
        .insert({
          business_id: businessId,
          customer_id: customerId,
          receipt_id: receiptId,
          image_sha256: sha256,
          caption: caption?.slice(0, 500) ?? null,
          amount: facts?.amount ?? null,
          method: facts?.method ?? null,
          reference: facts?.reference ?? null,
          paid_on: facts?.paidOn ?? null,
          paid_to: facts?.paidTo ?? null,
          payer: facts?.payer ?? null,
          kind: target?.kind ?? null,
          target_id: target?.targetId ?? null,
          target_label: target?.label ?? null,
          warnings,
        })
        .select(PROOF_SELECT)
        .single();
      if (error) fail("createPaymentProof", error);
      return toProof(data as Record<string, unknown>);
    },

    async paymentProofById(businessId, proofId) {
      const { data } = await db.from("payment_proofs").select(PROOF_SELECT).eq("business_id", businessId).eq("id", proofId).maybeSingle();
      return data ? toProof(data as Record<string, unknown>) : null;
    },

    async confirmPaymentProof(proofId, userId, { amount, method, kind, targetId }) {
      const { data, error } = await db.rpc("confirm_payment_proof", { p_proof: proofId, p_user: userId, p_amount: amount, p_method: method, p_kind: kind, p_target: targetId });
      if (error) throw new Error(error.message);
      const p = data as { id: string; business_id: string };
      return (await this.paymentProofById(p.business_id, p.id))!;
    },

    async rejectPaymentProof(proofId, userId, reason) {
      const { data, error } = await db.rpc("reject_payment_proof", { p_proof: proofId, p_user: userId, p_reason: reason });
      if (error) throw new Error(error.message);
      const p = data as { id: string; business_id: string };
      return (await this.paymentProofById(p.business_id, p.id))!;
    },

    async customerJobs(customerId) {
      const { data, error } = await db
        .from("job_cards")
        .select(JOB_SELECT)
        .eq("customer_id", customerId)
        .not("status", "in", "(collected,declined,cancelled)")
        .order("created_at", { ascending: false })
        .limit(10);
      if (error) fail("customerJobs", error);
      return loadJobs(db, data as Record<string, unknown>[]);
    },

    async jobById(businessId, jobId) {
      const { data } = await db.from("job_cards").select(JOB_SELECT).eq("business_id", businessId).eq("id", jobId).maybeSingle();
      return data ? (await loadJobs(db, [data as Record<string, unknown>]))[0] : null;
    },

    async respondJobQuote(jobId, approve) {
      const { data, error } = await db.rpc("respond_job_quote", { p_job: jobId, p_approve: approve });
      if (error) throw new Error(error.message);
      const j = data as { id: string; business_id: string };
      return (await this.jobById(j.business_id, j.id))!;
    },

    async createLayby({ businessId, userId, customerId, items, deposit, method }) {
      const { data, error } = await db.rpc("create_layby", {
        p_business: businessId,
        p_user: userId,
        p_customer: customerId,
        p_items: items.map((i) => ({ product_id: i.productId, qty: i.qty, ...(i.unitPrice !== null && { unit_price: i.unitPrice }) })),
        p_deposit: deposit,
        p_method: method,
      });
      if (error) fail("createLayby", error);
      const { data: l } = await db.from("laybys").select(LAYBY_SELECT).eq("id", (data as { id: string }).id).single();
      return toLayby(l as Record<string, unknown>);
    },

    async findLayby(businessId, laybyNo) {
      const { data } = await db.from("laybys").select(LAYBY_SELECT).eq("business_id", businessId).eq("layby_no", laybyNo).maybeSingle();
      return data ? toLayby(data as Record<string, unknown>) : null;
    },

    async laybyPay(laybyId, userId, amount, method) {
      const { data, error } = await db.rpc("layby_pay", { p_layby: laybyId, p_user: userId, p_amount: amount, p_method: method });
      if (error) fail("laybyPay", error);
      const { data: l } = await db.from("laybys").select(LAYBY_SELECT).eq("id", laybyId).single();
      return { receiptNo: (data as { receipt_no: string }).receipt_no, layby: toLayby(l as Record<string, unknown>) };
    },

    async collectLayby(laybyId, userId) {
      const { data, error } = await db.rpc("collect_layby", { p_layby: laybyId, p_user: userId });
      if (error) fail("collectLayby", error);
      const sale = data as { id: string; invoice_no: string; total: number };
      return { id: sale.id, invoiceNo: sale.invoice_no, total: Number(sale.total) };
    },

    async customerLaybys(customerId) {
      const { data } = await db.from("laybys").select(LAYBY_SELECT).eq("customer_id", customerId).in("status", ["open", "paid"]).order("created_at");
      return (data ?? []).map((l) => toLayby(l as Record<string, unknown>));
    },

    async assignDriver(orderId, driverId) {
      const { error } = await db.from("orders").update({ driver_id: driverId, updated_at: new Date().toISOString() }).eq("id", orderId);
      if (error) fail("assignDriver", error);
      return (await this.orderById(orderId))!;
    },

    async driverOrders(driverId) {
      const { data, error } = await db
        .from("orders")
        .select(ORDER_SELECT)
        .eq("driver_id", driverId)
        .in("status", ["confirmed", "ready", "out_for_delivery"])
        .order("created_at");
      if (error) fail("driverOrders", error);
      return (data as unknown as OrderRow[]).map(toOrder);
    },

    async markPickedUp(orderId) {
      const { error } = await db.from("orders").update({ picked_up_at: new Date().toISOString() }).eq("id", orderId);
      if (error) fail("markPickedUp", error);
    },

    async setDeliveryProof(orderId, mediaId) {
      const { error } = await db.from("orders").update({ proof_media_id: mediaId }).eq("id", orderId);
      if (error) fail("setDeliveryProof", error);
    },

    async receivePurchaseOrder(businessId, poNo, userId) {
      const { data: po } = await db.from("purchase_orders").select("id, status, suppliers(name), purchase_order_items(id)").eq("business_id", businessId).eq("po_no", poNo).maybeSingle();
      if (!po) return { ok: false, message: `I couldn't find purchase order *${poNo}*.` };
      if (!["draft", "sent"].includes(po.status)) return { ok: false, message: `${poNo} is already ${po.status}.` };
      const { error } = await db.rpc("receive_purchase_order", { p_po: po.id, p_user: userId, p_received: null });
      if (error) return { ok: false, message: error.message };
      return { ok: true, supplier: (po.suppliers as unknown as { name: string }).name, lines: (po.purchase_order_items as unknown[]).length };
    },

    async staffToAlert(businessId, roles) {
      const { data, error } = await db
        .from("business_users")
        .select("id, name, role, phone")
        .eq("business_id", businessId)
        .eq("active", true)
        .in("role", roles);
      if (error) fail("staffToAlert", error);
      const waIds = data.map((u) => u.phone.replace(/^\+/, ""));
      const { data: convs } = waIds.length
        ? await db.from("conversations").select("wa_id, last_inbound_at").eq("business_id", businessId).in("wa_id", waIds)
        : { data: [] };
      const last = new Map((convs ?? []).map((c) => [c.wa_id, c.last_inbound_at as string | null]));
      return data.map((u) => {
        const waId = u.phone.replace(/^\+/, "");
        return { userId: u.id, name: u.name, role: u.role as Role, waId, lastInboundAt: last.get(waId) ?? null };
      });
    },

    async staffById(userId) {
      const { data } = await db.from("business_users").select("id, name, role, phone, business_id").eq("id", userId).maybeSingle();
      if (!data) return null;
      const waId = data.phone.replace(/^\+/, "");
      const { data: conv } = await db.from("conversations").select("last_inbound_at").eq("business_id", data.business_id).eq("wa_id", waId).maybeSingle();
      return { userId: data.id, name: data.name, role: data.role as Role, waId, lastInboundAt: conv?.last_inbound_at ?? null };
    },

    async conversationFor(businessId, waId) {
      const { data, error } = await db
        .from("conversations")
        .upsert({ business_id: businessId, wa_id: waId }, { onConflict: "business_id,wa_id", ignoreDuplicates: false })
        .select("id, last_inbound_at, mode")
        .single();
      if (error) fail("conversationFor", error);
      return { id: data.id, lastInboundAt: data.last_inbound_at, mode: data.mode };
    },

    async createApproval({ businessId, requestedBy, kind, payload, summary, reason }) {
      const { data, error } = await db
        .from("approvals")
        .insert({ business_id: businessId, requested_by: requestedBy, kind, payload, summary, reason })
        .select("id")
        .single();
      if (error) fail("createApproval", error);
      return { id: data.id };
    },

    async getApproval(approvalId) {
      const { data } = await db.from("approvals").select("id, business_id, requested_by, kind, payload, summary, status").eq("id", approvalId).maybeSingle();
      return data
        ? { id: data.id, businessId: data.business_id, requestedBy: data.requested_by, kind: data.kind, payload: data.payload, summary: data.summary, status: data.status }
        : null;
    },

    async decideApproval(approvalId, userId, approved) {
      // Only one decision wins, even if two owners tap at the same time.
      const { data, error } = await db
        .from("approvals")
        .update({ status: approved ? "approved" : "rejected", decided_by: userId, decided_at: new Date().toISOString() })
        .eq("id", approvalId)
        .eq("status", "pending")
        .select("id");
      if (error) fail("decideApproval", error);
      return data.length === 1;
    },

    async submitCashUp({ businessId, userId, date, cash, card, mobile, notes }) {
      const { data, error } = await db.rpc("submit_cash_up", {
        p_business: businessId,
        p_user: userId,
        p_date: date,
        p_cash: cash,
        p_card: card,
        p_mobile: mobile,
        p_notes: notes,
      });
      if (error) fail("submitCashUp", error);
      const c = data as { expected_cash: number; expected_card: number; expected_mobile: number; difference: number };
      return {
        expectedCash: Number(c.expected_cash),
        expectedCard: Number(c.expected_card),
        expectedMobile: Number(c.expected_mobile),
        difference: Number(c.difference),
      };
    },

    async branches(businessId) {
      const { data, error } = await db.from("branches").select("id, name, is_main").eq("business_id", businessId).eq("active", true).order("is_main", { ascending: false }).order("name");
      if (error) fail("branches", error);
      return (data ?? []).map((b) => ({ id: b.id, name: b.name, isMain: b.is_main }));
    },

    async staffBranch(businessId, userId) {
      const { data: id, error } = await db.rpc("default_branch", { p_business: businessId, p_user: userId });
      if (error) fail("staffBranch", error);
      const { data, error: e2 } = await db.from("branches").select("id, name").eq("id", id as string).single();
      if (e2) fail("staffBranch", e2);
      return { id: data.id, name: data.name };
    },

    async branchStock(businessId, productIds) {
      if (productIds.length === 0) return [];
      const { data, error } = await db.from("branch_stock").select("product_id, branch_id, on_hand").eq("business_id", businessId).in("product_id", productIds);
      if (error) fail("branchStock", error);
      return (data ?? []).map((r) => ({ productId: r.product_id, branchId: r.branch_id, onHand: Number(r.on_hand) }));
    },

    async transferStock({ businessId, userId, fromBranch, toBranch, approvedBy, items }) {
      const { data, error } = await db.rpc("transfer_stock", {
        p_business: businessId,
        p_user: userId,
        p_from: fromBranch,
        p_to: toBranch,
        p_items: items.map((i) => ({ product_id: i.productId, qty: i.qty })),
        p_approved_by: approvedBy,
      });
      if (error) fail("transferStock", error);
      return { transferNo: (data as { transfer_no: string }).transfer_no };
    },

    async customerPoints(businessId, customerId) {
      const [b, p] = await Promise.all([
        db.from("businesses").select("loyalty_enabled, loyalty_point_value, loyalty_min_redeem").eq("id", businessId).single(),
        db.from("customer_points").select("points").eq("customer_id", customerId).maybeSingle(),
      ]);
      if (b.error) fail("customerPoints", b.error);
      return { enabled: b.data.loyalty_enabled, points: Number(p.data?.points ?? 0), pointValue: Number(b.data.loyalty_point_value), minRedeem: Number(b.data.loyalty_min_redeem) };
    },

    async redeemPoints({ businessId, userId, customerId, points }) {
      const { data, error } = await db.rpc("redeem_points", { p_business: businessId, p_customer: customerId, p_points: points, p_user: userId });
      if (error) fail("redeemPoints", error);
      const pay = data as { receipt_no: string; amount: number };
      const [left, c] = await Promise.all([
        db.from("customer_points").select("points").eq("customer_id", customerId).maybeSingle(),
        db.from("customers").select("wa_id").eq("id", customerId).single(),
      ]);
      return { receiptNo: pay.receipt_no, value: Number(pay.amount), pointsLeft: Number(left.data?.points ?? 0), customerWaId: c.data?.wa_id ?? null };
    },

    async clockIn(businessId, userId) {
      const { data, error } = await db.rpc("clock_in", { p_business: businessId, p_user: userId }).single();
      if (error) fail("clockIn", error);
      const r = data as { clock_in: string; started: boolean };
      return { at: new Date(r.clock_in), started: r.started };
    },

    async clockOut(userId) {
      const { data, error } = await db.rpc("clock_out", { p_user: userId });
      if (error) fail("clockOut", error);
      const r = (data as { clock_in: string; clock_out: string }[])[0];
      return r ? { from: new Date(r.clock_in), to: new Date(r.clock_out) } : null;
    },

    async staffSales(businessId, userId, from, to) {
      const [sales, user] = await Promise.all([
        db
          .from("sales")
          .select("total, subtotal_excl, kind")
          .eq("business_id", businessId)
          .eq("created_by", userId)
          .eq("status", "completed")
          .gte("created_at", from.toISOString())
          .lt("created_at", to.toISOString()),
        db.from("business_users").select("commission_bp").eq("id", userId).single(),
      ]);
      if (sales.error) fail("staffSales", sales.error);
      const rows = sales.data ?? [];
      return {
        count: rows.filter((r) => r.kind !== "credit_note").length,
        salesExcl: rows.reduce((t, r) => t + Number(r.subtotal_excl), 0),
        total: rows.reduce((t, r) => t + Number(r.total), 0),
        commissionBp: Number(user.data?.commission_bp ?? 0),
      };
    },

    async applyStockCount({ businessId, userId, approvedBy, items }) {
      const { data, error } = await db.rpc("apply_stock_count", {
        p_business: businessId,
        p_user: userId,
        p_items: items.map((i) => ({ product_id: i.productId, counted: i.counted })),
        p_channel: "whatsapp",
        p_approved_by: approvedBy,
      });
      if (error) fail("applyStockCount", error);
      const c = data as { id: string; count_no: string; variance_value: number };
      const { data: rows, error: e2 } = await db.from("stock_count_items").select("description, system_qty, counted_qty, variance").eq("count_id", c.id).order("id");
      if (e2) fail("applyStockCount", e2);
      return {
        countNo: c.count_no,
        varianceValue: Number(c.variance_value),
        lines: (rows ?? []).map((r) => ({ name: r.description, system: Number(r.system_qty), counted: Number(r.counted_qty), variance: Number(r.variance) })),
      };
    },

    async saveReceipt(businessId, userId, data, mimeType) {
      const { data: row, error } = await db
        .from("receipts")
        .insert({ business_id: businessId, uploaded_by: userId, mime_type: mimeType, data: `\\x${data.toString("hex")}` })
        .select("id")
        .single();
      if (error) fail("saveReceipt", error);
      return row!.id as string;
    },

    async recordExpense(e) {
      const { data, error } = await db.rpc("record_expense", {
        p_business: e.businessId,
        p_user: e.userId,
        p_date: e.date,
        p_category: e.category,
        p_description: e.description,
        p_payee: e.payee,
        p_amount: e.amount,
        p_vat: e.vat,
        p_method: e.method,
        p_receipt: e.receiptId,
      });
      if (error) fail("recordExpense", error);
      return { expenseNo: (data as { expense_no: string }).expense_no };
    },

    async expensesTotal(businessId, fromDate, toDate) {
      const { data, error } = await db
        .from("expenses")
        .select("category, amount, vat")
        .eq("business_id", businessId)
        .is("voided_at", null)
        .gte("spent_on", fromDate)
        .lt("spent_on", toDate);
      if (error) fail("expensesTotal", error);
      const by = new Map<string, number>();
      for (const r of data ?? []) by.set(r.category, (by.get(r.category) ?? 0) + Number(r.amount));
      const byCategory = [...by].map(([category, total]) => ({ category, total })).sort((a, b) => b.total - a.total);
      const vat = (data ?? []).reduce((s, r) => s + Number(r.vat), 0);
      return { total: byCategory.reduce((s, c) => s + c.total, 0), vat, byCategory };
    },
  };
}
