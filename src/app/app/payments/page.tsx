import Link from "next/link";
import { requireRole } from "@/lib/auth/session";
import { adminClient } from "@/lib/db/server";
import { userClient } from "@/lib/db/user";
import { formatMoney } from "@/lib/money";
import { methodName, moneyMethods } from "@/lib/countries";
import { ActionForm } from "@/components/action-form";
import { Badge, Card, Field, Input, Notice, PageHeader, Select } from "@/components/ui";
import { confirmProof, rejectProof } from "./actions";

export const metadata = { title: "Payments to check · Morekisi" };

interface Row {
  id: string;
  status: "pending" | "confirmed" | "rejected";
  customer_id: string;
  amount: number | null;
  method: string | null;
  reference: string | null;
  paid_on: string | null;
  paid_to: string | null;
  payer: string | null;
  caption: string | null;
  kind: string | null;
  target_id: string | null;
  target_label: string | null;
  warnings: string[];
  confirmed_amount: number | null;
  confirmed_method: string | null;
  reject_reason: string | null;
  created_at: string;
  customers: { name: string; phone: string | null } | null;
}

const COLS =
  "id, status, customer_id, amount, method, reference, paid_on, paid_to, payer, caption, kind, target_id, target_label, warnings, confirmed_amount, confirmed_method, reject_reason, created_at, customers(name, phone)";
const when = (iso: string) => new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

