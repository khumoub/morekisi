import { z } from "zod";

const serverEnvSchema = z.object({
  NEXT_PUBLIC_SUPABASE_URL: z.string().url(),
  SUPABASE_SERVICE_ROLE_KEY: z.string().min(1),
  WHATSAPP_VERIFY_TOKEN: z.string().min(1),
  WHATSAPP_APP_SECRET: z.string().min(1),
  WHATSAPP_ACCESS_TOKEN: z.string().optional(),
  WHATSAPP_API_VERSION: z.string().default("v23.0"),
  // Login codes over WhatsApp (Supabase "Send SMS" hook) — optional; without them use Supabase's SMS provider.
  MOREKISI_PLATFORM_PHONE_NUMBER_ID: z.string().optional(),
  // The Morekisi office number that owners and staff message before connecting their own number:
  // its phone number id (defaults to the platform number above) and the number itself for links, e.g. 26771234567.
  MOREKISI_OFFICE_PHONE_NUMBER_ID: z.string().optional(),
  MOREKISI_OFFICE_WHATSAPP: z.string().regex(/^\d{8,15}$/).optional(),
  WHATSAPP_LOGIN_TEMPLATE: z.string().default("morekisi_login_code"),
  WHATSAPP_LOGIN_TEMPLATE_LANG: z.string().default("en"),
  SUPABASE_SEND_SMS_HOOK_SECRET: z.string().optional(),
  // Facebook Messenger / Instagram (/api/meta). Default to the WhatsApp values when it's the same Meta app.
  META_APP_SECRET: z.string().optional(),
  META_VERIFY_TOKEN: z.string().optional(),
  // "true" once Meta approved the Human Agent feature: people can reply up to 7 days after the customer's last message
  META_HUMAN_AGENT: z.string().optional(),
});

export type ServerEnv = z.infer<typeof serverEnvSchema>;

let cached: ServerEnv | undefined;

/** Server-side environment, validated once. Throws with a clear message if something is missing. */
export function serverEnv(): ServerEnv {
  if (!cached) {
    const parsed = serverEnvSchema.safeParse(process.env);
    if (!parsed.success) {
      const missing = parsed.error.issues.map((i) => i.path.join(".")).join(", ");
      throw new Error(`Missing or invalid environment variables: ${missing}`);
    }
    cached = parsed.data;
  }
  return cached;
}
