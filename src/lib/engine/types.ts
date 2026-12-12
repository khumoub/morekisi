import type { Earlier, PaymentTarget, ProofFacts, ProofKind, ProofMethod } from "@/lib/payments/proof-match";
import type { InboundMessage } from "@/lib/whatsapp/inbound";
import type { OutboundMessage } from "@/lib/whatsapp/outbound";
import type { LlmProvider } from "@/lib/ai/provider";
import type { InvoiceData } from "@/lib/pdf/invoice";
import type { BookableStaff, Busy, SlotRules } from "@/lib/bookings/slots";
import type { GroupRules, MemberPosition } from "@/lib/groups/ledger";
import type { Country, MoneyMethod } from "@/lib/countries";

/** Drivers only use WhatsApp, for the deliveries assigned to them. */
export type Role = "owner" | "manager" | "staff" | "driver";

export interface Business {
  id: string;
  name: string;
  welcomeMessage: string | null;
  /** The shop's trial or subscription has ended, or it was suspended: the bot stays quiet. */
  paused?: boolean;
  /** False once the shop has used its monthly AI allowance (the bot falls back to simple commands). */
  aiAllowed?: boolean;
  /** The shop's published WhatsApp Flow for checkout details; null → ask step by step. */
  checkoutFlowId?: string | null;
  /** What the business sells: products (cart and orders), services (bookings) or both; or a savings group / burial society. */
  businessType?: BusinessType;
  /** The business's country pack (currency, phone numbers, mobile money); Botswana when not given. */
  country?: Country;
}

/** "group": a savings group (motshelo) or burial society; its customers are its members. */
export type BusinessType = "retail" | "services" | "both" | "group";

export interface GroupMemberView {
  rules: GroupRules;
  position: MemberPosition;
  loans: { id: string; loanNo: string; owed: number; dueOn: string }[];
  dependants: number;
  /** "YYYY-MM-DD" in the group's time zone. */
  today: string;
}

export interface WaAccount {
  phoneNumberId: string;
  tokenSecretId: string | null;
}

export interface StaffUser {
  id: string;
  name: string;
  role: Role;
}

export interface Customer {
  id: string;
  name: string;
}

export type Party = { kind: "staff"; user: StaffUser } | { kind: "customer"; customer: Customer };

export interface ConversationState {
  /** Staff can test the storefront from their own phone with "/shop". */
  staffTestingShop?: boolean;
  /** Current storefront step, e.g. "awaiting_quote_items", "awaiting_qty", "checkout_area". */
  step?: string;
  /** Product the customer tapped, waiting for a quantity. */
  productId?: string;
  /** Quantity said before the product was clear ("10 cement" with two cements). */
  pendingQty?: number;
  /** Checkout answers collected so far. */
  checkout?: CheckoutState;
  /** Booking answers collected so far (services businesses). */
  booking?: BookingState;
  /** Wrong "join <code>" attempts from this chat (capped, so codes can't be guessed). */
  joinFails?: number;
}

export interface BookingState {
  serviceId?: string;
  /** Who with; null = anyone available (or the business has nobody set to take bookings). */
  staffId?: string | null;
  date?: string;
  /** ISO instant the customer picked, waiting for "Book it". */
  startsAt?: string;
  /** Changing the time of this booking instead of making a new one. */
  rescheduleId?: string;
}

export interface ServiceInfo {
  id: string;
  name: string;
  price: number; // thebe
  minutes: number;
  deposit: number; // thebe
}

export interface BookingSetup {
  rules: SlotRules;
  services: ServiceInfo[];
  staff: BookableStaff[];
}

/** A customer's proof of payment (screenshot) waiting for, or after, a person's check. */
export interface ProofInfo {
  id: string;
  status: "pending" | "confirmed" | "rejected";
  customerId: string;
  customerName: string;
  customerWaId: string | null;
  amount: number | null;
  method: ProofMethod | null;
  reference: string | null;
  kind: ProofKind | null;
  targetId: string | null;
  targetLabel: string | null;
  warnings: string[];
  confirmedAmount: number | null;
  createdAt: string;
}

