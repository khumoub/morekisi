import { handleInbound } from "@/lib/engine/handle";
import type { Interpretation } from "@/lib/ai/intent";
import type { JsonRequest, LlmProvider, TextRequest } from "@/lib/ai/provider";
import type { SpeechToText } from "@/lib/stt";
import type { Earlier, PaymentTarget } from "@/lib/payments/proof-match";
import type { BookingInfo, BusinessType, GroupMemberView, JobInfo, ProofInfo, Conversation, CustomerMatch, ServiceInfo, LaybyInfo, OrderInfo, PendingAction, ProductMatch, Repo, Role } from "@/lib/engine/types";
import type { InboundContent, InboundMessage } from "@/lib/whatsapp/inbound";
import type { OutboundMessage } from "@/lib/whatsapp/outbound";
import { DEFAULT_HOURS, type WeekHours } from "@/lib/bookings/slots";
import type { Country } from "@/lib/countries";

/**
 * An in-memory shop for engine tests: products with stock, customers with balances,
 * staff, conversations, pending actions, and a record of every sale/payment/stock-in.
 */

export const STAFF = "26771000001"; // role staff
export const OWNER = "26771000002"; // role owner
export const CUSTOMER = "26772000002";
export const DRIVER = "26771000003"; // role driver

type Product = ProductMatch & { showInShop: boolean; tradePrice?: number };

/** Scripted AI: maps the exact message text to an interpretation. */
export class FakeAI implements LlmProvider {
  readonly name = "fake";
  readsImages = true;
  /** What reading a customer's payment screenshot returns (schemaName "payment_proof"). */
  proof: Record<string, unknown> | Error = { is_payment_proof: false, successful: null, amount: null, currency: null, channel: null, reference: null, date: null, paid_to: null, payer: null };
  /** What reading a receipt photo returns (schemaName "receipt"). */
  receipt: Record<string, unknown> | Error = { is_receipt: true, merchant: null, date: null, total: null, vat: null, category: null, description: null };
  jsonCalls: JsonRequest[] = [];
  textCalls: TextRequest[] = [];
  constructor(
    public script: Record<string, Partial<Interpretation> | Error> = {},
    public answer = "Cement was your best seller this month.",
  ) {}
  async json(req: JsonRequest): Promise<unknown> {
    this.jsonCalls.push(req);
    if (req.schemaName === "payment_proof") {
      if (this.proof instanceof Error) throw this.proof;
      return this.proof;
    }
    if (req.schemaName === "receipt") {
      if (this.receipt instanceof Error) throw this.receipt;
      return this.receipt;
    }
    const message = req.input.split("New message from staff:\n")[1] ?? "";
    const entry = this.script[message];
    if (entry instanceof Error) throw entry;
    return { ...NULLS, intent: "unclear", reply: null, ...(entry ?? {}) };
  }
  async text(req: TextRequest) {
    this.textCalls.push(req);
    return this.answer;
  }
}

const NULLS = {
  items: [],
  customer: null,
  payment_method: null,
  amount: null,
  supplier: null,
  period: null,
  quote_no: null,
  order_no: null,
  layby_no: null,
  order_action: null,
  reason: null,
  expense_category: null,
  description: null,
  branch: null,
  takings: null,
  question: null,
  reply: null,
  language: "en",
};

