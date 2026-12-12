import Link from "next/link";
import { notFound } from "next/navigation";
import { getSession } from "@/lib/auth/session";
import { userClient } from "@/lib/db/user";
import { formatMoney } from "@/lib/money";
import { ActionForm } from "@/components/action-form";
import { Badge, Card, Checkbox, Field, Input, Notice, PageHeader, Select } from "@/components/ui";
import { addJobLine, jobStep, removeJobLine } from "../actions";
import { JOB_STATUS } from "../status";
import { MethodOptions } from "@/components/method-options";

export const metadata = { title: "Job · Morekisi" };

const DONE: Record<string, string> = {
  quote: "Quote saved.",
  notify_quote: "Quote sent again.",
  approve: "Marked approved.",
  decline: "Marked declined.",
  start: "Work started.",
  ready: "Marked ready.",
  notify_ready: "Ready message sent again.",
  collect: "Collected: the invoice is recorded and the parts are out of stock.",
  cancel: "Job cancelled.",
};
const TOLD: Record<string, { text: string; ok: boolean }> = {
  sent: { text: "The customer was told on WhatsApp.", ok: true },
  no_whatsapp: { text: "The customer has no WhatsApp number, so let them know yourself.", ok: false },
  outside_window: { text: "The customer hasn't messaged in the last 24 hours and no WhatsApp template is set up, so let them know yourself.", ok: false },
  failed: { text: "The WhatsApp message couldn't be sent. Let the customer know yourself.", ok: false },
};

const qty = (n: number) => (Number.isInteger(n) ? String(n) : String(Number(n.toFixed(3))));

interface Job {
  id: string;
  job_no: string;
  status: string;
  item: string;
  item_ref: string | null;
  problem: string | null;
  notes: string | null;
  promised_on: string | null;
  paid: number;
  sale_id: string | null;
  created_at: string;
  quote_sent_at: string | null;
  approved_at: string | null;
  ready_at: string | null;
  collected_at: string | null;
  customers: { id: string; name: string; phone: string | null; wa_id: string | null } | null;
  business_users: { name: string } | null;
  job_card_lines: { id: number; kind: "part" | "labour"; description: string; qty: number; unit_price: number }[];
  job_card_photos: { id: string }[];
}

/** One step button (with an optional "tell the customer" tick). */
function Step({ id, step, label, variant = "secondary", notifyLabel }: { id: string; step: string; label: string; variant?: "primary" | "secondary" | "danger"; notifyLabel?: string }) {
  return (
    <ActionForm action={jobStep} submitLabel={label} variant={variant} className="space-y-2">
      <input type="hidden" name="job_id" value={id} />
      <input type="hidden" name="step" value={step} />
      {notifyLabel && <Checkbox name="notify" label={notifyLabel} defaultChecked />}
    </ActionForm>
  );
}