export type JobStatus = "received" | "quoted" | "approved" | "in_progress" | "ready" | "collected" | "declined" | "cancelled";

/** A job card: work done on a customer's item (repairs, alterations...). */
export interface JobInfo {
  id: string;
  jobNo: string;
  status: JobStatus;
  item: string;
  itemRef: string | null;
  problem: string | null;
  promisedOn: string | null;
  staffId: string | null;
  staffName: string | null;
  customerId: string;
  customerName: string;
  customerWaId: string | null;
  lines: { kind: "part" | "labour"; description: string; qty: number; unitPrice: number }[];
  /** What the customer pays, VAT included. */
  total: number;
  /** Paid online before collection. */
  paid: number;
  createdAt: string;
}

export type BookingStatus = "pending" | "confirmed" | "completed" | "cancelled" | "no_show";

export interface BookingInfo {
  id: string;
  bookingNo: string;
  status: BookingStatus;
  serviceId: string;
  serviceName: string;
  staffId: string | null;
  staffName: string | null;
  startsAt: string;
  endsAt: string;
  price: number;
  deposit: number;
  depositPaid: number;
  holdUntil: string | null;
  customerId: string;
  customerName: string;
  customerWaId: string | null;
}

export interface CheckoutState {
  fulfilment?: "delivery" | "collection";
  area?: string | null;
  /** thebe; null = area not on the list, staff will set the fee */
  fee?: number | null;
  address?: string | null;
  lat?: number | null;
  lng?: number | null;
}

export interface Conversation {
  id: string;
  mode: "bot" | "human";
  state: ConversationState;
}

export interface ProductMatch {
  id: string;
  name: string;
  unit: string;
  price: number; // thebe
  onHand: number;
  available: number;
  reorderLevel: number;
  trackStock: boolean;
}

export interface Category {
  id: string;
  name: string;
}

export interface ShopProduct {
  id: string;
  name: string;
  unit: string;
  price: number;
  available: number;
}

export type PaymentMethod = MoneyMethod | "credit" | "layby" | "loyalty";

export interface ShopSettings {
  vatRegistered: boolean;
  vatRateBp: number;
  pricesIncludeVat: boolean;
  maxDiscountBp: number;
  timezone: string;
  creditApprovalLimit: number;
  requireOrderApproval: boolean;
  deliveryAreas: { name: string; fee: number }[];
}

export interface CartLine {
  productId: string;
  name: string;
  unit: string;
  price: number;
  qty: number;
  available: number;
  trackStock: boolean;
}

export interface OrderInfo {
  id: string;
  orderNo: string;
  status: "pending_approval" | "confirmed" | "ready" | "out_for_delivery" | "completed" | "rejected" | "cancelled";
  fulfilment: "delivery" | "collection";
  deliveryArea: string | null;
  deliveryAddress: string | null;
  deliveryLat: number | null;
  deliveryLng: number | null;
  driverId: string | null;
  driverName: string | null;
  deliveryFee: number;
  itemsTotal: number;
  total: number;
  customerId: string;
  customerName: string;
  customerWaId: string | null;
  createdAt: string;
  rejectReason: string | null;
  saleId: string | null;
  /** Paid with an online payment link before delivery/collection. */
  paidOnline: boolean;
  items: { description: string; qty: number; unitPrice: number; lineTotal: number }[];
}

export interface LaybyInfo {
  id: string;
  laybyNo: string;
  status: "open" | "paid" | "collected" | "cancelled";
  total: number;
  paid: number;
  dueDate: string;
  customerId: string;
  customerName: string;
  customerWaId: string | null;
  items: { description: string; qty: number }[];
}

