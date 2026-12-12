import { ActionForm } from "@/components/action-form";
import { Field, Input, Textarea } from "@/components/ui";
import { saveCustomer } from "../records-actions";

export interface CustomerFormValues {
  id: string;
  name: string;
  phone: string | null;
  company: string | null;
  credit_limit: number;
  tags: string[];
  trade?: boolean;
  notes: string | null;
}

export function CustomerForm({ customer, canSetLimit, symbol = "P", phoneExample = "71 234 567" }: { customer?: CustomerFormValues; canSetLimit: boolean; symbol?: string; phoneExample?: string }) {
  const cur = { symbol };
  return (
    <ActionForm action={saveCustomer} submitLabel={customer ? "Save" : "Add customer"}>
      {customer && <input type="hidden" name="id" value={customer.id} />}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Name">
          <Input name="name" defaultValue={customer?.name} placeholder="Kabelo Molefe" required />
        </Field>
        <Field label="WhatsApp number" hint="So the bot recognises them when they message the shop.">
          <Input name="phone" type="tel" defaultValue={customer?.phone ?? ""} placeholder={phoneExample} />
        </Field>
        <Field label="Company">
          <Input name="company" defaultValue={customer?.company ?? ""} placeholder="Optional" />
        </Field>
        {canSetLimit && (
          <Field label={`Credit limit (${cur.symbol})`} hint="0 = no limit set. Staff are warned when a sale goes over it.">
            <Input name="credit_limit" inputMode="decimal" defaultValue={customer ? (customer.credit_limit / 100).toFixed(2) : "0"} />
          </Field>
        )}
        {canSetLimit && (
          <label className="flex items-start gap-2 self-end pb-2 text-sm">
            <input type="hidden" name="trade_set" value="1" />
            <input type="checkbox" name="trade" defaultChecked={customer?.trade ?? false} className="mt-0.5 h-4 w-4 accent-emerald-700" />
            <span>
              Trade customer
              <span className="block text-xs text-neutral-500">Pays trade prices on products that have one.</span>
            </span>
          </label>
        )}
        <Field label="Tags" hint="Comma-separated, e.g. builder, contractor, VIP">
          <Input name="tags" defaultValue={customer?.tags.join(", ")} />
        </Field>
      </div>
      <Field label="Notes">
        <Textarea name="notes" rows={2} defaultValue={customer?.notes ?? ""} />
      </Field>
    </ActionForm>
  );
}
