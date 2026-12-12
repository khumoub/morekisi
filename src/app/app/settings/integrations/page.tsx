import Link from "next/link";
import { requireRole } from "@/lib/auth/session";
import { adminClient } from "@/lib/db/server";
import { Badge, Button, Card, Field, Input, PageHeader } from "@/components/ui";
import { fmtDate } from "@/lib/format-date";
import { SCOPES } from "@/lib/api/keys";
import { EVENTS } from "@/lib/webhooks/events";
import { createApiKey, createWebhook, deleteWebhook, retryFailed, revokeApiKey, rollWebhookSecret, sendTestEvent, setWebhookActive } from "./actions";
import { Disclosure, SecretForm } from "./secret-form";

export const metadata = { title: "Integrations · Morekisi" };

const scopeLabel = (id: string) => SCOPES.find((s) => s.id === id)?.label ?? id;

export default async function IntegrationsPage() {
  const { current } = await requireRole("owner");
  const tz = current.timezone;
  const db = adminClient();
  const [keys, endpoints] = await Promise.all([
    db.from("api_keys").select("id, name, prefix, scopes, created_at, last_used_at, revoked_at").eq("business_id", current.businessId).order("created_at", { ascending: false }),
    db.from("webhook_endpoints").select("id, url, description, events, active, failing_since, disabled_reason, created_at").eq("business_id", current.businessId).order("created_at"),
  ]);
  const endpointIds = (endpoints.data ?? []).map((e) => e.id);
  const { data: deliveries } = endpointIds.length
    ? await db
        .from("webhook_deliveries")
        .select("id, endpoint_id, status, attempts, last_status, last_error, created_at, delivered_at, next_attempt_at, webhook_events(type)")
        .in("endpoint_id", endpointIds)
        .order("created_at", { ascending: false })
        .limit(endpointIds.length * 10)
    : { data: [] };
  const activeKeys = (keys.data ?? []).filter((k) => !k.revoked_at);
  const revokedKeys = (keys.data ?? []).filter((k) => k.revoked_at);

  return (
    <>
      <PageHeader
        title="Integrations"
        description="Connect Morekisi to your POS, accounting, ERP or CRM. Give the person setting it up an API key and, if their system should hear about sales as they happen, a webhook."
        actions={
          <Link href="/developers" className="text-sm underline" target="_blank">
            Developer guide ↗
          </Link>
        }
      />

      <div className="grid max-w-4xl gap-6">
        <Card>
          <h2 className="mb-1 font-semibold">API keys</h2>
          <p className="mb-4 text-sm text-neutral-500">
            A key lets another system read or change this shop&apos;s data, as far as you allow. Treat it like a password: anyone with it can do what you ticked. Cancel a key straight away if it may have
            leaked.
          </p>
          {activeKeys.length > 0 && (
            <ul className="mb-5 divide-y divide-neutral-200 rounded-lg border border-neutral-200 dark:divide-neutral-800 dark:border-neutral-800">
              {activeKeys.map((k) => (
                <li key={k.id} className="flex flex-wrap items-start gap-3 p-3">
                  <div className="min-w-0 flex-1">
                    <p className="font-medium">
                      {k.name} <code className="ml-1 text-xs text-neutral-500">{k.prefix}…</code>
                    </p>
                    <p className="mt-1 text-xs text-neutral-500">{(k.scopes as string[]).map(scopeLabel).join(" · ")}</p>
                    <p className="mt-1 text-xs text-neutral-500">
                      Made {fmtDate(k.created_at, false, tz)} · {k.last_used_at ? `last used ${fmtDate(k.last_used_at, true, tz)}` : "never used"}
                    </p>
                  </div>
                  <form action={revokeApiKey}>
                    <input type="hidden" name="id" value={k.id} />
                    <Button type="submit" variant="danger">
                      Cancel key
                    </Button>
                  </form>
                </li>
              ))}
            </ul>
          )}
          <Disclosure title="New API key" initiallyOpen={activeKeys.length === 0}>
            <SecretForm action={createApiKey} submitLabel="Create key" className="mt-4 space-y-4">
              <Field label="Name" hint="Which system will use it, e.g. Pastel sync or Online store.">
                <Input name="name" required maxLength={80} placeholder="Pastel sync" />
              </Field>
              <fieldset>
                <legend className="mb-2 text-sm font-medium">What it may do</legend>
                <div className="grid gap-2 sm:grid-cols-2">
                  {SCOPES.map((s) => (
                    <label key={s.id} className="flex items-start gap-2 text-sm">
                      <input type="checkbox" name={`scope_${s.id}`} defaultChecked={s.id.endsWith(":read")} className="mt-0.5 h-4 w-4 accent-emerald-700" />
                      <span>
                        {s.label} <code className="block text-xs text-neutral-500">{s.id}</code>
                      </span>
                    </label>
                  ))}
                </div>
              </fieldset>
            </SecretForm>
          </Disclosure>
          {revokedKeys.length > 0 && (
            <p className="mt-3 text-xs text-neutral-500">
              Cancelled: {revokedKeys.map((k) => `${k.name} (${fmtDate(k.revoked_at!, false, tz)})`).join(", ")}
            </p>
          )}
        </Card>

        <Card>
          <h2 className="mb-1 font-semibold">Webhooks</h2>
          <p className="mb-4 text-sm text-neutral-500">
            Morekisi tells another system the moment something happens: a sale, a payment, a new order, low stock… Each event is signed with a secret so the system can check it came from Morekisi.
            Failed deliveries are retried for about 2 days.
          </p>
          {(endpoints.data ?? []).map((e) => {
            const recent = (deliveries ?? []).filter((d) => d.endpoint_id === e.id).slice(0, 10);
            const failed = recent.filter((d) => d.status === "failed").length;
            return (
              <div key={e.id} className="mb-5 rounded-lg border border-neutral-200 p-3 dark:border-neutral-800">
                <div className="flex flex-wrap items-start gap-2">
                  <div className="min-w-0 flex-1">
                    <p className="break-all font-medium">{e.url}</p>
                    {e.description && <p className="text-sm text-neutral-500">{e.description}</p>}
                    <p className="mt-1 text-xs text-neutral-500">{(e.events as string[]).join(" · ")}</p>
                  </div>
                  {e.active ? e.failing_since ? <Badge tone="amber">failing since {fmtDate(e.failing_since, true, tz)}</Badge> : <Badge tone="green">on</Badge> : <Badge tone="red">off</Badge>}
                </div>
                {!e.active && e.disabled_reason && <p className="mt-1 text-sm text-red-700 dark:text-red-400">{e.disabled_reason}</p>}
                <div className="mt-3 flex flex-wrap items-start gap-2">
                  <SecretForm action={sendTestEvent} submitLabel="Send a test event" variant="secondary" className="flex flex-col gap-2">
                    <input type="hidden" name="id" value={e.id} />
                  </SecretForm>
                  <SecretForm action={rollWebhookSecret} submitLabel="New signing secret" variant="secondary" className="flex flex-col gap-2">
                    <input type="hidden" name="id" value={e.id} />
                  </SecretForm>
                  <form action={setWebhookActive}>
                    <input type="hidden" name="id" value={e.id} />
                    <input type="hidden" name="active" value={e.active ? "0" : "1"} />
                    <Button type="submit" variant="secondary">
                      {e.active ? "Switch off" : "Switch on"}
                    </Button>
                  </form>
                  {failed > 0 && (
                    <form action={retryFailed}>
                      <input type="hidden" name="id" value={e.id} />
                      <Button type="submit" variant="secondary">
                        Retry failed
                      </Button>
                    </form>
                  )}
                  <form action={deleteWebhook}>
                    <input type="hidden" name="id" value={e.id} />
                    <Button type="submit" variant="danger">
                      Remove
                    </Button>
                  </form>
                </div>
                {recent.length > 0 && (
                  <table className="mt-3 w-full text-left text-xs">
                    <thead className="text-neutral-500">
                      <tr>
                        <th className="py-1 font-medium">When</th>
                        <th className="py-1 font-medium">Event</th>
                        <th className="py-1 font-medium">Result</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-neutral-100 dark:divide-neutral-800">
                      {recent.map((d) => (
                        <tr key={d.id}>
                          <td className="py-1 pr-2 whitespace-nowrap">{fmtDate(d.created_at, true, tz)}</td>
                          <td className="py-1 pr-2">{(d.webhook_events as unknown as { type: string } | null)?.type}</td>
                          <td className="py-1">
                            {d.status === "delivered" ? (
                              <span className="text-emerald-700 dark:text-emerald-400">delivered ({d.last_status})</span>
                            ) : d.status === "failed" ? (
                              <span className="text-red-700 dark:text-red-400">gave up after {d.attempts} tries: {d.last_error}</span>
                            ) : d.attempts > 0 ? (
                              <span className="text-amber-700 dark:text-amber-400">
                                retrying {fmtDate(d.next_attempt_at, true, tz)} ({d.last_error})
                              </span>
                            ) : (
                              <span className="text-neutral-500">waiting</span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            );
          })}
          <Disclosure title="New webhook" initiallyOpen={(endpoints.data ?? []).length === 0}>
            <SecretForm action={createWebhook} submitLabel="Add webhook" className="mt-4 space-y-4">
              <Field label="Address (URL)" hint="Where the receiving system listens, from whoever set it up. Must start with https://">
                <Input name="url" type="url" required placeholder="https://example.com/morekisi/webhook" />
              </Field>
              <Field label="Description (optional)">
                <Input name="description" maxLength={120} placeholder="Online store stock sync" />
              </Field>
              <fieldset>
                <legend className="mb-2 text-sm font-medium">Events to send</legend>
                <div className="grid gap-2 sm:grid-cols-2">
                  {EVENTS.map((ev) => (
                    <label key={ev.id} className="flex items-start gap-2 text-sm">
                      <input type="checkbox" name={`event_${ev.id}`} className="mt-0.5 h-4 w-4 accent-emerald-700" />
                      <span>
                        {ev.label} <code className="block text-xs text-neutral-500">{ev.id}</code>
                      </span>
                    </label>
                  ))}
                </div>
              </fieldset>
            </SecretForm>
          </Disclosure>
        </Card>
      </div>
    </>
  );
}