export function fakeShop(opts: { ai?: LlmProvider | null; now?: Date; requireOrderApproval?: boolean; deliveryAreas?: { name: string; fee: number }[]; payments?: boolean; stt?: SpeechToText | null; branches?: { id: string; name: string; isMain: boolean }[]; staffBranches?: Record<string, string>; paused?: boolean; aiAllowed?: boolean; checkoutFlowId?: string; businessType?: BusinessType; services?: ServiceInfo[]; bookable?: string[]; hours?: WeekHours; paymentDetails?: string; country?: Country; ownNumber?: boolean; otherBusinesses?: string[] } = {}) {
  const sent: { to: string; msg: OutboundMessage; via?: string }[] = [];
  const files: { to: string; filename: string; data: Buffer; caption?: string }[] = [];
  const seen = new Set<string>();
  const conversations = new Map<string, Conversation>();
  const waCustomers = new Map<string, { id: string; name: string }>();
  const pending = new Map<string, PendingAction>();
  const sales: { customerId: string | null; method: string; items: { productId: string; qty: number; unitPrice: number | null }[] }[] = [];
  const payments: { customerId: string; amount: number; method: string }[] = [];
  const stockIns: { productId: string; qty: number; unitCost: number | null; supplier: string | null }[] = [];
  const createdCustomers: string[] = [];
  const quotes: { id: string; quoteNo: string; status: string; customerId: string | null; customerName: string | null; validUntil: string; items: { productId: string; qty: number; unitPrice: number }[] }[] = [];
  let clock = opts.now ?? new Date("2026-11-11T10:00:00Z");
  const carts = new Map<string, Map<string, number>>();
  const orders: OrderInfo[] = [];
  const approvals: { id: string; businessId: string; requestedBy: string; kind: string; payload: unknown; summary: string; reason: string; status: string }[] = [];
  const cashUps: { cash: number; card: number; mobile: number; date: string }[] = [];
  // Branches: one (main) by default; tests can add more. Stock per branch for tracked products.
  const branches = opts.branches ?? [{ id: "br1", name: "Main shop", isMain: true }];
  const staffBranches: Record<string, string> = opts.staffBranches ?? {};
  const usage = { aiCalls: 0 };
  const stockAlerts: { id: string; customerId: string; productId: string; notified: boolean }[] = [];
  const staffUserIds = new Map<string, string>(); // WhatsApp user id → staff phone
  const userAddress = new Map<string, string>(); // WhatsApp user id → the address we first knew them by
  const linkCodes = new Map<string, string>(); // "join" code → staff phone
  const branchQty = new Map<string, number>(); // `${branchId}:${productId}`, defaults to all stock at the main branch
  const qtyAt = (branchId: string, productId: string) =>
    branchQty.get(`${branchId}:${productId}`) ?? (branchId === branches[0].id ? products.find((p) => p.id === productId)!.onHand : 0);
  const transfers: { transferNo: string; from: string; to: string; approvedBy: string | null; items: { productId: string; qty: number }[] }[] = [];
  const loyalty = { enabled: true, points: { c1: 340 } as Record<string, number> };
  const saleUsers: string[] = []; // who recorded each sale (same order as `sales`)
  const shifts: { userId: string; from: Date; to: Date | null }[] = [];
  const commissionBp: Record<string, number> = { u1: 250 };
  const stockCounts: { countNo: string; userId: string; approvedBy: string | null; items: { productId: string; counted: number }[] }[] = [];
  const receipts: { id: string; userId: string | null; mimeType: string; size: number }[] = [];
  const expenses: { expenseNo: string; userId: string; date: string; category: string; description: string; payee: string | null; amount: number; vat: number; method: string; receiptId: string | null }[] = [];
  const lastInbound = new Map<string, string>();
  const optOuts = new Map<string, boolean>();
  const proofs = new Map<string, string>();
  const inboundTexts = new Map<string, string>();
  const paymentLinks: { kind: string; amount: number; targetId: string | null }[] = [];
  const laybys: (LaybyInfo & { lines: { productId: string; qty: number; unitPrice: number }[] })[] = [];

  const officeChoices = new Map<string, string>();
  const business = () => ({ id: "b1", name: "Molefe Hardware", welcomeMessage: null, paused: opts.paused, aiAllowed: opts.aiAllowed, checkoutFlowId: opts.checkoutFlowId ?? null, businessType: opts.businessType ?? "retail", country: opts.country }) as const;
  const products: Product[] = [
    { id: "p1", name: "Cement 42.5N 50kg", unit: "bag", price: 9500, tradePrice: 8800, onHand: 54, available: 54, reorderLevel: 50, trackStock: true, showInShop: true },
    { id: "p2", name: "Cement 32.5N 50kg", unit: "bag", price: 8900, onHand: 100, available: 100, reorderLevel: 20, trackStock: true, showInShop: true },
    { id: "p3", name: "Rebar Y12 6m", unit: "each", price: 12000, onHand: 25, available: 20, reorderLevel: 10, trackStock: true, showInShop: true },
    { id: "p4", name: "Delivery", unit: "trip", price: 0, onHand: 0, available: 0, reorderLevel: 0, trackStock: false, showInShop: false },
  ];
  const customers = [
    { id: "c1", name: "Kabelo Molefe", balance: 65000, creditLimit: 500000 },
    { id: "c2", name: "Tlotlo Ntsima", balance: 0, creditLimit: 0 },
    { id: "c3", name: "Bontle Builders", balance: 0, creditLimit: 0, trade: true },
  ] as { id: string; name: string; balance: number; creditLimit: number; trade?: boolean }[];
  const staff: Record<string, { id: string; name: string; role: Role }> = {
    ["+" + STAFF]: { id: "u1", name: "Kago Sello", role: "staff" },
    ["+" + OWNER]: { id: "u2", name: "Neo Molefe", role: "owner" },
    ["+" + DRIVER]: { id: "u3", name: "Thabo Driver", role: "driver" },
  };

  const bookings: BookingInfo[] = [];
  const jobs: JobInfo[] = [];
  /** What customers could be paying for (by customer id), and the proofs they sent. */
  const paymentTargets = new Map<string, PaymentTarget[]>();
  /** Group membership by customer id (savings groups / burial societies). */
  const groupMembers = new Map<string, GroupMemberView>();
  const paymentProofs: (ProofInfo & { sha256: string })[] = [];
  const proofPayments: { proofId: string; amount: number; method: string; kind: string; targetId: string | null }[] = [];
  const services = opts.services ?? [];
  const staffName = (id: string | null) => Object.values(staff).find((u) => u.id === id)?.name ?? null;
  const overlaps = (b: BookingInfo, staffId: string | null, start: Date, end: Date) =>
    (b.status === "pending" || b.status === "confirmed") && b.staffId === staffId && new Date(b.startsAt) < end && new Date(b.endsAt) > start;

  const words = (q: string) => q.toLowerCase().split(/[^a-z0-9.]+/).filter((w) => w.length > 1);
  const repo: Repo = {
    async requestStockAlert(_b, customerId, productId) {
      if (stockAlerts.some((a) => a.customerId === customerId && a.productId === productId && !a.notified)) return false;
      stockAlerts.push({ id: `sa${stockAlerts.length + 1}`, customerId, productId, notified: false });
      return true;
    },
    async dueStockAlerts() {
      return stockAlerts
        .filter((a) => !a.notified)
        .flatMap((a) => {
          const p = products.find((x) => x.id === a.productId)!;
          const entry = [...waCustomers].find(([, c]) => c.id === a.customerId);
          if (!entry || p.available <= 0) return [];
          return [{ alertId: a.id, customerId: a.customerId, customerName: entry[1].name, waId: entry[0], lastInboundAt: lastInbound.get(`conv-${entry[0]}`) ?? null, productId: p.id, productName: p.name, unit: p.unit, price: p.price }];
        });
    },
    async markStockAlertsNotified(ids) {
      for (const a of stockAlerts) if (ids.includes(a.id)) a.notified = true;
    },
    async lastPurchase(_b, customerId) {
      const o = orders.filter((x) => x.customerId === customerId && x.status !== "rejected" && x.status !== "cancelled").at(-1);
      if (!o) return null;
      const items = o.items.flatMap((i) => {
        const p = products.find((x) => x.name === i.description && x.showInShop);
        return p ? [{ productId: p.id, name: p.name, qty: i.qty }] : [];
      });
      return { ref: o.orderNo, date: o.createdAt, items };
    },
    async recordAiUsage() {
      usage.aiCalls += 1;
    },
    async findAccount(id) {
      return id === "SHOP_NUMBER" && opts.ownNumber !== false ? { business: business(), account: { phoneNumberId: id, tokenSecretId: null } } : null;
    },
    async staffMemberships(phone) {
      const s = phone ? staff[phone] : undefined;
      if (!s) return [];
      const others = s.role === "owner" ? (opts.otherBusinesses ?? []).map((name, i) => ({ business: { ...business(), id: `b${i + 2}`, name }, staff: s })) : [];
      return [{ business: business(), staff: s }, ...others];
    },
    async officeChoice(waId) {
      return officeChoices.get(waId) ?? null;
    },
    async setOfficeChoice(waId, businessId) {
      officeChoices.set(waId, businessId);
    },
    async businessAccount() {
      return opts.ownNumber === false ? null : { phoneNumberId: "SHOP_NUMBER", tokenSecretId: null };
    },
    async createQuickProduct(_b, name, price) {
      const p: Product = { id: `p${products.length + 1}`, name, unit: "each", price, onHand: 0, available: 0, reorderLevel: 0, trackStock: false, showInShop: false };
      products.push(p);
      return p;
    },
    async logInbound(_b, msg) {
      if (seen.has(msg.messageId)) return false;
      seen.add(msg.messageId);
      return true;
    },
    async setInboundText(id, text) {
      inboundTexts.set(id, text);
    },
    async findStaff(_b, phone, userId) {
      if (phone && staff[phone]) {
        if (userId) staffUserIds.set(userId, phone); // learned for when they hide their number
        return staff[phone];
      }
      const known = userId ? staffUserIds.get(userId) : undefined;
      return known ? staff[known] : null;
    },
    async linkStaffByCode(_b, code, userId) {
      const phone = linkCodes.get(code);
      if (!phone) return null;
      linkCodes.delete(code);
      staffUserIds.set(userId, phone);
      return staff[phone];
    },
    async changeWaUserId(_b, previous, current) {
      for (const map of [staffUserIds, userAddress]) {
        const v = map.get(previous);
        if (v !== undefined) {
          map.delete(previous);
          map.set(current, v);
        }
      }
    },
    async getOrCreateCustomer(_b, waId, name, userId) {
      const key = waCustomers.has(waId) ? waId : (userId && userAddress.get(userId)) || waId;
      if (userId && !userAddress.has(userId)) userAddress.set(userId, key);
      if (!waCustomers.has(key)) waCustomers.set(key, { id: `wc-${key}`, name: name ?? waId });
      return waCustomers.get(key)!;
    },
    async getOrCreateConversation(_b, waId, _party, userId) {
      const key = conversations.has(waId) ? waId : (userId && userAddress.get(userId)) || waId;
      if (userId && !userAddress.has(userId)) userAddress.set(userId, key);
      if (!conversations.has(key)) conversations.set(key, { id: `conv-${key}`, mode: "bot", state: {} });
      return structuredClone(conversations.get(key)!);
    },
    async updateConversation(id, patch) {
      const conv = [...conversations.values()].find((c) => c.id === id)!;
      if (patch.inbound) lastInbound.set(id, clock.toISOString());
      if (patch.mode) conv.mode = patch.mode;
      if (patch.state) conv.state = patch.state;
    },
    async logOutbound() {},
    async recentMessages() {
      return [];
    },
    async matchProducts(_b, q, o) {
      const ws = words(q);
      return products
        .filter((p) => (!o?.shopOnly || p.showInShop) && (p.name.toLowerCase() === q.toLowerCase() || ws.every((w) => p.name.toLowerCase().includes(w))))
        .map((p) => ({ id: p.id, name: p.name, unit: p.unit, price: p.price, onHand: p.onHand, available: p.available, reorderLevel: p.reorderLevel, trackStock: p.trackStock }));
    },
    async listCategories() {
      return [];
    },
    async shopProducts() {
      return products.filter((p) => p.showInShop && p.available > 0);
    },
    async catalogue() {
      return products.filter((p) => p.trackStock).map((p) => ({ name: p.name, unit: p.unit }));
    },
    async stockLevels(ids) {
      return products
        .filter((p) => ids.includes(p.id) && p.trackStock)
        .map((p) => ({ productId: p.id, name: p.name, unit: p.unit, available: p.available, reorderLevel: p.reorderLevel, lowStock: p.available <= p.reorderLevel }));
    },
    async lowStock() {
      return [];
    },
    async shopSettings() {
      return {
        vatRegistered: true,
        vatRateBp: 1400,
        pricesIncludeVat: true,
        maxDiscountBp: 1000,
        timezone: "Africa/Gaborone",
        creditApprovalLimit: 500000,
        requireOrderApproval: opts.requireOrderApproval ?? true,
        deliveryAreas: opts.deliveryAreas ?? [
          { name: "Tlokweng", fee: 15000 },
          { name: "Block 8", fee: 0 },
        ],
      };
    },
    async matchCustomers(_b, q): Promise<CustomerMatch[]> {
      const ws = words(q);
      return customers
        .filter((c) => ws.every((w) => c.name.toLowerCase().includes(w)))
        .map((c) => ({ id: c.id, name: c.name, phone: null, score: c.name.toLowerCase() === q.toLowerCase() ? 1 : 0.7 }));
    },
    async tradePrices(customerId, productIds) {
      if (!customers.find((c) => c.id === customerId)?.trade) return {};
      return Object.fromEntries(products.filter((p) => productIds.includes(p.id) && p.tradePrice != null).map((p) => [p.id, p.tradePrice!]));
    },
    async createCustomer(_b, name) {
      createdCustomers.push(name);
      const c = { id: `c${customers.length + 1}`, name, balance: 0, creditLimit: 0 };
      customers.push(c);
      return { id: c.id, name };
    },
    async customerBalance(id) {
      const c = customers.find((x) => x.id === id);
      return { balance: c?.balance ?? 0, creditLimit: c?.creditLimit ?? 0 };
    },
    async topDebtors() {
      return customers.filter((c) => c.balance > 0).map((c) => ({ name: c.name, balance: c.balance, oldestUnpaid: null }));
    },
    async getPending(userId) {
      return pending.get(userId) ?? null;
    },
    async savePending(_b, userId, kind, payload) {
      pending.set(userId, { kind, payload: structuredClone(payload), expiresAt: new Date(clock.getTime() + 15 * 60_000) });
    },
    async clearPending(userId) {
      pending.delete(userId);
    },
    async createSale(input) {
      sales.push({ customerId: input.customerId, method: input.method, items: input.items });
      saleUsers.push(input.userId);
      let total = 0;
      for (const it of input.items) {
        const p = products.find((x) => x.id === it.productId)!;
        p.onHand -= it.qty;
        p.available -= it.qty;
        const buyer = customers.find((c) => c.id === input.customerId);
        total += Math.round(it.qty * (it.unitPrice ?? (buyer?.trade && p.tradePrice != null ? p.tradePrice : p.price)));
      }
      const buyer = customers.find((c) => c.id === input.customerId);
      if (input.method === "credit" && buyer) buyer.balance += total;
      return { id: `s${sales.length}`, invoiceNo: `INV-${String(sales.length).padStart(5, "0")}`, total };
    },
    async recordPayment(input) {
      payments.push(input);
      customers.find((c) => c.id === input.customerId)!.balance -= input.amount;
      return { receiptNo: `RCPT-${String(payments.length).padStart(5, "0")}` };
    },
    async stockIn(input) {
      stockIns.push(input);
      const p = products.find((x) => x.id === input.productId)!;
      p.onHand += input.qty;
      p.available += input.qty;
    },
    async invoiceData(saleId) {
      const n = Number(saleId.slice(1));
      const sale = sales[n - 1];
      const items = sale.items.map((it) => {
        const p = products.find((x) => x.id === it.productId)!;
        const price = it.unitPrice ?? p.price;
        return { description: p.name, qty: it.qty, unit_price: price, line_total: Math.round(it.qty * price) };
      });
      const total = items.reduce((t, i) => t + i.line_total, 0);
      return {
        business: { name: "Molefe Hardware", trading_name: null, address: null, phone: null, email: null, vat_registered: true, vat_number: "P0123", vat_rate_bp: 1400, invoice_footer: null },
        sale: { invoice_no: `INV-${String(n).padStart(5, "0")}`, created_at: clock.toISOString(), payment_method: sale.method, subtotal_excl: total - Math.round((total * 1400) / 11400), vat_amount: Math.round((total * 1400) / 11400), total, status: "completed" },
        customer: null,
        served_by: "Kago",
        items,
        balance_after: null,
      };
    },
    async createQuote(input) {
      const items = input.items.map((i) => ({ productId: i.productId, qty: i.qty, unitPrice: i.unitPrice ?? products.find((p) => p.id === i.productId)!.price }));
      const q = {
        id: `q${quotes.length + 1}`,
        quoteNo: `QT-${String(quotes.length + 1).padStart(5, "0")}`,
        status: "open",
        customerId: input.customerId,
        customerName: input.customerName,
        validUntil: "2026-11-25",
        items,
      };
      quotes.push(q);
      return { id: q.id, quoteNo: q.quoteNo, total: items.reduce((t, i) => t + Math.round(i.qty * i.unitPrice), 0), validUntil: q.validUntil };
    },
    async quoteData(quoteId) {
      const q = quotes.find((x) => x.id === quoteId)!;
      const items = q.items.map((i) => ({ description: products.find((p) => p.id === i.productId)!.name, qty: i.qty, unit_price: i.unitPrice, line_total: Math.round(i.qty * i.unitPrice) }));
      const total = items.reduce((t, i) => t + i.line_total, 0);
      return {
        kind: "quote" as const,
        valid_until: q.validUntil,
        business: { name: "Molefe Hardware", trading_name: null, address: null, phone: null, email: null, vat_registered: true, vat_number: "P0123", vat_rate_bp: 1400, invoice_footer: null },
        sale: { invoice_no: q.quoteNo, created_at: clock.toISOString(), payment_method: null, subtotal_excl: total, vat_amount: 0, total, status: q.status },
        customer: q.customerName ? { name: q.customerName, phone: null, company: null } : null,
        served_by: "Kago",
        items,
        balance_after: null,
      };
    },
    async findQuote(_b, quoteNo) {
      const q = quotes.find((x) => x.quoteNo === quoteNo);
      if (!q) return null;
      const items = q.items.map((i) => ({ description: products.find((p) => p.id === i.productId)!.name, qty: i.qty, unitPrice: i.unitPrice, lineTotal: Math.round(i.qty * i.unitPrice) }));
      const name = q.customerId ? customers.find((c) => c.id === q.customerId)!.name : q.customerName;
      return { id: q.id, quoteNo: q.quoteNo, status: q.status, total: items.reduce((t, i) => t + i.lineTotal, 0), validUntil: q.validUntil, customerId: q.customerId, customerName: name, items };
    },
    async convertQuote({ quoteId, userId, method }) {
      const q = quotes.find((x) => x.id === quoteId)!;
      if (q.status !== "open") throw new Error(`quotation ${q.quoteNo} is ${q.status}`);
      q.status = "accepted";
      return repo.createSale({ businessId: "b1", userId, customerId: q.customerId, method, items: q.items });
    },
    async productById(_b, id) {
      const p = products.find((x) => x.id === id);
      return p ? { id: p.id, name: p.name, unit: p.unit, price: p.price, onHand: p.onHand, available: p.available, reorderLevel: p.reorderLevel, trackStock: p.trackStock } : null;
    },
    async cart(_b, customerId) {
      const c = carts.get(customerId) ?? new Map();
      return [...c.entries()].map(([productId, qty]) => {
        const p = products.find((x) => x.id === productId)!;
        return { productId, name: p.name, unit: p.unit, price: p.price, qty, available: p.available, trackStock: p.trackStock };
      });
    },
    async cartSet(_b, customerId, productId, qty) {
      const c = carts.get(customerId) ?? new Map<string, number>();
      if (qty <= 0) c.delete(productId);
      else c.set(productId, qty);
      carts.set(customerId, c);
    },
    async placeOrder(input) {
      const lines = await repo.cart("b1", input.customerId);
      if (lines.length === 0) throw new Error("cart is empty");
      const items = lines.map((l) => ({ description: l.name, qty: l.qty, unitPrice: l.price, lineTotal: Math.round(l.qty * l.price) }));
      const itemsTotal = items.reduce((t, i) => t + i.lineTotal, 0);
      const fee = input.fulfilment === "delivery" ? (input.fee ?? 0) : 0;
      const wa = [...waCustomers.entries()].find(([, c]) => c.id === input.customerId)?.[0] ?? null;
      const order: OrderInfo = {
        id: `o${orders.length + 1}`,
        orderNo: `ORD-${String(orders.length + 1).padStart(5, "0")}`,
        status: (opts.requireOrderApproval ?? true) ? "pending_approval" : "confirmed",
        fulfilment: input.fulfilment,
        deliveryArea: input.area,
        deliveryAddress: input.address,
        deliveryLat: input.lat,
        deliveryLng: input.lng,
        driverId: null,
        driverName: null,
        deliveryFee: fee,
        itemsTotal,
        total: itemsTotal + fee,
        customerId: input.customerId,
        customerName: waCustomers.get(wa ?? "")?.name ?? customers.find((c) => c.id === input.customerId)?.name ?? "Customer",
        customerWaId: wa,
        createdAt: clock.toISOString(),
        rejectReason: null,
        saleId: null,
        paidOnline: false,
        items,
      };
      (order as OrderInfo & { productIds: string[] }).productIds = lines.map((l) => l.productId);
      orders.push(order);
      carts.delete(input.customerId);
      return structuredClone(order);
    },
    async customerOrders(customerId) {
      return orders.filter((o) => o.customerId === customerId).reverse();
    },
    async setOptOut(customerId, optedOut) {
      optOuts.set(customerId, optedOut);
    },
    async customerInvoices() {
      return [{ id: "s1", invoiceNo: "INV-00001", total: 250000, createdAt: clock.toISOString(), method: "credit" }];
    },
    async findOrder(_b, orderNo) {
      return orders.find((o) => o.orderNo === orderNo) ?? null;
    },
    async orderById(id) {
      return orders.find((o) => o.id === id) ?? null;
    },
    async openOrders() {
      return orders.filter((o) => ["pending_approval", "confirmed", "ready", "out_for_delivery"].includes(o.status));
    },
    async approveOrder(id, _u, fee) {
      const o = orders.find((x) => x.id === id)!;
      if (o.status !== "pending_approval") throw new Error("order not found or not waiting for approval");
      o.status = "confirmed";
      if (fee !== null) o.deliveryFee = fee;
      o.total = o.itemsTotal + o.deliveryFee;
      return o;
    },
    async rejectOrder(id, _u, reason) {
      const o = orders.find((x) => x.id === id)!;
      if (o.status !== "pending_approval") throw new Error("order not found or not waiting for approval");
      o.status = "rejected";
      o.rejectReason = reason;
      return o;
    },
    async setOrderStatus(id, status) {
      const o = orders.find((x) => x.id === id)!;
      if (!["confirmed", "ready", "out_for_delivery"].includes(o.status)) throw new Error("order not found or not active");
      o.status = status;
      return o;
    },
    async completeOrder(id, userId, method) {
      const o = orders.find((x) => x.id === id)! as OrderInfo & { productIds: string[] };
      if (!["confirmed", "ready", "out_for_delivery"].includes(o.status)) throw new Error("order not found or not active");
      const sale = await repo.createSale({
        businessId: "b1",
        userId,
        customerId: o.customerId,
        method,
        items: o.items.map((i, n) => ({ productId: o.productIds[n], qty: i.qty, unitPrice: i.unitPrice })),
      });
      o.status = "completed";
      o.saleId = sale.id;
      return sale;
    },
    async bookingSetup() {
      return {
        rules: { hours: opts.hours ?? DEFAULT_HOURS, slotMinutes: 30, minNoticeMinutes: 60, maxDaysAhead: 14, timezone: "Africa/Gaborone" },
        services,
        staff: (opts.bookable ?? []).map((id) => ({ id, name: staffName(id)!, hours: null })),
      };
    },
    async busyTimes() {
      return bookings.filter((b) => b.status === "pending" || b.status === "confirmed").map((b) => ({ staffId: b.staffId, start: new Date(b.startsAt), end: new Date(b.endsAt) }));
    },
    async createBooking(input) {
      const svc = services.find((x) => x.id === input.serviceId)!;
      const end = new Date(input.startsAt.getTime() + svc.minutes * 60000);
      if (bookings.some((b) => overlaps(b, input.staffId, input.startsAt, end))) throw new Error("slot_taken");
      const c = [...waCustomers.values()].find((x) => x.id === input.customerId);
      const held = svc.deposit > 0 && input.source === "whatsapp";
      const b: BookingInfo = {
        id: `bk${bookings.length + 1}`,
        bookingNo: `BK-${String(bookings.length + 1).padStart(5, "0")}`,
        status: held ? "pending" : "confirmed",
        serviceId: svc.id,
        serviceName: svc.name,
        staffId: input.staffId,
        staffName: staffName(input.staffId),
        startsAt: input.startsAt.toISOString(),
        endsAt: end.toISOString(),
        price: svc.price,
        deposit: held ? svc.deposit : 0,
        depositPaid: 0,
        holdUntil: held ? new Date(clock.getTime() + 2 * 3600_000).toISOString() : null,
        customerId: input.customerId,
        customerName: c?.name ?? "Customer",
        customerWaId: null,
      };
      bookings.push(b);
      return structuredClone(b);
    },
    async customerBookings(customerId) {
      return structuredClone(bookings.filter((b) => b.customerId === customerId && (b.status === "pending" || b.status === "confirmed")));
    },
    async bookingById(_b, id) {
      const b = bookings.find((x) => x.id === id);
      return b ? structuredClone(b) : null;
    },
    async rescheduleBooking(id, startsAt, staffId) {
      const b = bookings.find((x) => x.id === id)!;
      const sid = staffId ?? b.staffId;
      const end = new Date(startsAt.getTime() + (new Date(b.endsAt).getTime() - new Date(b.startsAt).getTime()));
      if (bookings.some((x) => x.id !== id && overlaps(x, sid, startsAt, end))) throw new Error("slot_taken");
      Object.assign(b, { startsAt: startsAt.toISOString(), endsAt: end.toISOString(), staffId: sid, staffName: staffName(sid) });
      return structuredClone(b);
    },
    async cancelBooking(id) {
      const b = bookings.find((x) => x.id === id)!;
      b.status = "cancelled";
      return structuredClone(b);
    },
    async groupMember(_b, customerId) {
      const m = groupMembers.get(customerId);
      return m ? structuredClone(m) : null;
    },
    async paymentTargets(customerId) {
      return structuredClone(paymentTargets.get(customerId) ?? []);
    },
    async proofSettings() {
      return { names: ["Demo Hardware"], paymentDetails: opts.paymentDetails ?? null, timezone: "Africa/Gaborone" };
    },
    async earlierProofs(_b, reference, sha256) {
      const earlier = (p: ProofInfo | undefined): Earlier | null => (p ? { createdAt: p.createdAt, status: p.status, customerName: p.customerName } : null);
      return {
        samePhoto: earlier(paymentProofs.find((p) => p.sha256 === sha256)),
        sameReference: earlier(reference ? paymentProofs.find((p) => p.status !== "rejected" && p.reference?.toLowerCase() === reference.toLowerCase()) : undefined),
      };
    },
    async createPaymentProof(input) {
      const c = [...waCustomers.entries()].find(([, x]) => x.id === input.customerId);
      const p = {
        id: `pop${paymentProofs.length + 1}`,
        status: "pending" as const,
        customerId: input.customerId,
        customerName: c?.[1].name ?? "Customer",
        customerWaId: c?.[0] ?? null,
        amount: input.facts?.amount ?? null,
        method: input.facts?.method ?? null,
        reference: input.facts?.reference ?? null,
        kind: input.target?.kind ?? null,
        targetId: input.target?.targetId ?? null,
        targetLabel: input.target?.label ?? null,
        warnings: input.warnings,
        confirmedAmount: null,
        createdAt: clock.toISOString(),
        sha256: input.sha256,
      };
      paymentProofs.push(p);
      return structuredClone(p);
    },
    async paymentProofById(_b, id) {
      const p = paymentProofs.find((x) => x.id === id);
      return p ? structuredClone(p) : null;
    },
    async confirmPaymentProof(id, _u, input) {
      const p = paymentProofs.find((x) => x.id === id)!;
      if (p.status !== "pending") throw new Error(`this payment has already been ${p.status}`);
      Object.assign(p, { status: "confirmed", confirmedAmount: input.amount, kind: input.kind, targetId: input.targetId });
      proofPayments.push({ proofId: id, ...input });
      return structuredClone(p);
    },
    async rejectPaymentProof(id) {
      const p = paymentProofs.find((x) => x.id === id)!;
      if (p.status !== "pending") throw new Error("this payment has already been checked");
      p.status = "rejected";
      return structuredClone(p);
    },
    async customerJobs(customerId) {
      return structuredClone(jobs.filter((j) => j.customerId === customerId && !["collected", "declined", "cancelled"].includes(j.status)));
    },
    async jobById(_b, id) {
      const j = jobs.find((x) => x.id === id);
      return j ? structuredClone(j) : null;
    },
    async respondJobQuote(id, approve) {
      const j = jobs.find((x) => x.id === id)!;
      if (j.status !== "quoted") throw new Error("this quote has already been answered");
      j.status = approve ? "approved" : "declined";
      return structuredClone(j);
    },
    async createPaymentLink(input) {
      if (!opts.payments) return null;
      paymentLinks.push(input);
      return `https://pay.test/PAY-${paymentLinks.length}`;
    },
    async createLayby(input) {
      const lines = input.items.map((i) => ({ productId: i.productId, qty: i.qty, unitPrice: i.unitPrice ?? products.find((p) => p.id === i.productId)!.price }));
      const total = lines.reduce((t, l) => t + Math.round(l.qty * l.unitPrice), 0);
      const c = customers.find((x) => x.id === input.customerId);
      const l = {
        id: `lb${laybys.length + 1}`,
        laybyNo: `LB-${String(laybys.length + 1).padStart(5, "0")}`,
        status: input.deposit >= total ? ("paid" as const) : ("open" as const),
        total,
        paid: input.deposit,
        dueDate: "2027-02-09",
        customerId: input.customerId,
        customerName: c?.name ?? "Customer",
        customerWaId: c ? `wa-${c.id}` : null,
        items: lines.map((x) => ({ description: products.find((p) => p.id === x.productId)!.name, qty: x.qty })),
        lines,
      };
      laybys.push(l);
      return l;
    },
    async findLayby(_b, no) {
      return laybys.find((l) => l.laybyNo === no) ?? null;
    },
    async laybyPay(id, _u, amount) {
      const l = laybys.find((x) => x.id === id)!;
      l.paid += amount;
      if (l.paid >= l.total) l.status = "paid";
      return { receiptNo: "RCPT-00009", layby: l };
    },
    async collectLayby(id, userId) {
      const l = laybys.find((x) => x.id === id)!;
      l.status = "collected";
      return repo.createSale({ businessId: "b1", userId, customerId: l.customerId, method: "layby", items: l.lines });
    },
    async customerLaybys(customerId) {
      return laybys.filter((l) => l.customerId === customerId && (l.status === "open" || l.status === "paid"));
    },
    async assignDriver(orderId, driverId) {
      const o = orders.find((x) => x.id === orderId)!;
      o.driverId = driverId;
      o.driverName = Object.values(staff).find((u) => u.id === driverId)?.name ?? null;
      return o;
    },
    async driverOrders(driverId) {
      return orders.filter((o) => o.driverId === driverId && ["confirmed", "ready", "out_for_delivery"].includes(o.status));
    },
    async markPickedUp() {},
    async setDeliveryProof(orderId, mediaId) {
      proofs.set(orderId, mediaId);
    },
    async receivePurchaseOrder(_b, poNo) {
      return poNo === "PO-00001" ? { ok: true as const, supplier: "Builders Depot", lines: 2 } : { ok: false as const, message: `I couldn't find purchase order *${poNo}*.` };
    },
    async staffToAlert(_b, roles) {
      return Object.entries(staff)
        .filter(([, u]) => roles.includes(u.role))
        .map(([phone, u]) => ({ userId: u.id, name: u.name, role: u.role, waId: phone.slice(1), lastInboundAt: lastInbound.get(`conv-${phone.slice(1)}`) ?? null }));
    },
    async staffById(userId) {
      const e = Object.entries(staff).find(([, u]) => u.id === userId);
      return e ? { userId, name: e[1].name, role: e[1].role, waId: e[0].slice(1), lastInboundAt: lastInbound.get(`conv-${e[0].slice(1)}`) ?? null } : null;
    },
    async conversationFor(_b, waId) {
      if (!conversations.has(waId)) conversations.set(waId, { id: `conv-${waId}`, mode: "bot", state: {} });
      const c = conversations.get(waId)!;
      return { id: c.id, lastInboundAt: lastInbound.get(c.id) ?? null, mode: c.mode };
    },
    async createApproval(input) {
      const a = { id: `a${approvals.length + 1}`, status: "pending", ...input };
      approvals.push(a);
      return { id: a.id };
    },
    async getApproval(id) {
      return approvals.find((a) => a.id === id) ?? null;
    },
    async decideApproval(id, _u, approved) {
      const a = approvals.find((x) => x.id === id);
      if (!a || a.status !== "pending") return false;
      a.status = approved ? "approved" : "rejected";
      return true;
    },
    async submitCashUp(input) {
      cashUps.push({ cash: input.cash, card: input.card, mobile: input.mobile, date: input.date });
      const expectedCash = 300000, expectedCard = 0, expectedMobile = 50000;
      return { expectedCash, expectedCard, expectedMobile, difference: input.cash + input.card + input.mobile - (expectedCash + expectedCard + expectedMobile) };
    },
    async branches() {
      return branches;
    },
    async staffBranch(_b, userId) {
      const b = branches.find((x) => x.id === staffBranches[userId]) ?? branches[0];
      return { id: b.id, name: b.name };
    },
    async branchStock(_b, productIds) {
      return branches.flatMap((b) => productIds.map((productId) => ({ productId, branchId: b.id, onHand: qtyAt(b.id, productId) })));
    },
    async transferStock(input) {
      for (const i of input.items) {
        branchQty.set(`${input.fromBranch}:${i.productId}`, qtyAt(input.fromBranch, i.productId) - i.qty);
        branchQty.set(`${input.toBranch}:${i.productId}`, qtyAt(input.toBranch, i.productId) + i.qty);
      }
      const transferNo = `TR-${String(transfers.length + 1).padStart(5, "0")}`;
      transfers.push({ transferNo, from: input.fromBranch, to: input.toBranch, approvedBy: input.approvedBy, items: input.items });
      return { transferNo };
    },
    async customerPoints(_b, customerId) {
      return { enabled: loyalty.enabled, points: loyalty.points[customerId] ?? 0, pointValue: 10, minRedeem: 100 };
    },
    async redeemPoints(input) {
      loyalty.points[input.customerId] -= input.points;
      const c = customers.find((x) => x.id === input.customerId)!;
      c.balance -= input.points * 10;
      payments.push({ customerId: input.customerId, amount: input.points * 10, method: "loyalty" });
      return { receiptNo: "RCPT-00042", value: input.points * 10, pointsLeft: loyalty.points[input.customerId], customerWaId: input.customerId === "c1" ? "26772000001" : null };
    },
    async clockIn(_b, userId) {
      const open = shifts.find((s) => s.userId === userId && !s.to);
      if (open) return { at: open.from, started: false };
      shifts.push({ userId, from: clock, to: null });
      return { at: clock, started: true };
    },
    async clockOut(userId) {
      const open = shifts.find((s) => s.userId === userId && !s.to);
      if (!open) return null;
      open.to = clock;
      return { from: open.from, to: clock };
    },
    async staffSales(_b, userId) {
      const mine = sales.filter((_s, i) => saleUsers[i] === userId);
      const total = mine.reduce((t, s) => t + s.items.reduce((a, i) => a + Math.round(i.qty * (i.unitPrice ?? products.find((p) => p.id === i.productId)!.price)), 0), 0);
      return { count: mine.length, total, salesExcl: Math.round(total / 1.14), commissionBp: commissionBp[userId] ?? 0 };
    },
    async applyStockCount(input) {
      const countNo = `SC-${String(stockCounts.length + 1).padStart(5, "0")}`;
      stockCounts.push({ countNo, userId: input.userId, approvedBy: input.approvedBy, items: input.items });
      let value = 0;
      const lines = input.items.map((i) => {
        const p = products.find((x) => x.id === i.productId)!;
        const system = p.onHand;
        const variance = i.counted - system;
        p.onHand += variance;
        p.available += variance;
        value += Math.round(variance * p.price * 0.8); // fake cost = 80% of price
        return { name: p.name, system, counted: i.counted, variance };
      });
      return { countNo, varianceValue: value, lines };
    },
    async saveReceipt(_b, userId, data, mimeType) {
      receipts.push({ id: `rc${receipts.length + 1}`, userId, mimeType, size: data.length });
      return `rc${receipts.length}`;
    },
    async recordExpense(input) {
      const expenseNo = `EXP-${String(expenses.length + 1).padStart(5, "0")}`;
      const { businessId, ...rest } = input;
      void businessId;
      expenses.push({ expenseNo, ...rest });
      return { expenseNo };
    },
    async expensesTotal(_b, fromDate, toDate) {
      const by = new Map<string, number>();
      for (const e of expenses.filter((x) => x.date >= fromDate && x.date < toDate)) by.set(e.category, (by.get(e.category) ?? 0) + e.amount);
      const byCategory = [...by].map(([category, total]) => ({ category, total })).sort((a, b) => b.total - a.total);
      const vat = expenses.filter((x) => x.date >= fromDate && x.date < toDate).reduce((s, e) => s + e.vat, 0);
      return { total: byCategory.reduce((s, c) => s + c.total, 0), vat, byCategory };
    },
    async salesSummary() {
      return { count: 12, revenue: 1840000, vat: 225965, grossProfit: 312000, creditSales: 250000 };
    },
    async topProducts() {
      return [{ name: "Cement 42.5N 50kg", qty: 120, revenue: 1140000 }];
    },
  };

  let n = 0;
  /** `who`: as a WhatsApp-username user — `phone: null` hides the number, `userId` is their user id. */
  const say = async (from: string, content: InboundContent | string, who: { phone?: string | null; userId?: string } = {}, phoneNumberId = "SHOP_NUMBER") => {
    const msg: InboundMessage = {
      phoneNumberId,
      from,
      ...("phone" in who && { phone: who.phone }),
      ...(who.userId && { userId: who.userId }),
      profileName: "Tumelo",
      messageId: `m${++n}`,
      timestamp: clock,
      content: typeof content === "string" ? { kind: "text", text: content } : content,
      raw: {},
    };
    const outcome = await handleInbound(
      {
        repo,
        ai: opts.ai ?? null,
        stt: opts.stt ?? null,
        now: () => clock,
        officeNumberId: "OFFICE_NUMBER",
        messengerFor: (account) => ({
          send: async (to, out) => (sent.push({ to, msg: out, via: account.phoneNumberId }), { ok: true, messageId: `o${n}` }),
          downloadMedia: async (mediaId) =>
            mediaId === "missing" ? null : mediaId.startsWith("img") ? { data: Buffer.from(`image:${mediaId}`), mimeType: "image/jpeg" } : { data: Buffer.from(`audio:${mediaId}`), mimeType: "audio/ogg" },
          sendFile: async (to, file, caption) => (files.push({ to, filename: file.filename, data: file.data, caption }), { ok: true, messageId: `f${n}` }),
        }),
      },
      msg,
    );
    return { outcome, msg };
  };
  const tap = (from: string, id: string, title = id) => say(from, { kind: "button", id, title });
  /** A message to the Morekisi office number instead of the shop's own number. */
  const office = (from: string, content: InboundContent | string) => say(from, content, {}, "OFFICE_NUMBER");
  const pick = (from: string, id: string, title = id) => say(from, { kind: "list", id, title });

  const textOf = (m: OutboundMessage) => (m.type === "text" ? m.text : "body" in m ? m.body : "");
  const lastText = () => textOf(sent.at(-1)!.msg);
  const last = () => sent.at(-1)!.msg;
  const advance = (minutes: number) => (clock = new Date(clock.getTime() + minutes * 60_000));

  const sentTo = (waId: string) => sent.filter((x) => x.to === waId).map((x) => textOf(x.msg));
  const loc = (from: string, lat: number, lng: number, address?: string) => say(from, { kind: "location", lat, lng, address });
  return { repo, office, officeChoices, bookings, jobs, paymentTargets, groupMembers, paymentProofs, proofPayments, sent, files, say, tap, pick, loc, last, lastText, textOf, sentTo, conversations, customers, products, pending, sales, payments, stockIns, createdCustomers, quotes, orders, carts, approvals, cashUps, transfers, loyalty, shifts, stockCounts, receipts, expenses, optOuts, proofs, laybys, paymentLinks, inboundTexts, usage, stockAlerts, linkCodes, staffUserIds, advance };
}
