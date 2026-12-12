import { requireRole } from "@/lib/auth/session";
import { campaignBuyers, dueReminders, segmentRecipients, SEGMENT_LABEL, type Segment } from "@/lib/crm/messaging";
import { userClient } from "@/lib/db/user";
import { fmtDate } from "@/lib/format-date";
import { formatMoney } from "@/lib/money";
import { ActionForm } from "@/components/action-form";
import { buttonClass, Card, Checkbox, Field, Input, Notice, PageHeader, Select, Textarea } from "@/components/ui";
import { saveReminderSettings, sendBroadcast, sendRemindersNow } from "./actions";

export const metadata = { title: "Marketing · Morekisi" };

export default async function MarketingPage({ searchParams }: { searchParams: Promise<{ done?: string }> }) {
  const { current } = await requireRole("manager");
  const tz = current.timezone;
  const cur = current.currency;
  const { done } = await searchParams;
  const db = await userClient();
  const [{ data: b }, { data: campaigns }, due] = await Promise.all([
    db.from("businesses").select("reminders_enabled, reminder_every_days, reminder_min_balance").eq("id", current.businessId).single(),
    db.from("campaigns").select("id, name, message, segment, sent_count, skipped_count, sent_at").eq("business_id", current.businessId).order("created_at", { ascending: false }).limit(20),
    dueReminders(current.businessId),
  ]);
  const segments: Segment[] = [{ kind: "all" }, { kind: "owing" }, { kind: "recent", days: 30 }, { kind: "lapsed", days: 60 }];
  const counts = await Promise.all(segments.map((s) => segmentRecipients(current.businessId, s).then((r) => r.length)));
  const effects = await Promise.all((campaigns ?? []).map((c) => campaignBuyers(c.id)));

  return (
    <>
      <PageHeader title="Marketing" description="Payment reminders and promotions on WhatsApp. Customers can reply STOP at any time." />
      {done && (
        <div className="mb-6">
          <Notice tone="success">{done}</Notice>
        </div>
      )}
      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <h2 className="mb-1 font-semibold">Payment reminders</h2>
          <p className="mb-4 text-sm text-neutral-500">
            A polite WhatsApp message to customers who owe you, with their balance and how to pay. Sent between 09:00 and 17:00.
          </p>
          <ActionForm action={saveReminderSettings} submitLabel="Save">
            <Checkbox name="enabled" label="Send reminders automatically" defaultChecked={b?.reminders_enabled} />
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Remind every (days)">
                <Input name="every" type="number" min={1} max={90} defaultValue={b?.reminder_every_days ?? 7} />
              </Field>
              <Field label={`Only if they owe at least (${cur.symbol})`}>
                <Input name="min" inputMode="decimal" defaultValue={((b?.reminder_min_balance ?? 10000) / 100).toFixed(2)} />
              </Field>
            </div>
          </ActionForm>
          <div className="mt-6">
            <p className="text-sm font-medium">Due now ({due.length})</p>
            {due.length === 0 ? (
              <p className="text-sm text-neutral-500">Nobody is due a reminder.</p>
            ) : (
              <ul className="mt-2 divide-y divide-neutral-100 text-sm dark:divide-neutral-800">
                {due.slice(0, 10).map((d) => (
                  <li key={d.id} className="flex justify-between py-1.5">
                    <span>{d.name}</span>
                    <span className="tabular-nums">{formatMoney(d.balance, cur)}</span>
                  </li>
                ))}
              </ul>
            )}
            {due.length > 0 && (
              <form action={sendRemindersNow} className="mt-3">
                <button className={buttonClass("secondary")}>Send reminders now</button>
              </form>
            )}
          </div>
        </Card>

        <Card>
          <h2 className="mb-1 font-semibold">New promotion</h2>
          <p className="mb-4 text-sm text-neutral-500">
            Customers who haven&apos;t written in 24 hours can only get it through a Meta-approved promotion template; without one they are skipped.
          </p>
          <ActionForm action={sendBroadcast} submitLabel="Send promotion">
            <Field label="Name (only you see it)">
              <Input name="name" placeholder="December cement special" required />
            </Field>
            <Field label="Who gets it">
              <Select name="segment" defaultValue="all">
                {segments.map((s, i) => (
                  <option key={s.kind} value={s.kind}>
                    {SEGMENT_LABEL(s)} ({counts[i]})
                  </option>
                ))}
                <option value="tag">Customers with a tag…</option>
              </Select>
            </Field>
            <Field label="Tag (if “with a tag”)">
              <Input name="tag" placeholder="builder" />
            </Field>
            <Field label="Message">
              <Textarea name="message" rows={4} placeholder={"Cement 42.5N now P89 a bag until Saturday! 🧱\nReply here to order and we'll deliver."} required />
            </Field>
          </ActionForm>
        </Card>
      </div>

      <Card className="mt-6">
        <h2 className="mb-3 font-semibold">Past promotions</h2>
        {(campaigns ?? []).length === 0 ? (
          <p className="text-sm text-neutral-500">None yet.</p>
        ) : (
          <table className="w-full text-sm">
            <thead className="text-left text-neutral-500">
              <tr>
                <th className="py-2 font-medium">Promotion</th>
                <th className="py-2 font-medium">Sent</th>
                <th className="py-2 text-right font-medium">Reached</th>
                <th className="py-2 text-right font-medium">Bought since</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-100 dark:divide-neutral-800">
              {campaigns!.map((c, i) => (
                <tr key={c.id}>
                  <td className="py-2">
                    <span className="font-medium">{c.name}</span>
                    <span className="block text-xs text-neutral-500">{SEGMENT_LABEL(c.segment as Segment)}</span>
                  </td>
                  <td className="py-2">{c.sent_at ? fmtDate(c.sent_at, true, tz) : "—"}</td>
                  <td className="py-2 text-right tabular-nums">
                    {c.sent_count}
                    {c.skipped_count > 0 && <span className="block text-xs text-neutral-500">{c.skipped_count} skipped</span>}
                  </td>
                  <td className="py-2 text-right tabular-nums">
                    {effects[i].buyers} customer{effects[i].buyers === 1 ? "" : "s"}
                    <span className="block text-xs text-neutral-500">{formatMoney(effects[i].revenue, cur)}</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
    </>
  );
}