/** A staff member to alert, with when they last messaged (for WhatsApp's 24-hour window). */
export interface StaffContact {
  userId: string;
  name: string;
  role: Role;
  waId: string;
  lastInboundAt: string | null;
}

export interface CustomerMatch {
  id: string;
  name: string;
  phone: string | null;
  score: number;
}

export interface PendingAction {
  kind: string;
  payload: unknown;
  expiresAt: Date;
}

export interface QuoteSummary {
  id: string;
  quoteNo: string;
  /** open | accepted | cancelled | expired (open but past its date) */
  status: string;
  total: number;
  validUntil: string;
  customerId: string | null;
  customerName: string | null;
  items: { description: string; qty: number; unitPrice: number; lineTotal: number }[];
}

export interface SalesSummary {
  count: number;
  revenue: number;
  vat: number;
  grossProfit: number;
  creditSales: number;
}

export interface StockLevel {
  productId: string;
  name: string;
  unit: string;
  available: number;
  reorderLevel: number;
  lowStock: boolean;
}

/** Everything the engine needs from the database. Implemented with Supabase in `supabase-repo.ts`. */
/** A customer waiting for a product that's available again. */
export interface StockAlert {
  alertId: string;
  customerId: string;
  customerName: string;
  waId: string;
  lastInboundAt: string | null;
  productId: string;
  productName: string;
  unit: string;
  price: number;
}

/** What a customer bought last (order or sale), for "same as last time". */
export interface LastPurchase {
  ref: string; // ORD-00012 / INV-00034
  date: string;
  items: { productId: string; name: string; qty: number }[];
}

export interface Repo {
  /** "🔔 Tell me when it's in": false when they already asked for this product. */
  requestStockAlert?(businessId: string, customerId: string, productId: string): Promise<boolean>;
  dueStockAlerts?(businessId: string): Promise<StockAlert[]>;
  markStockAlertsNotified?(alertIds: string[]): Promise<void>;
  /** The customer's most recent WhatsApp order or purchase with products still sold. */
  lastPurchase?(businessId: string, customerId: string): Promise<LastPurchase | null>;
  /** Counts one AI request against the shop's monthly allowance. */
  recordAiUsage?(businessId: string): Promise<void>;
  findAccount(phoneNumberId: string): Promise<{ business: Business; account: WaAccount } | null>;
  /** The Morekisi office number: every business where this person is active staff (by phone, or WhatsApp user id). */
  staffMemberships?(phoneE164: string | null, userId: string | null): Promise<{ business: Business; staff: StaffUser }[]>;
  /** Which business someone working in several chose on the office number. */
  officeChoice?(waId: string): Promise<string | null>;
  setOfficeChoice?(waId: string, businessId: string): Promise<void>;
  /** The shop's own connected WhatsApp number, if any. */
  businessAccount?(businessId: string): Promise<WaAccount | null>;
  /** A product added from a WhatsApp sale ("sold 2 bread at 10"): not stock-tracked until stock is received. */
  createQuickProduct?(businessId: string, name: string, price: number): Promise<ProductMatch>;
  /** Stores the inbound message. Returns false if this message id was already processed (Meta retries). */
  logInbound(businessId: string, msg: InboundMessage, party: Party | null, conversationId?: string): Promise<boolean>;
  /**
   * Staff by registered phone, or by WhatsApp user id for people who hide their number behind a
   * username. Matching by phone with a user id present remembers the id for next time.
   */
  findStaff(businessId: string, phoneE164: string | null, userId?: string | null): Promise<StaffUser | null>;
  /** `waId` is the reply address (phone digits, or the user id when the number is hidden). */
  getOrCreateCustomer(businessId: string, waId: string, profileName?: string, userId?: string | null): Promise<Customer>;
  getOrCreateConversation(businessId: string, waId: string, party: Party, userId?: string | null): Promise<Conversation>;
  /** "join 123456": links a staff member's hidden number using the code from the Staff page. */
  linkStaffByCode?(businessId: string, code: string, userId: string): Promise<StaffUser | null>;
  /** WhatsApp re-issued someone's user id (e.g. they changed number). */
  changeWaUserId?(businessId: string, previousUserId: string, userId: string, phone: string | null): Promise<void>;
  updateConversation(
    conversationId: string,
    patch: { mode?: Conversation["mode"]; state?: ConversationState; inbound?: boolean },
  ): Promise<void>;
  logOutbound(
    businessId: string,
    conversationId: string,
    to: string,
    msg: OutboundMessage,
    waMessageId?: string,
    /** Staff member who sent it from the dashboard inbox (null = the bot). */
    sentBy?: string,
  ): Promise<void>;
  /** Replaces the stored text of an inbound message (e.g. with a voice note's transcript). */
  setInboundText(waMessageId: string, text: string): Promise<void>;
  /** Last messages of a conversation, oldest first. */
  recentMessages(conversationId: string, limit: number): Promise<{ direction: "in" | "out"; text: string }[]>;

