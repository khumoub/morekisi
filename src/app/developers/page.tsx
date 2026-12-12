import Link from "next/link";
import type { ReactNode } from "react";
import { SCOPES, RATE_LIMIT } from "@/lib/api/keys";
import { EVENTS } from "@/lib/webhooks/events";

export const metadata = { title: "Developer guide · Morekisi API and webhooks", description: "Connect a POS, ERP, accounting or CRM system to a Morekisi shop." };

const Code = ({ children }: { children: string }) => <pre className="my-3 overflow-x-auto rounded-lg bg-neutral-900 p-4 text-xs leading-relaxed text-neutral-100">{children}</pre>;
const H2 = ({ id, children }: { id: string; children: ReactNode }) => (
  <h2 id={id} className="mt-12 mb-3 scroll-mt-6 text-xl font-semibold">
    {children}
  </h2>
);
const C = ({ children }: { children: ReactNode }) => <code className="rounded bg-neutral-100 px-1 py-0.5 text-[0.85em] dark:bg-neutral-800">{children}</code>;

const ENDPOINTS: [string, string, string, string][] = [
  ["GET", "/shop", "any", "The shop: name, country, currency, time zone, and this key's permissions."],
  ["GET", "/products", "products:read", "Products, newest first. Filter: active=true|false."],
  ["GET", "/products/{id}", "products:read", "One product, with stock on hand and available."],
  ["POST", "/products", "products:write", "Add a product: name and price are needed."],
  ["PATCH", "/products/{id}", "products:write", "Change a product: send only the fields to change."],
  ["GET", "/stock", "products:read", "Stock of every stock-tracked product (all branches together)."],
  ["POST", "/stock/counts", "stock:write", "Set stock to what was counted: { items: [{ product_id, counted }], branch_id? }."],
  ["GET", "/customers", "customers:read", "Customers, newest first, with what they owe. Filters: phone, from, to."],
  ["GET", "/customers/{id}", "customers:read", "One customer."],
  ["POST", "/customers", "customers:write", "Add a customer: name is needed; a phone number lets the WhatsApp bot recognise them."],
  ["PATCH", "/customers/{id}", "customers:write", "Change a customer."],
  ["GET", "/sales", "sales:read", "Sales and credit notes (returns), newest first, with their lines. Filters: from, to, customer_id."],
  ["GET", "/sales/{id}", "sales:read", "One sale or credit note."],
  ["POST", "/sales", "sales:write", "Record a sale: stock, VAT, the cash-up and reports treat it like any other sale."],
  ["GET", "/payments", "payments:read", "Payments customers made towards their accounts. Filters: from, to, customer_id."],
  ["GET", "/payments/{id}", "payments:read", "One payment."],
  ["POST", "/payments", "payments:write", "Record a payment towards a customer's account."],
  ["GET", "/orders", "orders:read", "WhatsApp and online shop orders. Filters: status, from, to."],
  ["GET", "/orders/{id}", "orders:read", "One order with its lines."],
];

