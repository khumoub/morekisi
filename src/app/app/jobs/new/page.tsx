import Link from "next/link";
import { getSession } from "@/lib/auth/session";
import { userClient } from "@/lib/db/user";
import { ActionForm } from "@/components/action-form";
import { Card, Checkbox, Field, Input, PageHeader, Select, Textarea } from "@/components/ui";
import { newJob } from "../actions";

export const metadata = { title: "New job · Morekisi" };

export default async function NewJobPage() {
  const { current } = await getSession();
  const db = await userClient();
  const { data: staff } = await db.from("business_users").select("id, name").eq("business_id", current.businessId).eq("active", true).neq("role", "driver").order("created_at");

  return (
    <>
      <PageHeader title="New job" description="The customer brings in their item. Write down what it is and what's wrong; add the parts and labour once you've checked it." />
      <Card className="max-w-2xl">
        <ActionForm action={newJob} submitLabel="Create job card">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Customer name">
              <Input name="customer_name" autoComplete="off" />
            </Field>
            <Field label="Phone (WhatsApp)" hint="For the quote and the ready message.">
              <Input name="customer_phone" inputMode="tel" placeholder={current.country.examplePhone} autoComplete="off" />
            </Field>
            <Field label="Item" hint="e.g. Toyota Corolla 2012, Samsung A14, Defy fridge">
              <Input name="item" required maxLength={200} />
            </Field>
            <Field label="Registration / IMEI / serial">
              <Input name="item_ref" maxLength={100} />
            </Field>
          </div>
          <Field label="What's wrong (as the customer says)">
            <Textarea name="problem" rows={3} maxLength={2000} />
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Promised for">
              <Input type="date" name="promised_on" />
            </Field>
            <Field label="Who's doing it">
              <Select name="staff_id" defaultValue="">
                <option value="">Not assigned yet</option>
                {(staff ?? []).map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
          <Field label="Photos of the item" hint="Scratches, damage, the fault: up to 4 photos. Protects you if there's a dispute later.">
            <Input type="file" name="photos" accept="image/jpeg,image/png,image/webp,image/heic" multiple />
          </Field>
          <Field label="Notes for staff">
            <Textarea name="notes" rows={2} maxLength={2000} placeholder="e.g. spare key in the cubby, customer's own parts" />
          </Field>
          <Checkbox name="notify" label="Send the customer a WhatsApp that we've received it" defaultChecked />
        </ActionForm>
      </Card>
      <p className="mt-4 text-sm">
        <Link href="/app/jobs" className="underline">
          ← All jobs
        </Link>
      </p>
    </>
  );
}
