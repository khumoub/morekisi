import { headers } from "next/headers";
import { requireRole } from "@/lib/auth/session";
import { userClient } from "@/lib/db/user";
import { ActionForm } from "@/components/action-form";
import { Badge, Card, Field, Input, Notice, PageHeader } from "@/components/ui";
import { connectOrangeMoney, disconnectOrangeMoney } from "../actions";
import { walletList } from "@/lib/countries";

export const metadata = { title: "Online payments · Morekisi" };

export default async function PaymentsPage() {
  const { current } = await requireRole("owner");
  const db = await userClient();
  const { data: account } = await db
    .from("payment_accounts")
    .select("label, active, created_at")
    .eq("business_id", current.businessId)
    .eq("provider", "orange_money")
    .eq("active", true)
    .maybeSingle();
  if (current.country.code !== "BW") {
    return (
      <>
        <PageHeader title="Online payments" description="Pay links in WhatsApp messages." />
        <Card className="max-w-2xl">
          <h2 className="mb-1 font-semibold">Not yet available in {current.country.name}</h2>
          <p className="text-sm text-neutral-500">
            Online card and mobile money checkout is only connected for Orange Money in Botswana for now. Your customers can still pay you directly with{" "}
            {walletList(current.country)} or a bank transfer: put your numbers under Settings → How customers pay you, and they can send a screenshot of the payment on
            WhatsApp for you to confirm.
          </p>
        </Card>
      </>
    );
  }
  const h = await headers();
  const host = h.get("x-forwarded-host") ?? h.get("host") ?? "your-domain";

  return (
    <>
      <PageHeader title="Online payments" description="Let customers pay you with Orange Money from a “Pay now” link in their WhatsApp messages." />
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          {account ? (
            <Card>
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-sm text-neutral-500">Orange Money</p>
                  <p className="text-lg font-semibold">{account.label ?? "Merchant account"}</p>
                </div>
                <Badge tone="green">connected</Badge>
              </div>
              <p className="mt-3 text-sm text-neutral-500">
                Order confirmations, &quot;my balance&quot;, payment reminders and lay-bye messages include a Pay now link. Payments are recorded on the customer&apos;s account
                automatically, and you get a WhatsApp message for each one.
              </p>
              <div className="mt-4">
                <ActionForm action={disconnectOrangeMoney} submitLabel="Disconnect" variant="danger" />
              </div>
            </Card>
          ) : (
            <Notice>Not connected. Customers pay by the details on your invoices.</Notice>
          )}
          <Card>
            <h2 className="mb-1 font-semibold">{account ? "Update Orange Money details" : "Connect Orange Money"}</h2>
            <p className="mb-4 text-sm text-neutral-500">
              You need an Orange Money merchant account with the Web Payment service. Orange gives you a client ID, a client secret and a merchant key. They are stored
              encrypted, and only the server can read them.
            </p>
            <ActionForm action={connectOrangeMoney} submitLabel={account ? "Update" : "Connect"}>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Name for this account" hint="e.g. your merchant number">
                  <Input name="label" defaultValue={account?.label ?? ""} placeholder="Orange Money 7x xxx xxx" />
                </Field>
                <Field label="Merchant key">
                  <Input name="merchant_key" type="password" autoComplete="off" />
                </Field>
                <Field label="Client ID">
                  <Input name="client_id" type="password" autoComplete="off" />
                </Field>
                <Field label="Client secret" hint={account ? "Leave all three empty to keep the saved details." : undefined}>
                  <Input name="client_secret" type="password" autoComplete="off" />
                </Field>
              </div>
            </ActionForm>
          </Card>
        </div>
        <Card>
          <h2 className="mb-3 font-semibold">How it works</h2>
          <ol className="list-decimal space-y-2 pl-5 text-sm text-neutral-500">
            <li>A customer taps Pay now and pays on Orange Money&apos;s own page.</li>
            <li>Orange tells Morekisi; Morekisi double-checks the payment with Orange before recording it.</li>
            <li>The money goes to your Orange Money merchant account; Morekisi never holds it.</li>
          </ol>
          <p className="mt-4 text-xs text-neutral-500">
            Payment notifications arrive at <span className="break-all font-mono">https://{host}/api/payments/webhook/orange_money</span>.
          </p>
        </Card>
      </div>
    </>
  );
}