  // Catalogue
  /** Fuzzy product search. `shopOnly` hides products not shown to customers (e.g. the Delivery service). */
  matchProducts(businessId: string, query: string, opts?: { shopOnly?: boolean }): Promise<ProductMatch[]>;
  listCategories(businessId: string): Promise<Category[]>;
  shopProducts(businessId: string, categoryId?: string): Promise<ShopProduct[]>;
  /** Active product names for the AI prompt (not services like Delivery). */
  catalogue(businessId: string): Promise<{ name: string; unit: string }[]>;
  stockLevels(productIds: string[]): Promise<StockLevel[]>;
  lowStock(businessId: string, limit: number): Promise<StockLevel[]>;
  shopSettings(businessId: string): Promise<ShopSettings>;

  // Customers
  matchCustomers(businessId: string, query: string): Promise<CustomerMatch[]>;
  /** Trade prices for a trade customer (product id → price); empty for other customers. */
  tradePrices(customerId: string, productIds: string[]): Promise<Record<string, number>>;
  createCustomer(businessId: string, name: string): Promise<Customer>;
  customerBalance(customerId: string): Promise<{ balance: number; creditLimit: number }>;
  topDebtors(businessId: string, limit: number): Promise<{ name: string; balance: number; oldestUnpaid: string | null }[]>;

  // Waiting for Confirm/Cancel (one per staff member)
  getPending(userId: string): Promise<PendingAction | null>;
  savePending(businessId: string, userId: string, kind: string, payload: unknown): Promise<void>;
  clearPending(userId: string): Promise<void>;

  // Writes (each one database transaction)
  createSale(input: {
    businessId: string;
    userId: string;
    customerId: string | null;
    method: PaymentMethod;
    items: { productId: string; qty: number; unitPrice: number | null }[];
  }): Promise<{ id: string; invoiceNo: string; total: number }>;
  recordPayment(input: {
    businessId: string;
    userId: string;
    customerId: string;
    amount: number;
    method: Exclude<PaymentMethod, "credit">;
  }): Promise<{ receiptNo: string }>;
  stockIn(input: {
    businessId: string;
    userId: string;
    productId: string;
    qty: number;
    unitCost: number | null;
    supplier: string | null;
  }): Promise<void>;
  invoiceData(saleId: string): Promise<InvoiceData>;

  // Quotations
  createQuote(input: {
    businessId: string;
    userId: string;
    customerId: string | null;
    customerName: string | null;
    items: { productId: string; qty: number; unitPrice: number | null }[];
  }): Promise<{ id: string; quoteNo: string; total: number; validUntil: string }>;
  quoteData(quoteId: string): Promise<InvoiceData>;
  findQuote(businessId: string, quoteNo: string): Promise<QuoteSummary | null>;
  convertQuote(input: { quoteId: string; userId: string; method: PaymentMethod }): Promise<{ id: string; invoiceNo: string; total: number }>;

