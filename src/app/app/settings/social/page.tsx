import { headers } from "next/headers";
import { requireRole } from "@/lib/auth/session";
import { userClient } from "@/lib/db/user";
import { ActionForm } from "@/components/action-form";
import { Badge, Card, Field, Input, Notice, PageHeader } from "@/components/ui";
import { connectSocial, disconnectSocial } from "../actions";

export const metadata = { title: "Facebook & Instagram · Morekisi" };

export default async function SocialPage() {
  const { current } = await requireRole("owner");
  const db = await userClient();
  const { data: accounts } = await db
    .from("social_accounts")
    .select("platform, external_id, page_id, name, created_at")
    .eq("business_id", current.businessId)
    .eq("active", true);
  const page = accounts?.find((a) => a.platform === "messenger");
  const ig = accounts?.find((a) => a.platform === "instagram");

  const h = await headers();
  const host = h.get("x-forwarded-host") ?? h.get("host") ?? "your-domain";
  const webhookUrl = `https://${host}/api/meta`;

  return (
    <>
      <PageHeader
        title="Facebook & Instagram"
        description="Messages to your Facebook Page and Instagram account arrive in the Inbox next to WhatsApp, and your team replies from there."
      />
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          {page ? (
            <Card>
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <div>
                    <p className="text-sm text-neutral-500">Facebook Page (Messenger)</p>
                    <p className="text-lg font-semibold">{page.name ?? page.external_id}</p>
                  </div>
                  <Badge tone="green">connected</Badge>
                </div>
                <div className="flex items-center justify-between">
                  <div>
                    <p className="text-sm text-neutral-500">Instagram</p>
                    <p className="text-lg font-semibold">{ig ? (ig.name ?? ig.external_id) : "Not connected"}</p>
                  </div>
                  {ig && <Badge tone="green">connected</Badge>}
                </div>
              </div>
              <div className="mt-4">
                <ActionForm action={disconnectSocial} submitLabel="Disconnect both" variant="danger" />
              </div>
            </Card>
          ) : (
            <Notice>Not connected yet. Customers who message your Facebook Page or Instagram won&apos;t show in the Inbox until you connect.</Notice>
          )}

          <Card>
            <h2 className="mb-1 font-semibold">{page ? "Update connection" : "Connect your Page"}</h2>
            <p className="mb-4 text-sm text-neutral-500">
              Instagram messages come through the Facebook Page your Instagram professional account is linked to, so one Page access token covers both.
            </p>
            <ActionForm action={connectSocial} submitLabel={page ? "Update" : "Connect"}>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Facebook Page ID">
                  <Input name="page_id" defaultValue={page?.external_id} inputMode="numeric" required />
                </Field>
                <Field label="Page name">
                  <Input name="page_name" defaultValue={page?.name ?? ""} placeholder={current.businessName} />
                </Field>
                <Field label="Instagram account ID" hint="Optional. Leave empty to use Messenger only.">
                  <Input name="instagram_id" defaultValue={ig?.external_id} inputMode="numeric" />
                </Field>
                <Field label="Instagram username" hint="Optional, for display.">
                  <Input name="instagram_name" defaultValue={ig?.name?.replace(/^@/, "") ?? ""} placeholder="yourshop.bw" />
                </Field>
                <Field label="Page access token" hint={page ? "Leave empty to keep the stored token." : "A long-lived Page token. Stored encrypted."}>
                  <Input name="access_token" type="password" autoComplete="off" placeholder="EAAG…" />
                </Field>
              </div>
            </ActionForm>
          </Card>
        </div>

        <Card>
          <h2 className="mb-3 font-semibold">Meta webhook settings</h2>
          <p className="text-sm text-neutral-500">In your Meta app, point both the Messenger and the Instagram webhooks to:</p>
          <p className="mt-2 break-all rounded-md bg-neutral-100 px-3 py-2 font-mono text-xs dark:bg-neutral-800">{webhookUrl}</p>
          <p className="mt-3 text-sm text-neutral-500">
            Subscribe to <strong>messages</strong>, <strong>messaging_postbacks</strong> and <strong>message_echoes</strong> (so replies typed in Meta&apos;s own apps show here too).
          </p>
          <h3 className="mt-5 text-sm font-semibold">Good to know</h3>
          <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-neutral-500">
            <li>Meta lets you reply within 24 hours of the customer&apos;s last message (7 days once your app has Meta&apos;s Human Agent approval).</li>
            <li>The WhatsApp bot doesn&apos;t answer Messenger or Instagram; your team does, from the Inbox.</li>
            <li>For Instagram, turn on <em>Allow access to messages</em> in the Instagram app (Settings → Messages and story replies → Message controls).</li>
          </ul>
        </Card>
      </div>
    </>
  );
}
