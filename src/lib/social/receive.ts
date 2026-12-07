import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { SocialEvent } from "./meta";
import { fetchSocialProfile } from "./send";

/**
 * Stores Messenger / Instagram webhook events in the inbox. Events for accounts no shop has
 * connected are ignored. Returns how many messages were recorded.
 */
export async function recordSocialEvents(
  db: SupabaseClient,
  events: SocialEvent[],
  profile: typeof fetchSocialProfile = fetchSocialProfile,
): Promise<number> {
  let recorded = 0;
  const accounts = new Map<string, { business_id: string; token: string | null } | null>();
  for (const e of events) {
    const key = `${e.platform}:${e.accountId}`;
    if (!accounts.has(key)) {
      const { data, error } = await db.rpc("social_account_for", { p_platform: e.platform, p_external_id: e.accountId });
      if (error) throw new Error(`social_account_for: ${error.message}`);
      accounts.set(key, (data as { business_id: string; token: string | null }[])[0] ?? null);
    }
    const account = accounts.get(key);
    if (!account) continue;

    // First contact: look up their name so the inbox doesn't say "Facebook user"
    let who: { name: string | null; username: string | null } | null = null;
    if (e.direction === "in") {
      const column = e.platform === "messenger" ? "messenger_id" : "instagram_id";
      const { data: known } = await db.from("customers").select("name").eq("business_id", account.business_id).eq(column, e.person).maybeSingle();
      if (!known || known.name === "Facebook user" || known.name === "Instagram user") who = await profile(e.platform, e.person, account.token);
    }

    const { data, error } = await db.rpc("record_social_message", {
      p_business: account.business_id,
      p_platform: e.platform,
      p_person: e.person,
      p_mid: e.mid,
      p_direction: e.direction,
      p_text: e.text,
      p_payload: e.payload,
      p_name: who?.name ?? null,
      p_username: who?.username ?? null,
      p_at: e.at.toISOString(),
    });
    if (error) throw new Error(`record_social_message: ${error.message}`);
    if (data) recorded++;
  }
  return recorded;
}
