/**
 * Online payment gateways. Morekisi creates a payment request, the gateway hosts the checkout,
 * and the gateway tells us (webhook) when it's paid. To add a real gateway (e.g. DPO Pay, a bank
 * or a mobile-money provider), implement this interface in one file and register it below.
 *
 *   PAYMENT_GATEWAY=test   built-in test checkout at /pay/<ref> (local development and demos)
 *   PAYMENT_GATEWAY=none   (default) no payment links; customers pay by the details on invoices
 */
export interface CheckoutRequest {
  ref: string;
  amount: number; // thebe
  description: string;
  customerPhone: string | null;
}

export interface PaymentGateway {
  readonly name: string;
  createCheckout(req: CheckoutRequest): Promise<{ url: string; providerRef: string | null }>;
  /** Reads a webhook call; returns the paid reference, or null if it isn't a valid "paid" notification. */
  parseWebhook(req: Request): Promise<{ ref: string; method: "card" | "orange_money" | "myzaka" | "smega" | "eft"; providerRef: string | null } | null>;
}

const appUrl = () => (process.env.APP_URL ?? "http://localhost:3000").replace(/\/$/, "");

/** Test gateway: a checkout page inside Morekisi that "pays" when you press the button. Never for real money. */
export const testGateway: PaymentGateway = {
  name: "test",
  async createCheckout(req) {
    return { url: `${appUrl()}/pay/${req.ref}`, providerRef: null };
  },
  async parseWebhook(req) {
    const body = (await req.json().catch(() => null)) as { ref?: string; secret?: string; method?: string } | null;
    const secret = process.env.PAYMENT_TEST_SECRET ?? "local-test-gateway";
    if (!body?.ref || body.secret !== secret) return null;
    const method = (["card", "orange_money", "myzaka", "smega", "eft"].includes(body.method ?? "") ? body.method : "card") as "card";
    return { ref: body.ref, method, providerRef: `test-${Date.now()}` };
  },
};

export function getGateway(): PaymentGateway | null {
  switch ((process.env.PAYMENT_GATEWAY ?? "none").toLowerCase()) {
    case "test":
      return testGateway;
    default:
      return null;
  }
}