  // Customers ordering
  productById(businessId: string, productId: string): Promise<ProductMatch | null>;
  cart(businessId: string, customerId: string): Promise<CartLine[]>;
  cartSet(businessId: string, customerId: string, productId: string, qty: number): Promise<void>;
  placeOrder(input: {
    businessId: string;
    customerId: string;
    fulfilment: "delivery" | "collection";
    area: string | null;
    fee: number | null;
    address: string | null;
    lat: number | null;
    lng: number | null;
  }): Promise<OrderInfo>;
  customerOrders(customerId: string, limit: number): Promise<OrderInfo[]>;
  /** Customer replied STOP (true) or START (false): reminders and promotions. */
  setOptOut(customerId: string, optedOut: boolean): Promise<void>;
  customerInvoices(customerId: string, limit: number): Promise<{ id: string; invoiceNo: string; total: number; createdAt: string; method: string }[]>;

  // Orders (staff side)
  findOrder(businessId: string, orderNo: string): Promise<OrderInfo | null>;
  orderById(orderId: string): Promise<OrderInfo | null>;
  openOrders(businessId: string): Promise<OrderInfo[]>;
  approveOrder(orderId: string, userId: string, deliveryFee: number | null): Promise<OrderInfo>;
  rejectOrder(orderId: string, userId: string, reason: string): Promise<OrderInfo>;
  setOrderStatus(orderId: string, status: "ready" | "out_for_delivery" | "cancelled"): Promise<OrderInfo>;
  completeOrder(orderId: string, userId: string, method: PaymentMethod): Promise<{ id: string; invoiceNo: string; total: number }>;

  /** Goods for a purchase order arrived (everything as ordered). */
  receivePurchaseOrder(businessId: string, poNo: string, userId: string): Promise<{ ok: true; supplier: string; lines: number } | { ok: false; message: string }>;

  // Online payments (null when no gateway is configured)
  // Bookings (services businesses)
  bookingSetup(businessId: string): Promise<BookingSetup>;
  busyTimes(businessId: string, from: Date, to: Date): Promise<Busy[]>;
  /** Throws Error("slot_taken") when someone else just took the time. */
  createBooking(input: { businessId: string; customerId: string; serviceId: string; staffId: string | null; startsAt: Date; source: "whatsapp" | "dashboard"; notes?: string | null; userId?: string | null }): Promise<BookingInfo>;
  /** Upcoming bookings that can still be changed (pending or confirmed). */
  customerBookings(customerId: string): Promise<BookingInfo[]>;
  bookingById(businessId: string, bookingId: string): Promise<BookingInfo | null>;
  rescheduleBooking(bookingId: string, startsAt: Date, staffId?: string | null): Promise<BookingInfo>;
  cancelBooking(bookingId: string, reason: string | null): Promise<BookingInfo>;
  // Proof of payment (customer screenshots)
  paymentTargets(customerId: string): Promise<PaymentTarget[]>;
  /** For checking a proof: the business's names, how it gets paid, and its time zone. */
  proofSettings(businessId: string): Promise<{ names: string[]; paymentDetails: string | null; timezone: string }>;
  earlierProofs(businessId: string, reference: string | null, sha256: string): Promise<{ sameReference: Earlier | null; samePhoto: Earlier | null }>;
  createPaymentProof(input: {
    businessId: string;
    customerId: string;
    receiptId: string;
    sha256: string;
    caption: string | null;
    facts: ProofFacts | null;
    target: PaymentTarget | null;
    warnings: string[];
  }): Promise<ProofInfo>;
  paymentProofById(businessId: string, proofId: string): Promise<ProofInfo | null>;
  /** Records the payment. Throws when it was already checked or the target isn't open. */
  confirmPaymentProof(proofId: string, userId: string, input: { amount: number; method: PaymentMethod; kind: ProofKind; targetId: string | null }): Promise<ProofInfo>;
  rejectPaymentProof(proofId: string, userId: string, reason: string | null): Promise<ProofInfo>;