export default function DevelopersPage() {
  return (
    <main className="mx-auto max-w-3xl px-4 py-10 text-[15px] leading-relaxed">
      <Link href="/" className="text-sm font-semibold text-emerald-700">
        Morekisi
      </Link>
      <h1 className="mt-4 text-3xl font-bold">API and webhooks</h1>
      <p className="mt-3 text-neutral-600 dark:text-neutral-400">
        Connect a Morekisi shop to a POS, accounting package, ERP, online store or CRM. The <strong>API</strong> lets your system read and change the shop&apos;s products, stock, customers, sales and
        payments. <strong>Webhooks</strong> tell your system the moment something happens in the shop, wherever it happened: the counter, WhatsApp, the online shop or the API.
      </p>
      <nav className="mt-6 flex flex-wrap gap-x-4 gap-y-1 text-sm text-emerald-700">
        {[
          ["start", "Getting started"],
          ["conventions", "Conventions"],
          ["endpoints", "Endpoints"],
          ["sales", "Recording sales"],
          ["webhooks", "Webhooks"],
          ["verify", "Checking signatures"],
          ["limits", "Limits and errors"],
        ].map(([id, label]) => (
          <a key={id} href={`#${id}`} className="underline">
            {label}
          </a>
        ))}
      </nav>

      <H2 id="start">Getting started</H2>
      <ol className="list-decimal space-y-2 pl-5">
        <li>
          The shop owner creates an API key in Morekisi under <strong>Settings → Integrations</strong>, ticking only what your system needs, and gives it to you. The key is shown once.
        </li>
        <li>
          Send it with every request as <C>Authorization: Bearer mk_live_…</C>. The key decides which shop you are working with.
        </li>
        <li>Start with a request that only reads:</li>
      </ol>
      <Code>{`curl https://<morekisi address>/api/v1/shop \\
  -H "Authorization: Bearer mk_live_..."

{ "object": "shop", "id": "…", "name": "Molefe Hardware", "country": "BW",
  "currency": "BWP", "currency_minor_units": 2, "timezone": "Africa/Gaborone",
  "scopes": ["products:read", "sales:read"] }`}</Code>
      <p>
        Keep keys on your server, never in a website or phone app that customers can download. If a key leaks, the owner cancels it in the same place and makes a new one.
      </p>

      <H2 id="conventions">Conventions</H2>
      <ul className="list-disc space-y-2 pl-5">
        <li>
          Base address: <C>https://&lt;morekisi address&gt;/api/v1</C>. Requests and responses are JSON (send <C>Content-Type: application/json</C>).
        </li>
        <li>
          <strong>Money is a whole number in the currency&apos;s smallest unit</strong>: <C>9500</C> is P95.00 (thebe for pula). The shop&apos;s currency is in <C>GET /shop</C> and in every webhook.
          Prices include VAT the way the shop shows them.
        </li>
        <li>Times are ISO 8601 with a time zone. Filters <C>from</C> and <C>to</C> take a date or a time; <C>to</C> is not included.</li>
        <li>Ids are UUIDs. Objects carry an <C>object</C> field: product, customer, sale, payment, order, stock.</li>
        <li>
          Lists return <C>{`{ "object": "list", "data": [...], "has_more": true, "next_starting_after": "<id>" }`}</C>, newest first. Ask for the next page with{" "}
          <C>?starting_after=&lt;id&gt;</C>; <C>?limit=</C> is 1 to 100 (default 50).
        </li>
        <li>Unknown fields are refused rather than ignored, so typing mistakes show up straight away.</li>
      </ul>

      <h3 className="mt-6 mb-2 font-semibold">Permissions (scopes)</h3>
      <table className="w-full text-left text-sm">
        <tbody className="divide-y divide-neutral-200 dark:divide-neutral-800">
          {SCOPES.map((s) => (
            <tr key={s.id}>
              <td className="py-1.5 pr-3">
                <C>{s.id}</C>
              </td>
              <td className="py-1.5">{s.label}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <H2 id="endpoints">Endpoints</H2>
      <div className="overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead className="text-neutral-500">
            <tr>
              <th className="py-1.5 pr-3 font-medium">Request</th>
              <th className="py-1.5 pr-3 font-medium">Needs</th>
              <th className="py-1.5 font-medium">What it does</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-neutral-200 dark:divide-neutral-800">
            {ENDPOINTS.map(([m, p, scope, what]) => (
              <tr key={m + p}>
                <td className="py-1.5 pr-3 whitespace-nowrap">
                  <span className="font-semibold">{m}</span> <C>{p}</C>
                </td>
                <td className="py-1.5 pr-3 whitespace-nowrap text-xs">{scope}</td>
                <td className="py-1.5">{what}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <h3 className="mt-6 mb-2 font-semibold">A product</h3>
      <Code>{`{ "object": "product", "id": "…", "name": "Cement 42.5N 50kg", "sku": "CEM425",
  "barcode": "6001234567890", "unit": "bag", "kind": "product", "category": "Cement & Sand",
  "price": 9500, "trade_price": 8800, "cost_price": 7800, "reorder_level": 50,
  "track_stock": true, "active": true, "show_in_shop": true,
  "stock": { "on_hand": 54, "available": 50, "low": false },
  "created_at": "2026-12-09T18:29:37+00:00" }`}</Code>
      <p>
        Fields you can send to <C>POST /products</C> and <C>PATCH /products/&#123;id&#125;</C>: name, sku, barcode, unit, price, trade_price, cost_price, reorder_level, active, show_in_shop,
        track_stock, description. To change stock, use <C>POST /stock/counts</C>.
      </p>
      <h3 className="mt-6 mb-2 font-semibold">A customer</h3>
      <Code>{`{ "object": "customer", "id": "…", "name": "Kabelo Molefe", "phone": "+26771234567",
  "company": "Molefe Builders", "tags": ["builder"], "trade": true, "credit_limit": 500000,
  "balance": 65000, "notes": null, "source": "whatsapp", "created_at": "…" }`}</Code>
      <p>
        <C>balance</C> is what the customer owes the shop. Phone numbers can be sent in local or international form and are stored in international form (+267…). Find a customer by phone with{" "}
        <C>GET /customers?phone=71234567</C>.
      </p>

      <H2 id="sales">Recording sales</H2>
      <p>
        <C>POST /sales</C> records a sale exactly as if it was made at the shop&apos;s counter: stock goes down, it appears in sales, the cash-up and reports, and a credit sale goes on the
        customer&apos;s account.
      </p>
      <Code>{`curl -X POST https://<morekisi address>/api/v1/sales \\
  -H "Authorization: Bearer mk_live_..." -H "Content-Type: application/json" \\
  -d '{
    "reference": "7b1f9c62-3a51-4d2e-9a0e-5b8c1d2e3f40",
    "payment_method": "cash",
    "customer_id": null,
    "sold_at": "2026-12-12T10:15:00+02:00",
    "items": [
      { "product_id": "…", "qty": 2 },
      { "product_id": "…", "qty": 1, "unit_price": 11000 }
    ]
  }'`}</Code>
      <ul className="list-disc space-y-2 pl-5">
        <li>
          <C>reference</C> is a UUID your system makes for each sale. Sending the same reference again (after a timeout, say) does not record it twice: you get the sale already recorded, with status
          200 instead of 201. Webhook events for the sale carry it as <C>reference</C>, so you can recognise your own sales.
        </li>
        <li>
          <C>payment_method</C>: <C>cash</C>, <C>card</C>, <C>eft</C>, <C>credit</C> (on the customer&apos;s account; needs <C>customer_id</C>) or the country&apos;s mobile money, e.g.{" "}
          <C>orange_money</C>, <C>myzaka</C>, <C>smega</C>, <C>mpesa</C>.
        </li>
        <li>
          Leave out <C>unit_price</C> to charge the shop&apos;s price (the trade price for trade customers). <C>sold_at</C> is optional, for sales made earlier (up to 30 days back).
        </li>
        <li>The response is the sale, with its invoice number, VAT and totals worked out by Morekisi.</li>
      </ul>

      <H2 id="webhooks">Webhooks</H2>
      <p>
        The owner adds your address under <strong>Settings → Integrations → Webhooks</strong>, chooses the events, and gives you the signing secret (<C>whsec_…</C>). Morekisi then POSTs each event
        to your address as JSON:
      </p>
      <Code>{`POST /your/webhook   (Content-Type: application/json)
Morekisi-Event: sale.created
Morekisi-Event-Id: 3f2c…          same for every retry of this event
Morekisi-Delivery: 1842
Morekisi-Signature: t=1765534500,v1=5d41402abc4b2a76b9719d911017c592…

{ "id": "3f2c…", "object": "event", "type": "sale.created",
  "created_at": "2026-12-12T08:15:01Z", "business_id": "…", "currency": "BWP",
  "data": { "object": "sale", "id": "…", "number": "INV-00072", "kind": "sale",
            "status": "completed", "total": 83600, "vat": 10267, "items": [ … ], … } }`}</Code>
      <table className="w-full text-left text-sm">
        <tbody className="divide-y divide-neutral-200 dark:divide-neutral-800">
          {EVENTS.map((e) => (
            <tr key={e.id}>
              <td className="py-1.5 pr-3 whitespace-nowrap">
                <C>{e.id}</C>
              </td>
              <td className="py-1.5">{e.label}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <ul className="mt-4 list-disc space-y-2 pl-5">
        <li>
          <C>data</C> is the object as the API shows it (a sale, customer, product, payment or order). Stock events carry the product id, the change and the new levels. <C>order.updated</C> adds{" "}
          <C>previous_status</C>.
        </li>
        <li>
          Answer with any 2xx status within 10 seconds; do slow work afterwards. Anything else is retried after 1 minute, 5 minutes, 30 minutes, 2 hours, 6 hours, 12 hours and 24 hours. An address
          that fails everything for 3 days is switched off and the owner sees why.
        </li>
        <li>
          Events can arrive more than once and out of order: use <C>Morekisi-Event-Id</C> to skip repeats, and fetch the object from the API if you need its latest state.
        </li>
        <li>Addresses must use https. Redirects are not followed.</li>
        <li>
          The owner can send a <C>ping</C> test event from the same page.
        </li>
      </ul>

      <H2 id="verify">Checking signatures</H2>
      <p>
        Check every event before trusting it. <C>v1</C> is the HMAC-SHA256 (hex) of <C>&lt;t&gt;.&lt;raw body&gt;</C> with the signing secret. Use the raw body exactly as received, and refuse
        timestamps more than 5 minutes old.
      </p>
      <Code>{`// Node.js
import { createHmac, timingSafeEqual } from "node:crypto";

function verify(secret, rawBody, header) {
  const parts = Object.fromEntries(header.split(",").map((p) => p.split("=")));
  if (Math.abs(Date.now() / 1000 - Number(parts.t)) > 300) return false;
  const expected = createHmac("sha256", secret).update(\`\${parts.t}.\${rawBody}\`).digest();
  const given = Buffer.from(parts.v1 ?? "", "hex");
  return given.length === expected.length && timingSafeEqual(given, expected);
}`}</Code>
      <Code>{`# Python
import hmac, hashlib, time

def verify(secret: str, raw_body: bytes, header: str) -> bool:
    parts = dict(p.split("=", 1) for p in header.split(","))
    if abs(time.time() - int(parts["t"])) > 300:
        return False
    expected = hmac.new(secret.encode(), parts["t"].encode() + b"." + raw_body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected, parts.get("v1", ""))`}</Code>

      <H2 id="limits">Limits and errors</H2>
      <ul className="list-disc space-y-2 pl-5">
        <li>
          {RATE_LIMIT} requests a minute per key. Every response has <C>X-RateLimit-Limit</C> and <C>X-RateLimit-Remaining</C>; over the limit you get 429 with <C>Retry-After</C> (seconds).
        </li>
        <li>
          Errors look like <C>{`{ "error": { "code": "invalid_request", "message": "\\"price\\" must be a whole number…" } }`}</C>. Messages are written to be shown to people.
        </li>
      </ul>
      <table className="mt-3 w-full text-left text-sm">
        <tbody className="divide-y divide-neutral-200 dark:divide-neutral-800">
          {[
            ["400 invalid_request / invalid_json", "Something in the request is wrong; the message says what."],
            ["401 unauthorized", "No key, a mistyped key, or a cancelled key."],
            ["402 subscription_inactive", "The shop's Morekisi subscription has run out."],
            ["403 forbidden", "The key doesn't have the permission this needs."],
            ["404 not_found", "No such address, or no object with that id in this shop."],
            ["409 conflict", "The code, barcode or phone number is already used."],
            ["415 unsupported_media_type", "Send JSON with Content-Type: application/json."],
            ["422 rejected", "Valid, but the shop's rules refuse it (e.g. a product that isn't stock-tracked in a stock count)."],
            ["429 rate_limited", "Slow down; try again after Retry-After seconds."],
            ["500 server_error", "Our side failed. Retry later; POST /sales with the same reference is always safe to retry."],
          ].map(([code, what]) => (
            <tr key={code}>
              <td className="py-1.5 pr-3 whitespace-nowrap">
                <C>{code}</C>
              </td>
              <td className="py-1.5">{what}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="mt-10 text-sm text-neutral-500">Questions about connecting a system: ask the shop owner to contact Morekisi support.</p>
    </main>
  );
}
