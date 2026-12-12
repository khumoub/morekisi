import { headers } from "next/headers";
import QRCode from "qrcode";
import { requireRole } from "@/lib/auth/session";
import { userClient } from "@/lib/db/user";
import { formatDeliveryAreas, type DeliveryArea } from "@/lib/delivery-areas";
import { ActionForm } from "@/components/action-form";
import { Card, Checkbox, Field, Input, PageHeader, Select, Textarea } from "@/components/ui";
import { formatHours, normaliseHours } from "@/lib/bookings/slots";
import { changeCountry, saveSettings } from "./actions";
import { COUNTRIES, COUNTRY_CODES, walletList, walletNames } from "@/lib/countries";
import { formatMoney } from "@/lib/money";

export const metadata = { title: "Shop settings · Morekisi" };

export default async function SettingsPage() {
  const { current } = await requireRole("owner");
  const cur = current.currency;
  const db = await userClient();
  const { data: b, error } = await db.from("businesses").select("*").eq("id", current.businessId).single();
  if (error) throw new Error(error.message);
  const { data: wa } = await db.from("wa_accounts").select("display_phone").eq("business_id", current.businessId).eq("active", true).maybeSingle();

  const h = await headers();
  const origin = `${h.get("x-forwarded-proto") ?? "https"}://${h.get("x-forwarded-host") ?? h.get("host")}`;
  const shopUrl = `${origin}/s/${b.slug}`;
  const chatUrl = wa ? `https://wa.me/${wa.display_phone.replace(/\D/g, "")}?text=${encodeURIComponent("hi")}` : null;
  const qr = (text: string) => QRCode.toString(text, { type: "svg", margin: 1, errorCorrectionLevel: "M" });
  const [shopQr, chatQr] = await Promise.all([qr(shopUrl), chatUrl ? qr(chatUrl) : Promise.resolve(null)]);

  return (
    <>
      <PageHeader title="Shop settings" description="These details appear on invoices, quotations and in your WhatsApp shop." />
      <ActionForm action={saveSettings} submitLabel="Save settings" className="space-y-6">
        <Card>
          <h2 className="mb-4 font-semibold">Shop details</h2>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Shop name">
              <Input name="name" defaultValue={b.name} required />
            </Field>
            <Field label="Registered / trading name" hint="If different, e.g. Molefe Holdings (Pty) Ltd">
              <Input name="trading_name" defaultValue={b.trading_name ?? ""} />
            </Field>
            <Field label="Address">
              <Input name="address" defaultValue={b.address ?? ""} placeholder={current.country.code === "BW" ? "Plot 123, Broadhurst, Gaborone" : "Street, area, town"} />
            </Field>
            <Field label="Phone">
              <Input name="phone" defaultValue={b.phone ?? ""} />
            </Field>
            <Field label="Email">
              <Input name="email" type="email" defaultValue={b.email ?? ""} />
            </Field>
          </div>
        </Card>

        <Card>
          <h2 className="mb-4 font-semibold">VAT and invoices</h2>
          <div className="space-y-4">
            <Checkbox name="vat_registered" label={`VAT registered (${Number(b.vat_rate_bp) / 100}%)`} defaultChecked={b.vat_registered} />
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label={`VAT number (${current.country.taxAuthority})`}>
                <Input name="vat_number" defaultValue={b.vat_number ?? ""} placeholder={current.country.code === "BW" ? "P01234567890" : ""} className="max-w-xs" />
              </Field>
              <Field label="VAT rate (%)" hint={`The standard rate in ${current.country.name} is ${current.country.vatBp / 100}%. Change it only if the law changes.`}>
                <Input name="vat_rate" inputMode="decimal" defaultValue={String(Number(b.vat_rate_bp) / 100)} className="max-w-[8rem]" />
              </Field>
            </div>
            <Checkbox name="prices_include_vat" label="My prices include VAT" defaultChecked={b.prices_include_vat} />
            <Field label="Invoice footer" hint="Bank and mobile money details for customers paying later.">
              <Textarea
                name="invoice_footer"
                rows={3}
                defaultValue={b.invoice_footer ?? ""}
                placeholder={`Bank name · Acc 62000000000 · Branch 280267\n${walletNames(current.country)[0]}: ${current.country.examplePhone}`}
              />
            </Field>
            <Field
              label="How customers pay you"
              hint={`Your ${walletNames(current.country).join(" / ")} numbers and bank accounts, with the names on them. When a customer sends a screenshot of a payment, we warn you if it went to someone else. Blank = use the invoice footer.`}
            >
              <Textarea name="payment_details" rows={2} maxLength={500} defaultValue={b.payment_details ?? ""} placeholder={`${walletNames(current.country)[0]} ${current.country.examplePhone} (Neo Molefe) · Bank 62000000000 (Demo Hardware)`} />
            </Field>
          </div>
        </Card>

        <Card>
          <h2 className="mb-1 font-semibold">Public shop page and QR codes</h2>
          <p className="mb-4 text-sm text-neutral-500">
            A page with your products that anyone can open. Every product has an “Order on WhatsApp” button that starts the order in
            your chat. Share it on Facebook, Google or print the QR codes for your counter and window.
          </p>
          <Checkbox name="public_shop_enabled" label="Show my public shop page" defaultChecked={b.public_shop_enabled} />
          <div className="mt-4 grid gap-6 sm:grid-cols-2">
            <div>
              <p className="text-sm font-medium">Shop page</p>
              <a href={shopUrl} target="_blank" className="break-all text-sm text-emerald-700 underline">
                {shopUrl}
              </a>
              {!b.public_shop_enabled && <p className="text-xs text-amber-700">Turned off. Tick the box and save to publish it.</p>}
              <div className="mt-2 w-40 rounded-lg bg-white p-2 ring-1 ring-neutral-200" dangerouslySetInnerHTML={{ __html: shopQr }} />
              <a href={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(shopQr)}`} download={`${b.slug}-shop-qr.svg`} className="text-xs text-emerald-700 underline">
                Download QR
              </a>
            </div>
            {chatUrl && chatQr && (
              <div>
                <p className="text-sm font-medium">Chat on WhatsApp</p>
                <a href={chatUrl} target="_blank" className="break-all text-sm text-emerald-700 underline">
                  {chatUrl}
                </a>
                <div className="mt-2 w-40 rounded-lg bg-white p-2 ring-1 ring-neutral-200" dangerouslySetInnerHTML={{ __html: chatQr }} />
                <a href={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(chatQr)}`} download={`${b.slug}-whatsapp-qr.svg`} className="text-xs text-emerald-700 underline">
                  Download QR
                </a>
              </div>
            )}
          </div>
        </Card>

        <Card>
          <h2 className="mb-4 font-semibold">WhatsApp shop</h2>
          <div className="space-y-4">
            <Field label="Welcome message" hint="The first thing customers see. Leave empty for the default.">
              <Textarea
                name="welcome_message"
                rows={2}
                defaultValue={b.welcome_message ?? ""}
                placeholder={`Welcome to ${b.name} 👋 Browse our products, ask for a quotation or chat to our team.`}
              />
            </Field>
            <Checkbox
              name="require_order_approval"
              label="Staff approve every customer order before it's confirmed (recommended)"
              defaultChecked={b.require_order_approval}
            />
            <Field label="Delivery areas and fees" hint='One per line, e.g. "Tlokweng = 150" or "Block 8 = free".'>
              <Textarea
                name="delivery_areas"
                rows={4}
                defaultValue={formatDeliveryAreas((b.delivery_areas ?? []) as DeliveryArea[])}
                placeholder={"Tlokweng = 150\nMogoditshane = 200"}
              />
            </Field>
          </div>
        </Card>

        <Card>
          <h2 className="mb-1 font-semibold">What you sell and bookings</h2>
          <p className="mb-4 text-sm text-neutral-500">
            Service businesses take bookings on WhatsApp: customers pick a service, a person, a day and a time, and get reminders. Add services under{" "}
            {b.business_type === "retail" ? "Products" : "Services"} and choose who takes bookings under Staff.
          </p>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Kind of business">
              <Select name="business_type" defaultValue={b.business_type}>
                <option value="retail">We sell products</option>
                <option value="services">We offer services (bookings)</option>
                <option value="both">Both</option>
                <option value="group">Savings group or burial society</option>
              </Select>
            </Field>
            <Field label="Opening hours" hint="One line per day or range of days, e.g. “Mon-Fri 08:00-17:00”, “Sun closed”.">
              <Textarea name="opening_hours" rows={4} defaultValue={formatHours(normaliseHours(b.opening_hours))} />
            </Field>
            <Field label="Booking times every">
              <Select name="slot_minutes" defaultValue={String(b.slot_minutes)}>
                {[10, 15, 20, 30, 45, 60].map((m) => (
                  <option key={m} value={m}>
                    {m} minutes
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Bookings need at least" hint="How long before the time a customer can still book on WhatsApp.">
              <Select name="booking_notice_minutes" defaultValue={String(b.booking_notice_minutes)}>
                {[
                  [0, "No notice"],
                  [30, "30 minutes"],
                  [60, "1 hour"],
                  [120, "2 hours"],
                  [240, "4 hours"],
                  [1440, "1 day"],
                ].map(([v, l]) => (
                  <option key={v} value={v}>
                    {l}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Customers can book up to (days ahead)">
              <Input name="booking_days_ahead" inputMode="numeric" defaultValue={String(b.booking_days_ahead)} />
            </Field>
          </div>
        </Card>

        <Card>
          <h2 className="mb-1 font-semibold">Loyalty points</h2>
          <p className="mb-4 text-sm text-neutral-500">
            Customers earn points on money they pay (not on credit until it&apos;s paid). Staff redeem them on WhatsApp, e.g. “Kabelo redeems 200 points”: the value is credited to the customer&apos;s account. Customers see their points under “my account”.
          </p>
          <div className="mb-4">
            <Checkbox name="loyalty_enabled" label="Run a loyalty programme" defaultChecked={b.loyalty_enabled} />
          </div>
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label={`Points per ${cur.symbol}10 paid`}>
              <Input name="loyalty_points_per_10" inputMode="decimal" defaultValue={String(b.loyalty_points_per_10)} />
            </Field>
            <Field label={`Value of 1 point (${cur.symbol})`}>
              <Input name="loyalty_point_value" inputMode="decimal" defaultValue={(Number(b.loyalty_point_value) / 100).toFixed(2)} />
            </Field>
            <Field label="Minimum points to redeem">
              <Input name="loyalty_min_redeem" inputMode="numeric" defaultValue={String(b.loyalty_min_redeem)} />
            </Field>
          </div>
          <p className="mt-2 text-xs text-neutral-500">
            Now: {String(b.loyalty_points_per_10)} point(s) per {cur.symbol}10 × {formatMoney(Number(b.loyalty_point_value), cur)} = {((Number(b.loyalty_points_per_10) * Number(b.loyalty_point_value)) / 10).toFixed(1)}% back to customers.
          </p>
        </Card>

        <Card>
          <h2 className="mb-4 font-semibold">Owner controls</h2>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={`Credit sales above this need your approval (${cur.symbol})`}>
              <Input
                name="credit_approval_limit"
                inputMode="decimal"
                defaultValue={(Number(b.credit_approval_limit) / 100).toFixed(2)}
              />
            </Field>
            <Field label="Staff can give discounts up to (%)" hint="Bigger discounts at the counter need an owner or manager; on WhatsApp they need your approval.">
              <Input name="max_discount" inputMode="decimal" defaultValue={String(Number(b.max_discount_bp) / 100)} className="max-w-[8rem]" />
            </Field>
            <Field label="Evening summary time" hint="When we send you the day's sales on WhatsApp.">
              <Input name="daily_report_time" type="time" defaultValue={String(b.daily_report_time).slice(0, 5)} />
            </Field>
          </div>
        </Card>
      </ActionForm>

      <Card className="mt-6">
        <h2 className="mb-1 font-semibold">Country and currency</h2>
        <p className="mb-4 text-sm text-neutral-500">
          {current.country.name}: prices in {current.currency.name} ({current.currency.symbol}), customers pay with {walletList(current.country)}, cash, card or bank
          transfer. The country can only be changed before the first sale or payment is recorded.
        </p>
        <ActionForm action={changeCountry} submitLabel="Change country">
          <Field label="Country">
            <Select name="country" defaultValue={current.country.code} className="max-w-xs">
              {COUNTRY_CODES.map((code) => (
                <option key={code} value={code}>
                  {COUNTRIES[code].name} ({COUNTRIES[code].currency.symbol})
                </option>
              ))}
            </Select>
          </Field>
        </ActionForm>
      </Card>
    </>
  );
}
