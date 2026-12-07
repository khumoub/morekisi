import "server-only";
import { adminClient } from "@/lib/db/server";
import { simulatorEnabled } from "@/lib/simulator";
import { socialSendBody, type ReplyWindow, type SocialPlatform } from "./meta";

const GRAPH = "https://graph.facebook.com";
const version = () => process.env.WHATSAPP_API_VERSION ?? "v23.0";

export async function socialAccountOf(businessId: string, platform: SocialPlatform) {
  const { data, error } = await adminClient().rpc("social_account_of", { p_business: businessId, p_platform: platform });
  if (error) throw new Error(`social_account_of: ${error.message}`);
  const row = (data as { id: string; page_id: string; token: string | null }[])[0];
  return row ?? null;
}

/** Sends a text reply from the shop's Page. Returns Meta's message id (logged so the echo isn't doubled). */
export async function sendSocialText(
  account: { page_id: string; token: string | null },
  person: string,
  text: string,
  window: Exclude<ReplyWindow, "closed">,
): Promise<{ ok: boolean; messageId?: string; error?: string }> {
  if (simulatorEnabled()) return { ok: true, messageId: `sim-${crypto.randomUUID()}` };
  if (!account.token) return { ok: false, error: "No Page access token stored." };
  try {
    const res = await fetch(`${GRAPH}/${version()}/${account.page_id}/messages`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${account.token}` },
      body: JSON.stringify(socialSendBody(person, text, window)),
    });
    const json = (await res.json().catch(() => ({}))) as { message_id?: string; error?: { message?: string } };
    if (!res.ok) return { ok: false, error: json.error?.message ?? `HTTP ${res.status}` };
    return { ok: true, messageId: json.message_id };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/** The customer's name (Messenger) or name and @username (Instagram). Best effort: null when not allowed. */
export async function fetchSocialProfile(
  platform: SocialPlatform,
  person: string,
  token: string | null,
): Promise<{ name: string | null; username: string | null } | null> {
  if (!token || simulatorEnabled()) return null;
  const fields = platform === "messenger" ? "first_name,last_name" : "name,username";
  try {
    const res = await fetch(`${GRAPH}/${version()}/${person}?fields=${fields}`, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) return null;
    const j = (await res.json()) as { first_name?: string; last_name?: string; name?: string; username?: string };
    const name = platform === "messenger" ? [j.first_name, j.last_name].filter(Boolean).join(" ") : (j.name ?? "");
    return { name: name || null, username: j.username ?? null };
  } catch {
    return null;
  }
}