export default async function JobPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ created?: string; done?: string; told?: string }> }) {
  const { current } = await getSession();
  const cur = current.currency;
  const { id } = await params;
  const { created, done, told } = await searchParams;
  const db = await userClient();
  const { data } = await db
    .from("job_cards")
    .select(
      "id, job_no, status, item, item_ref, problem, notes, promised_on, paid, sale_id, created_at, quote_sent_at, approved_at, ready_at, collected_at, customers(id, name, phone, wa_id), business_users!job_cards_staff_id_fkey(name), job_card_lines(id, kind, description, qty, unit_price), job_card_photos(id)",
    )
    .eq("business_id", current.businessId)
    .eq("id", id)
    .maybeSingle();
  if (!data) notFound();
  const job = data as unknown as Job;
  const lines = [...job.job_card_lines].sort((a, b) => a.id - b.id);
  const [{ data: totals }, { data: parts }] = await Promise.all([
    db.from("job_card_totals").select("subtotal, total").eq("job_id", job.id).single(),
    db.from("products").select("id, name, sell_price, track_stock").eq("business_id", current.businessId).eq("active", true).eq("kind", "product").not("sku", "in", "(DELIVERY,LABOUR)").order("name").limit(1000),
  ]);
  const total = Number(totals?.total ?? 0);
  const vat = total - Number(totals?.subtotal ?? 0);
  const due = Math.max(0, total - Number(job.paid));
  const closed = ["collected", "declined", "cancelled"].includes(job.status);
  const locked = job.status === "collected" || job.status === "cancelled";
  const s = job.status;
  const onWhatsApp = Boolean(job.customers?.wa_id);
  const tell = onWhatsApp ? "Tell the customer on WhatsApp" : undefined;
  const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : null);

  return (
    <>
      <PageHeader
        title={`${job.item}${job.item_ref ? ` · ${job.item_ref}` : ""}`}
        description={`${job.job_no} · ${job.customers?.name ?? "Customer"}${job.customers?.phone ? ` · ${job.customers.phone}` : ""}`}
        actions={<Badge tone={JOB_STATUS[s].tone}>{JOB_STATUS[s].label}</Badge>}
      />
      {done && DONE[done] && (
        <div className="mb-4">
          <Notice tone={told && !TOLD[told]?.ok ? "info" : "success"}>
            {DONE[done]} {told && TOLD[told]?.text}
          </Notice>
        </div>
      )}
      {created && (
        <div className="mb-4">
          <Notice tone="success">Job card {job.job_no} created. Check the item, then add the parts and labour below and send the quote.</Notice>
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-[1fr_320px]">
        <div className="space-y-6">
          <Card>
            <h2 className="mb-3 font-semibold">Parts and labour</h2>
            {lines.length === 0 ? (
              <p className="text-sm text-neutral-500">Nothing yet. Add what the job needs below; the customer sees this list as the quote.</p>
            ) : (
              <table className="w-full text-sm">
                <tbody>
                  {lines.map((l) => (
                    <tr key={l.id} className="border-b border-neutral-100 dark:border-neutral-800">
                      <td className="py-2 pr-2">
                        {l.description}
                        <span className="ml-2 text-xs text-neutral-400">{l.kind}</span>
                      </td>
                      <td className="whitespace-nowrap py-2 pr-2 text-right tabular-nums text-neutral-500">
                        {qty(Number(l.qty))} × {formatMoney(Number(l.unit_price), cur)}
                      </td>
                      <td className="whitespace-nowrap py-2 text-right tabular-nums">{formatMoney(Math.round(Number(l.qty) * Number(l.unit_price)), cur)}</td>
                      {!locked && (
                        <td className="py-2 pl-2 text-right">
                          <form action={removeJobLine}>
                            <input type="hidden" name="job_id" value={job.id} />
                            <input type="hidden" name="line_id" value={l.id} />
                            <button className="text-xs text-red-700 underline" aria-label={`Remove ${l.description}`}>
                              Remove
                            </button>
                          </form>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  {vat > 0 && (
                    <tr>
                      <td colSpan={2} className="pt-2 pr-3 text-right text-neutral-500">
                        VAT
                      </td>
                      <td className="pt-2 text-right tabular-nums">{formatMoney(vat, cur)}</td>
                    </tr>
                  )}
                  <tr>
                    <td colSpan={2} className="pt-2 pr-3 text-right font-semibold">
                      Total
                    </td>
                    <td className="pt-2 text-right font-semibold tabular-nums">{formatMoney(total, cur)}</td>
                  </tr>
                  {Number(job.paid) > 0 && (
                    <tr>
                      <td colSpan={2} className="pr-3 text-right text-neutral-500">
                        Paid online
                      </td>
                      <td className="text-right tabular-nums">{formatMoney(Number(job.paid), cur)}</td>
                    </tr>
                  )}
                </tfoot>
              </table>
            )}

            {!locked && (
              <div className="mt-5 grid gap-6 border-t border-neutral-100 pt-4 sm:grid-cols-2 dark:border-neutral-800">
                <ActionForm action={addJobLine} submitLabel="Add part" variant="secondary" className="space-y-3">
                  <input type="hidden" name="job_id" value={job.id} />
                  <input type="hidden" name="kind" value="part" />
                  <Field label="Part (from your stock)">
                    <Select name="product_id" required defaultValue="">
                      <option value="" disabled>
                        Choose…
                      </option>
                      {(parts ?? []).map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name} · {formatMoney(Number(p.sell_price), cur)}
                        </option>
                      ))}
                    </Select>
                  </Field>
                  <div className="grid grid-cols-2 gap-2">
                    <Field label="Qty">
                      <Input name="qty" inputMode="decimal" defaultValue="1" />
                    </Field>
                    <Field label="Price each" hint="Blank = your price">
                      <Input name="unit_price" inputMode="decimal" />
                    </Field>
                  </div>
                </ActionForm>
                <ActionForm action={addJobLine} submitLabel="Add labour" variant="secondary" className="space-y-3">
                  <input type="hidden" name="job_id" value={job.id} />
                  <input type="hidden" name="kind" value="labour" />
                  <Field label="Labour">
                    <Input name="description" placeholder="e.g. Fit front brake pads" maxLength={200} />
                  </Field>
                  <Field label={`Amount (${cur.symbol})`}>
                    <Input name="amount" inputMode="decimal" required placeholder="300" />
                  </Field>
                </ActionForm>
              </div>
            )}
          </Card>

          <Card>
            <h2 className="mb-3 font-semibold">Details</h2>
            <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-[auto_1fr]">
              <dt className="text-neutral-500">Problem</dt>
              <dd className="whitespace-pre-line">{job.problem ?? "—"}</dd>
              <dt className="text-neutral-500">Who&apos;s doing it</dt>
              <dd>{job.business_users?.name ?? "Not assigned"}</dd>
              <dt className="text-neutral-500">Promised for</dt>
              <dd>{job.promised_on ?? "—"}</dd>
              {job.notes && (
                <>
                  <dt className="text-neutral-500">Notes</dt>
                  <dd className="whitespace-pre-line">{job.notes}</dd>
                </>
              )}
              <dt className="text-neutral-500">History</dt>
              <dd className="text-neutral-600 dark:text-neutral-300">
                Received {when(job.created_at)}
                {job.quote_sent_at && ` · quoted ${when(job.quote_sent_at)}`}
                {job.approved_at && ` · approved ${when(job.approved_at)}`}
                {job.ready_at && ` · ready ${when(job.ready_at)}`}
                {job.collected_at && ` · collected ${when(job.collected_at)}`}
              </dd>
            </dl>
            {job.job_card_photos.length > 0 && (
              <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
                {job.job_card_photos.map((p) => (
                  <a key={p.id} href={`/app/jobs/${job.id}/photos/${p.id}`} target="_blank" rel="noreferrer">
                    {/* eslint-disable-next-line @next/next/no-img-element -- private, auth-checked route */}
                    <img src={`/app/jobs/${job.id}/photos/${p.id}`} alt="Intake photo" className="aspect-square w-full rounded-lg object-cover" />
                  </a>
                ))}
              </div>
            )}
          </Card>
        </div>

        <div className="space-y-4">
          <Card>
            <h2 className="mb-1 font-semibold">Next step</h2>
            {!onWhatsApp && !closed && <p className="mb-3 text-xs text-neutral-500">This customer has no WhatsApp number, so tell them yourself.</p>}
            <div className="space-y-4">
              {(s === "received" || s === "declined") && lines.length > 0 && <Step id={job.id} step="quote" label="Send quote" variant="primary" notifyLabel={tell} />}
              {s === "received" && lines.length === 0 && <p className="text-sm text-neutral-500">Add the parts and labour, then send the quote.</p>}
              {s === "quoted" && (
                <>
                  <p className="text-sm text-neutral-500">Waiting for the customer to approve. They can tap Approve on WhatsApp or reply YES. If they told you in person or by phone:</p>
                  <div className="flex flex-wrap gap-2">
                    <Step id={job.id} step="approve" label="They approved" variant="primary" />
                    <Step id={job.id} step="decline" label="They declined" />
                  </div>
                  {onWhatsApp && <Step id={job.id} step="notify_quote" label="Send the quote again" />}
                </>
              )}
              {(s === "received" || s === "approved") && <Step id={job.id} step="start" label="Start work" variant={s === "approved" ? "primary" : "secondary"} />}
              {(s === "approved" || s === "in_progress") && <Step id={job.id} step="ready" label="Mark ready" variant="primary" notifyLabel={tell ? "Tell the customer (with a pay link)" : undefined} />}
              {s === "ready" && onWhatsApp && <Step id={job.id} step="notify_ready" label="Send the ready message again" />}
              {(s === "ready" || s === "approved" || s === "in_progress") && lines.length > 0 && (
                <ActionForm action={jobStep} submitLabel={due > 0 ? `Collected, ${formatMoney(due, cur)} paid` : "Collected"} className="space-y-2 border-t border-neutral-100 pt-4 dark:border-neutral-800">
                  <input type="hidden" name="job_id" value={job.id} />
                  <input type="hidden" name="step" value="collect" />
                  <Field label="Paid with" hint="Records the invoice; parts come out of stock.">
                    <Select name="method" defaultValue="cash">
                      <MethodOptions country={current.country} credit />
                    </Select>
                  </Field>
                </ActionForm>
              )}
              {s === "collected" && job.sale_id && (
                <p className="text-sm">
                  Collected and invoiced.{" "}
                  <Link href={`/app/sales/${job.sale_id}`} className="underline">
                    See the invoice
                  </Link>
                </p>
              )}
              {s === "declined" && <p className="text-sm text-neutral-500">The customer declined the quote. Change the parts or labour and send a new quote, or cancel the job when they collect the item.</p>}
              {!closed && (
                <div className="border-t border-neutral-100 pt-4 dark:border-neutral-800">
                  <Step id={job.id} step="cancel" label="Cancel job" variant="danger" notifyLabel={tell} />
                </div>
              )}
              {s === "declined" && <Step id={job.id} step="cancel" label="Close job (item returned)" variant="danger" />}
            </div>
          </Card>
          <p className="text-sm">
            <Link href="/app/jobs" className="underline">
              ← All jobs
            </Link>
          </p>
        </div>
      </div>
    </>
  );
}
