import { ActionForm } from "@/components/action-form";
import { Checkbox, Field, Input, Select, Textarea } from "@/components/ui";
import type { ProductRow } from "./data";
import type { BusinessType } from "@/lib/engine/types";
import { saveProduct } from "./actions";

const pula = (thebe: number | null | undefined) => (thebe == null ? "" : (thebe / 100).toFixed(2));

export function ProductForm({
  product,
  categories,
  businessType = "retail",
  symbol = "P",
}: {
  product?: ProductRow;
  categories: { id: string; name: string }[];
  businessType?: BusinessType;
  /** The currency symbol for the labels. */
  symbol?: string;
}) {
  const cur = { symbol };
  const isNew = !product;
  const kind = product?.kind ?? (businessType === "services" ? "service" : "product");
  return (
    <ActionForm action={saveProduct} submitLabel={isNew ? (kind === "service" ? "Add service" : "Add product") : "Save changes"}>
      {product && <input type="hidden" name="id" value={product.id} />}
      {businessType !== "retail" ? (
        <div className="grid gap-4 rounded-lg bg-neutral-50 p-3 sm:grid-cols-3 dark:bg-neutral-800/50">
          <Field label="This is a">
            <Select name="kind" defaultValue={kind}>
              <option value="service">Service (booked)</option>
              <option value="product">Product (stock)</option>
            </Select>
          </Field>
          <Field label="Takes (minutes)" hint="Services only: how long a booking lasts.">
            <Input name="duration_minutes" inputMode="numeric" defaultValue={product?.duration_minutes ?? ""} placeholder="45" />
          </Field>
          <Field label={`Deposit to book (${cur.symbol})`} hint="Services only. Paid by link on WhatsApp; 0 = none.">
            <Input name="deposit" inputMode="decimal" defaultValue={pula(product?.deposit ?? 0)} placeholder="0.00" />
          </Field>
        </div>
      ) : (
        <input type="hidden" name="kind" value={kind} />
      )}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={kind === "service" ? "Name" : "Product name"}>
          <Input name="name" defaultValue={product?.name} placeholder="Cement 42.5N 50kg" required />
        </Field>
        <Field label="Code / SKU" hint="Optional. Used to match products when importing.">
          <Input name="sku" defaultValue={product?.sku ?? ""} placeholder="CEM425" />
        </Field>
        <Field label="Barcode" hint="Optional. Scan it with a USB scanner or type the number on the label, for the counter screen.">
          <Input name="barcode" defaultValue={product?.barcode ?? ""} placeholder="6009876543210" inputMode="numeric" autoComplete="off" />
        </Field>
        <Field label="Category">
          <Select name="category_id" defaultValue={product?.category_id ?? ""}>
            <option value="">No category</option>
            {categories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="…or a new category">
          <Input name="new_category" placeholder="e.g. Plumbing" />
        </Field>
        <Field label={`Selling price (${cur.symbol})`} hint={'Including VAT, as on the shelf. "95" or "95.00".'}>
          <Input name="sell_price" inputMode="decimal" defaultValue={pula(product?.sell_price)} placeholder="95.00" required />
        </Field>
        <Field label={`Cost price (${cur.symbol})`} hint="Excluding VAT. Only owners and managers can see this.">
          <Input name="cost_price" inputMode="decimal" defaultValue={pula(product?.cost_price)} placeholder="78.00" />
        </Field>
        <Field label={`Trade price (${cur.symbol})`} hint="Optional. What customers marked as trade customers pay.">
          <Input name="trade_price" inputMode="decimal" defaultValue={product?.trade_price == null ? "" : pula(product.trade_price)} placeholder="85.00" />
        </Field>
        <Field label="Unit" hint="bag, each, m, kg, sheet, litre…">
          <Input name="unit" defaultValue={product?.unit ?? "each"} />
        </Field>
        <Field label="Reorder level" hint="Warn me when available stock drops to this.">
          <Input name="reorder_level" inputMode="decimal" defaultValue={product?.reorder_level ?? ""} placeholder="50" />
        </Field>
        {isNew && (
          <Field label="Opening stock" hint="How many you have right now.">
            <Input name="opening_stock" inputMode="decimal" placeholder="120" />
          </Field>
        )}
        <Field label="Other names" hint="Comma-separated words staff and customers use, e.g. cem, 42.5">
          <Input name="aliases" defaultValue={product?.aliases.join(", ")} />
        </Field>
      </div>
      <Field label="Description" hint="Shown to customers in the WhatsApp shop.">
        <Textarea name="description" rows={2} defaultValue={product?.description ?? ""} />
      </Field>
      <div className="flex flex-wrap gap-6">
        <Checkbox name="show_in_shop" label="Show in the WhatsApp shop" defaultChecked={product?.show_in_shop ?? true} />
        {!isNew && <Checkbox name="active" label="Active" defaultChecked={product.active} />}
      </div>
    </ActionForm>
  );
}