  // Savings groups and burial societies
  /** The customer's membership of this group, or null when they aren't on the member list. */
  groupMember(businessId: string, customerId: string): Promise<GroupMemberView | null>;

  // Job cards (repairs)
  /** The customer's jobs that aren't finished with (not collected, declined or cancelled). */
  customerJobs(customerId: string): Promise<JobInfo[]>;
  jobById(businessId: string, jobId: string): Promise<JobInfo | null>;
  /** The customer approved or declined a quote. Throws when it was already answered. */
  respondJobQuote(jobId: string, approve: boolean): Promise<JobInfo>;
  createPaymentLink(input: {
    businessId: string;
    customerId: string;
    kind: "balance" | "order" | "layby" | "booking" | "job" | "contribution" | "group_loan";
    targetId: string | null;
    amount: number;
    description: string;
  }): Promise<string | null>;

  // Lay-bye
  createLayby(input: {
    businessId: string;
    userId: string;
    customerId: string;
    items: { productId: string; qty: number; unitPrice: number | null }[];
    deposit: number;
    method: PaymentMethod;
  }): Promise<LaybyInfo>;
  findLayby(businessId: string, laybyNo: string): Promise<LaybyInfo | null>;
  laybyPay(laybyId: string, userId: string, amount: number, method: PaymentMethod): Promise<{ receiptNo: string; layby: LaybyInfo }>;
  collectLayby(laybyId: string, userId: string): Promise<{ id: string; invoiceNo: string; total: number }>;
  customerLaybys(customerId: string): Promise<LaybyInfo[]>;

  // Drivers
  assignDriver(orderId: string, driverId: string): Promise<OrderInfo>;
  driverOrders(driverId: string): Promise<OrderInfo[]>;
  markPickedUp(orderId: string): Promise<void>;
  setDeliveryProof(orderId: string, mediaId: string): Promise<void>;

  // Alerts and approvals
  staffToAlert(businessId: string, roles: Role[]): Promise<StaffContact[]>;
  /** Conversation of any contact of the shop (created if needed), for logging messages sent to them. */
  conversationFor(businessId: string, waId: string): Promise<{ id: string; lastInboundAt: string | null; mode: "bot" | "human" }>;
  createApproval(input: { businessId: string; requestedBy: string; kind: string; payload: unknown; summary: string; reason: string }): Promise<{ id: string }>;
  getApproval(approvalId: string): Promise<{ id: string; businessId: string; requestedBy: string; kind: string; payload: unknown; summary: string; status: string } | null>;
  decideApproval(approvalId: string, userId: string, approved: boolean): Promise<boolean>;
  staffById(userId: string): Promise<StaffContact | null>;
  submitCashUp(input: { businessId: string; userId: string; date: string; cash: number; card: number; mobile: number; notes: string | null }): Promise<{ expectedCash: number; expectedCard: number; expectedMobile: number; difference: number }>;

  // Staff time and commission
  clockIn(businessId: string, userId: string): Promise<{ at: Date; started: boolean }>;
  /** null when the person wasn't clocked in. */
  clockOut(userId: string): Promise<{ from: Date; to: Date } | null>;
  /** Completed sales the person recorded in [from, to), excl. VAT, and their commission rate. */
  staffSales(businessId: string, userId: string, from: Date, to: Date): Promise<{ count: number; salesExcl: number; total: number; commissionBp: number }>;

  // Loyalty
  customerPoints(businessId: string, customerId: string): Promise<{ enabled: boolean; points: number; pointValue: number; minRedeem: number }>;
  /** Turns points into account credit. */
  redeemPoints(input: { businessId: string; userId: string; customerId: string; points: number }): Promise<{ receiptNo: string; value: number; pointsLeft: number; customerWaId: string | null }>;

