"use server";
import { revalidatePath } from "next/cache";
import { requireRole } from "@/lib/auth/session";
import { adminClient } from "@/lib/db/server";
import { generateApiKey, hashApiKey, isScope, keyPrefix, SCOPES } from "@/lib/api/keys";
import { EVENTS, isEventType, newWebhookSecret, webhookUrlProblem } from "@/lib/webhooks/events";
import { allowPrivateWebhooks, dispatchWebhooks } from "@/lib/webhooks/dispatch";

/** Owner-only: API keys and webhooks are as powerful as the owner's own login. */

export type SecretResult = { error?: string; success?: string; secret?: string } | undefined;

const PAGE = "/app/settings/integrations";
const str = (form: FormData, k: string) => String(form.get(k) ?? "").trim();

export async function createApiKey(_prev: SecretResult, form: FormData): Promise<SecretResult> {
  const { current } = await requireRole("owner");
  const name = str(form, "name");
  if (!name || name.length > 80) return { error: "Give the key a name, e.g. the system that will use it." };
  const scopes = SCOPES.map((s) => s.id).filter((id) => form.get(`scope_${id}`) === "on");
  if (!scopes.length || !scopes.every(isScope)) return { error: "Tick at least one thing this key may do." };
  const db = adminClient();
  const { count } = await db.from("api_keys").select("id", { count: "exact", head: true }).eq("business_id", current.businessId).is("revoked_at", null);
  if ((count ?? 0) >= 20) return { error: "This shop already has 20 keys. Cancel ones you no longer use first." };
  const key = generateApiKey();
  const { error } = await db.from("api_keys").insert({ business_id: current.businessId, name, prefix: keyPrefix(key), key_hash: hashApiKey(key), scopes, created_by: current.userId });
  if (error) return { error: error.message };
  revalidatePath(PAGE);
  return { success: `Key "${name}" created. Copy it now: it won't be shown again.`, secret: key };
}

export async function revokeApiKey(form: FormData) {
  const { current } = await requireRole("owner");
  await adminClient().from("api_keys").update({ revoked_at: new Date().toISOString() }).eq("id", str(form, "id")).eq("business_id", current.businessId).is("revoked_at", null);
  revalidatePath(PAGE);
}

export async function createWebhook(_prev: SecretResult, form: FormData): Promise<SecretResult> {
  const { current } = await requireRole("owner");
  const url = str(form, "url");
  const problem = webhookUrlProblem(url, allowPrivateWebhooks());
  if (problem) return { error: problem };
  const events = EVENTS.map((e) => e.id).filter((id) => form.get(`event_${id}`) === "on");
  if (!events.length || !events.every(isEventType)) return { error: "Tick at least one event to send." };
  const db = adminClient();
  const { count } = await db.from("webhook_endpoints").select("id", { count: "exact", head: true }).eq("business_id", current.businessId);
  if ((count ?? 0) >= 10) return { error: "This shop already has 10 webhook addresses. Remove one first." };
  const secret = newWebhookSecret();
  const { error } = await db.from("webhook_endpoints").insert({ business_id: current.businessId, url, description: str(form, "description").slice(0, 120) || null, events, secret, created_by: current.userId });
  if (error) return { error: error.message };
  revalidatePath(PAGE);
  return { success: "Webhook added. Give this signing secret to whoever runs the receiving system, so it can check that events really come from Morekisi. It won't be shown again.", secret };
}

export async function rollWebhookSecret(_prev: SecretResult, form: FormData): Promise<SecretResult> {
  const { current } = await requireRole("owner");
  const secret = newWebhookSecret();
  const { data } = await adminClient().from("webhook_endpoints").update({ secret }).eq("id", str(form, "id")).eq("business_id", current.businessId).select("id");
  if (!data?.length) return { error: "Webhook not found." };
  return { success: "New signing secret (the old one stops working now):", secret };
}

export async function setWebhookActive(form: FormData) {
  const { current } = await requireRole("owner");
  const on = str(form, "active") === "1";
  await adminClient()
    .from("webhook_endpoints")
    .update(on ? { active: true, failing_since: null, disabled_reason: null } : { active: false, disabled_reason: "Switched off by the owner" })
    .eq("id", str(form, "id"))
    .eq("business_id", current.businessId);
  revalidatePath(PAGE);
}

export async function deleteWebhook(form: FormData) {
  const { current } = await requireRole("owner");
  await adminClient().from("webhook_endpoints").delete().eq("id", str(form, "id")).eq("business_id", current.businessId);
  revalidatePath(PAGE);
}

/** Sends deliveries that gave up (in the last 7 days) again. */
export async function retryFailed(form: FormData) {
  const { current } = await requireRole("owner");
  const db = adminClient();
  const { data: ep } = await db.from("webhook_endpoints").select("id").eq("id", str(form, "id")).eq("business_id", current.businessId).maybeSingle();
  if (!ep) return;
  await db
    .from("webhook_deliveries")
    .update({ status: "pending", attempts: 0, next_attempt_at: new Date().toISOString() })
    .eq("endpoint_id", ep.id)
    .eq("status", "failed")
    .gte("created_at", new Date(Date.now() - 7 * 86_400_000).toISOString());
  await dispatchWebhooks({ budgetMs: 15_000 });
  revalidatePath(PAGE);
}

/** A "ping" event to this address only, sent straight away, to check the receiving side works. */
export async function sendTestEvent(_prev: SecretResult, form: FormData): Promise<SecretResult> {
  const { current } = await requireRole("owner");
  const db = adminClient();
  const { data: ep } = await db.from("webhook_endpoints").select("id, active").eq("id", str(form, "id")).eq("business_id", current.businessId).maybeSingle();
  if (!ep) return { error: "Webhook not found." };
  if (!ep.active) return { error: "Switch this webhook on first." };
  const { data: ev, error } = await db
    .from("webhook_events")
    .insert({ business_id: current.businessId, type: "ping", data: { object: "ping", message: `Test event from ${current.businessName} on Morekisi` } })
    .select("id")
    .single();
  if (error) return { error: error.message };
  const { data: d } = await db.from("webhook_deliveries").insert({ endpoint_id: ep.id, event_id: ev.id }).select("id").single();
  await dispatchWebhooks({ budgetMs: 15_000 });
  const { data: result } = await db.from("webhook_deliveries").select("status, last_status, last_error").eq("id", d!.id).single();
  revalidatePath(PAGE);
  if (result?.status === "delivered") return { success: `Delivered: the receiving system answered ${result.last_status}.` };
  return { error: `Not delivered: ${result?.last_error ?? "no answer"}. It will be retried in a minute; fix the receiving side and send another test.` };
}