export default async function PaymentsPage({ searchParams }: { searchParams: Promise<{ done?: string; told?: string }> }) {
  const { current } = await requireRole("manager");
  const cur = current.currency;
  const { done: outcome, told } = await searchParams;
  const db = await userClient();
  const [{ data: pendingRows }, { data: doneRows }] = await Promise.all([
    db.from("payment_proofs").select(COLS).eq("business_id", current.businessId).eq("status", "pending").order("created_at").limit(50),
    db.from("payment_proofs").select(COLS).eq("business_id", current.businessId).neq("status", "pending").order("decided_at", { ascending: false }).limit(20),
  ]);
  const pending = (pendingRows ?? []) as unknown as Row[];
  const done = (doneRows ?? []) as unknown as Row[];

  // What each customer could be paying for (server-only function; the customers are this business's, read under RLS above)
  const admin = adminClient();
  const targets = new Map<string, { kind: string; target_id: string | null; label: string; due: number }[]>();
  await Promise.all(
    [...new Set(pending.map((p) => p.customer_id))].map(async (c) => {
      const { data } = await admin.rpc("payment_targets", { p_customer: c });
      targets.set(c, (data ?? []) as never);
    }),
  );

  return (
    <>
      <PageHeader
        title="Payments to check"
        description="Screenshots customers sent on WhatsApp to show they paid. Check that the money is really in your account before you confirm: screenshots can be faked."
      />
      {(outcome === "received" || outcome === "rejected") && (
        <div className="mb-4">
          <Notice tone={told === "1" ? "success" : "info"}>
            {outcome === "received" ? "Payment recorded." : "Marked not received."}{" "}
            {told === "1" ? "The customer was told on WhatsApp." : "The customer couldn't be told on WhatsApp (no message from them in the last 24 hours), so let them know yourself."}
          </Notice>
        </div>
      )}
      {pending.length === 0 && (
        <Card>
          <p className="text-sm text-neutral-500">Nothing to check. When a customer sends a screenshot of an Orange Money, MyZaka, Smega or bank payment, it appears here and you get a WhatsApp alert.</p>
        </Card>
      )}
      <div className="space-y-4">
        {pending.map((p) => {
          const options = targets.get(p.customer_id) ?? [];
          const chosen = p.kind ? `${p.kind}:${p.target_id ?? ""}` : "";
          const hasBalance = options.some((o) => o.kind === "balance");
          return (
            <Card key={p.id}>
              <div className="grid gap-5 md:grid-cols-[220px_1fr_280px]">
                <a href={`/app/payments/${p.id}/photo`} target="_blank" rel="noreferrer" className="block">
                  {/* eslint-disable-next-line @next/next/no-img-element -- private, auth-checked route */}
                  <img src={`/app/payments/${p.id}/photo`} alt={`Payment screenshot from ${p.customers?.name ?? "customer"}`} className="max-h-80 w-full rounded-lg border border-neutral-200 object-contain dark:border-neutral-800" />
                </a>
                <div className="min-w-0 text-sm">
                  <p className="font-semibold">
                    {p.customers?.name}
                    {p.customers?.phone && <span className="font-normal text-neutral-500"> · {p.customers.phone}</span>}
                  </p>
                  <p className="text-xs text-neutral-500">Sent {when(p.created_at)}</p>
                  <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
                    <dt className="text-neutral-500">Amount</dt>
                    <dd className="font-medium tabular-nums">{p.amount !== null ? formatMoney(Number(p.amount), cur) : "not read"}</dd>
                    <dt className="text-neutral-500">Paid with</dt>
                    <dd>{p.method ? methodName(p.method, current.country) : "—"}</dd>
                    <dt className="text-neutral-500">Reference</dt>
                    <dd className="break-all">{p.reference ?? "—"}</dd>
                    <dt className="text-neutral-500">Date</dt>
                    <dd>{p.paid_on ?? "—"}</dd>
                    <dt className="text-neutral-500">Paid to</dt>
                    <dd>{p.paid_to ?? "—"}</dd>
                    {p.caption && (
                      <>
                        <dt className="text-neutral-500">Message</dt>
                        <dd className="italic">{p.caption}</dd>
                      </>
                    )}
                  </dl>
                  {p.warnings.length > 0 && (
                    <ul className="mt-3 space-y-1 rounded-lg bg-amber-50 p-3 text-amber-900 dark:bg-amber-950 dark:text-amber-200">
                      {p.warnings.map((w) => (
                        <li key={w}>⚠️ {w}</li>
                      ))}
                    </ul>
                  )}
                </div>
                <div className="space-y-4">
                  <ActionForm action={confirmProof} submitLabel="✅ Money received" className="space-y-3">
                    <input type="hidden" name="id" value={p.id} />
                    <Field label={`Amount received (${cur.symbol})`}>
                      <Input name="amount" inputMode="decimal" required defaultValue={p.amount !== null ? (Number(p.amount) / 100).toFixed(2) : ""} />
                    </Field>
                    <Field label="Paid with">
                      <Select name="method" defaultValue={p.method ?? current.country.mobileMoney[0]}>
                        {moneyMethods(current.country).map((v) => (
                          <option key={v} value={v}>
                            {methodName(v, current.country)}
                          </option>
                        ))}
                      </Select>
                    </Field>
                    <Field label="For">
                      <Select name="for" defaultValue={chosen || "balance:"}>
                        {options
                          .filter((o) => o.kind !== "balance")
                          .map((o) => (
                            <option key={o.target_id} value={`${o.kind}:${o.target_id}`}>
                              {o.label} · {formatMoney(Number(o.due), cur)} due
                            </option>
                          ))}
                        <option value="balance:">
                          {current.businessType === "group"
                            ? "The group (not a member's payment)"
                            : hasBalance
                              ? `Account balance · ${formatMoney(Number(options.find((o) => o.kind === "balance")!.due), cur)} owed`
                              : "Account (credit for later)"}
                        </option>
                      </Select>
                    </Field>
                  </ActionForm>
                  <ActionForm action={rejectProof} submitLabel="❌ Not received" variant="secondary" className="space-y-2 border-t border-neutral-100 pt-4 dark:border-neutral-800">
                    <input type="hidden" name="id" value={p.id} />
                    <Input name="reason" placeholder="Reason (for your records)" aria-label="Reason" maxLength={200} />
                  </ActionForm>
                </div>
              </div>
            </Card>
          );
        })}
      </div>

      {done.length > 0 && (
        <>
          <h2 className="mb-2 mt-8 font-semibold">Recently checked</h2>
          <ul className="divide-y divide-neutral-100 rounded-xl border border-neutral-200 bg-white text-sm dark:divide-neutral-800 dark:border-neutral-800 dark:bg-neutral-900">
            {done.map((p) => (
              <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 p-3">
                <span>
                  {p.customers?.name} · {formatMoney(Number(p.confirmed_amount ?? p.amount ?? 0), cur)}
                  {p.confirmed_method && ` · ${methodName(p.confirmed_method, current.country)}`}
                  {p.status === "confirmed" && p.target_label && ` · ${p.target_label}`}
                  {p.reject_reason && ` · ${p.reject_reason}`}
                </span>
                <Badge tone={p.status === "confirmed" ? "green" : "red"}>{p.status === "confirmed" ? "received" : "not received"}</Badge>
              </li>
            ))}
          </ul>
        </>
      )}
      <div className="mt-6">
        <Notice>
          Tip: add your Orange Money, MyZaka, Smega and bank details under <Link href="/app/settings" className="underline">Shop settings → How customers pay you</Link> so we can warn you when a screenshot shows money sent to someone else.
        </Notice>
      </div>
    </>
  );
}