  // Branches
  /** Active branches, main first. */
  branches(businessId: string): Promise<{ id: string; name: string; isMain: boolean }[]>;
  /** Where a staff member works (their branch, else the main branch). */
  staffBranch(businessId: string, userId: string): Promise<{ id: string; name: string }>;
  /** On hand per branch for these products (only branches that have had stock). */
  branchStock(businessId: string, productIds: string[]): Promise<{ productId: string; branchId: string; onHand: number }[]>;
  transferStock(input: {
    businessId: string;
    userId: string;
    fromBranch: string;
    toBranch: string;
    approvedBy: string | null;
    items: { productId: string; qty: number }[];
  }): Promise<{ transferNo: string }>;

  // Stock counts
  applyStockCount(input: {
    businessId: string;
    userId: string;
    approvedBy: string | null;
    items: { productId: string; counted: number }[];
  }): Promise<{ countNo: string; varianceValue: number; lines: { name: string; system: number; counted: number; variance: number }[] }>;

  // Expenses
  /** Stores a receipt photo; returns its id (attached to an expense when confirmed). */
  saveReceipt(businessId: string, userId: string | null, data: Buffer, mimeType: string): Promise<string>;
  recordExpense(input: {
    businessId: string;
    userId: string;
    date: string;
    category: string;
    description: string;
    payee: string | null;
    amount: number;
    vat: number;
    method: Exclude<PaymentMethod, "credit" | "layby" | "loyalty">;
    receiptId: string | null;
  }): Promise<{ expenseNo: string }>;
  /** Expenses (not voided, VAT-inclusive totals) with spent_on in [from, to) as local dates YYYY-MM-DD. */
  expensesTotal(businessId: string, fromDate: string, toDate: string): Promise<{ total: number; vat: number; byCategory: { category: string; total: number }[] }>;

  // Reports (read-only)
  salesSummary(businessId: string, from: Date, to: Date): Promise<SalesSummary>;
  topProducts(businessId: string, from: Date, to: Date, limit: number): Promise<{ name: string; qty: number; revenue: number }[]>;
}

/** A file to send on WhatsApp (uploaded to Meta, then sent as a document). */
export interface OutboundFile {
  data: Buffer;
  filename: string;
  mimeType: string;
}

/** Sends WhatsApp messages from the shop's number. */
export interface Messenger {
  send(to: string, msg: OutboundMessage): Promise<{ ok: boolean; messageId?: string }>;
  /** `url`, when returned, is stored with the logged message (the chat simulator returns a data: URL). */
  sendFile(to: string, file: OutboundFile, caption?: string): Promise<{ ok: boolean; messageId?: string; url?: string }>;
  /** Downloads media a user sent (voice notes, photos). Optional: not available in the simulator. */
  downloadMedia?(mediaId: string): Promise<{ data: Buffer; mimeType: string } | null>;
}

export interface Context {
  repo: Repo;
  business: Business;
  conversation: Conversation;
  party: Party;
  message: InboundMessage;
  /** The AI, or null when not configured (simple keyword commands still work). */
  ai: LlmProvider | null;
  now: Date;
  /** Sends to the person who wrote, and logs it. */
  reply: (msg: OutboundMessage) => Promise<void>;
  /** Sends a file (e.g. invoice PDF) to the person who wrote, and logs it. */
  replyFile: (file: OutboundFile, caption?: string) => Promise<void>;
  /** Sends to someone else in this shop's WhatsApp (a customer or staff member), and logs it in their chat. */
  sendTo: (waId: string, msg: OutboundMessage) => Promise<boolean>;
  /** Sends a file to someone else, and logs it. */
  sendFileTo: (waId: string, file: OutboundFile, caption?: string) => Promise<boolean>;
  /** Downloads a photo/voice note the person sent (absent in the simulator). */
  downloadMedia?: (mediaId: string) => Promise<{ data: Buffer; mimeType: string } | null>;
}
