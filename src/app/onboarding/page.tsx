import { redirect } from "next/navigation";
import { userClient } from "@/lib/db/user";
import { ActionForm } from "@/components/action-form";
import { Card, Field, Input, Select } from "@/components/ui";
import { COUNTRIES, COUNTRY_CODES, countryOfPhone, DEFAULT_COUNTRY } from "@/lib/countries";
import { createBusiness } from "./actions";

export const metadata = { title: "Set up your shop · Morekisi" };

export default async function OnboardingPage({ searchParams }: { searchParams: Promise<{ another?: string }> }) {
  const { another } = await searchParams;
  const db = await userClient();
  const {
    data: { user },
  } = await db.auth.getUser();
  if (!user) redirect("/login");

  await db.rpc("claim_memberships");
  const { count } = await db
    .from("business_users")
    .select("id", { count: "exact", head: true })
    .eq("auth_user_id", user.id)
    .eq("active", true);
  if ((count ?? 0) > 0 && !another) redirect("/app"); // ?another=1: an owner opening a second business
  // Most owners are in the country of their phone number
  const guess = countryOfPhone(user.phone)?.code ?? DEFAULT_COUNTRY;

  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center px-4">
      <p className="text-sm font-semibold uppercase tracking-wide text-emerald-700">Morekisi</p>
      <h1 className="mt-1 text-2xl font-semibold">Set up your business</h1>
      <p className="mb-6 mt-1 text-sm text-neutral-500">
        Your business gets its own private account with a 14-day free trial. You can add products or services, staff and your WhatsApp number next. If you work at a business
        that already uses Morekisi, ask the owner to add your number instead.
      </p>
      <Card>
        <ActionForm action={createBusiness} submitLabel="Create my business">
          <Field label="Business name">
            <Input name="name" placeholder="Molefe Hardware" required autoFocus />
          </Field>
          <fieldset className="space-y-2">
            <legend className="mb-1 text-sm font-medium">What does your business do?</legend>
            {(
              [
                ["retail", "We sell products", "Shops, hardware, spares, clothing: stock, orders on WhatsApp, deliveries."],
                ["services", "We offer services", "Salons, barbers, mechanics, cleaners, tutors, clinics: bookings on WhatsApp with reminders."],
                ["both", "Both", "For example a salon that also sells hair products, or a garage that sells parts."],
                ["group", "Savings group or burial society", "Motshelo, stokvel or burial society: members, monthly contributions, loans, payouts and claims."],
              ] as const
            ).map(([value, label, hint]) => (
              <label key={value} className="flex cursor-pointer gap-3 rounded-lg border border-neutral-200 p-3 has-[:checked]:border-emerald-600 has-[:checked]:bg-emerald-50 dark:border-neutral-700 dark:has-[:checked]:bg-emerald-950">
                <input type="radio" name="business_type" value={value} defaultChecked={value === "retail"} className="mt-1" />
                <span>
                  <span className="block text-sm font-medium">{label}</span>
                  <span className="block text-xs text-neutral-500">{hint}</span>
                </span>
              </label>
            ))}
          </fieldset>
          <Field label="Your name">
            <Input name="owner_name" placeholder="Neo Molefe" required />
          </Field>
          <Field label="Country" hint="Sets your currency, mobile money, phone numbers and VAT rate. It can be changed until your first sale.">
            <Select name="country" defaultValue={guess}>
              {COUNTRY_CODES.map((code) => (
                <option key={code} value={code}>
                  {COUNTRIES[code].name} ({COUNTRIES[code].currency.symbol})
                </option>
              ))}
            </Select>
          </Field>
        </ActionForm>
      </Card>
    </main>
  );
}
