import Link from "next/link";
import { getSession } from "@/lib/auth/session";
import { userClient } from "@/lib/db/user";
import { formatMoney } from "@/lib/money";
import { Badge, buttonClass, Card, Input, PageHeader } from "@/components/ui";
import { JOB_STATUS } from "./status";

export const metadata = { title: "Jobs · Morekisi" };

const FILTERS = [
  ["open", "In the workshop", ["received", "quoted", "approved", "in_progress"]],
  ["ready", "Ready to collect", ["ready"]],
  ["closed", "Closed", ["collected", "declined", "cancelled"]],
] as const;

interface Row {
  id: string;
  job_no: string;
  status: string;
  item: string;
  item_ref: string | null;
  promised_on: string | null;
  created_at: string;
  customers: { name: string; phone: string | null } | null;
  business_users: { name: string } | null;
}

export default async function JobsPage({ searchParams }: { searchParams: Promise<{ show?: string; q?: string }> }) {
  const { current } = await getSession();
  const cur = current.currency;
  const { show = "open", q = "" } = await searchParams;
  const filter = FILTERS.find((f) => f[0] === show) ?? FILTERS[0];
  const db = await userClient();

  let query = db
    .from("job_cards")
    .select("id, job_no, status, item, item_ref, promised_on, created_at, customers(name, phone), business_users!job_cards_staff_id_fkey(name)")
    .eq("business_id", current.businessId)
    .in("status", [...filter[2]])
    .order("created_at", { ascending: false })
    .limit(200);
  const term = q.trim().replace(/[%,()*]/g, " ").trim();
  if (term) query = query.or(`job_no.ilike.%${term}%,item.ilike.%${term}%,item_ref.ilike.%${term}%`);
  const [{ data: rows }, { data: counts }] = await Promise.all([query, db.from("job_cards").select("status").eq("business_id", current.businessId).not("status", "in", "(collected,declined,cancelled)")]);
  const jobs = (rows ?? []) as unknown as Row[];
  const { data: totals } = jobs.length ? await db.from("job_card_totals").select("job_id, total").in("job_id", jobs.map((j) => j.id)) : { data: [] };
  const totalOf = new Map((totals ?? []).map((t) => [t.job_id as string, Number(t.total)]));
  const count = (statuses: readonly string[]) => (counts ?? []).filter((c) => statuses.includes(c.status)).length;
  const today = new Date().toISOString().slice(0, 10);

  return (
    <>
      <PageHeader
        title="Jobs"
        description="Repairs and other work on customers' items: intake, quote, approval on WhatsApp, ready, collected."
        actions={
          <Link href="/app/jobs/new" className={buttonClass()}>
            + New job
          </Link>
        }
      />
      <div className="mb-4 flex flex-wrap items-center gap-2">
        {FILTERS.map(([key, label, statuses]) => (
          <Link
            key={key}
            href={`/app/jobs?show=${key}`}
            className={`rounded-full px-3 py-1 text-sm ${key === filter[0] ? "bg-emerald-700 text-white" : "bg-neutral-100 text-neutral-700 dark:bg-neutral-800 dark:text-neutral-200"}`}
          >
            {label}
            {key !== "closed" && ` · ${count(statuses)}`}
          </Link>
        ))}
        <form className="ml-auto flex gap-1">
          <input type="hidden" name="show" value={filter[0]} />
          <Input name="q" defaultValue={q} placeholder="Job no, item, reg…" className="w-48" aria-label="Search jobs" />
          <button className={buttonClass("secondary")}>Search</button>
        </form>
      </div>

      {jobs.length === 0 ? (
        <Card>
          <p className="text-sm text-neutral-500">
            {filter[0] === "open" && !term ? (
              <>
                Nothing in the workshop. When a customer brings something in, add a <Link href="/app/jobs/new" className="underline">new job</Link>: they get the quote on WhatsApp and can approve it with one tap.
              </>
            ) : (
              "No jobs here."
            )}
          </p>
        </Card>
      ) : (
        <ul className="space-y-2">
          {jobs.map((j) => {
            const late = j.promised_on && j.promised_on < today && !["ready", "collected", "declined", "cancelled"].includes(j.status);
            return (
              <li key={j.id}>
                <Link href={`/app/jobs/${j.id}`} className="block rounded-lg border border-neutral-200 bg-white p-3 text-sm hover:border-emerald-600 dark:border-neutral-800 dark:bg-neutral-900">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="font-semibold">
                        {j.item}
                        {j.item_ref && <span className="font-normal text-neutral-500"> · {j.item_ref}</span>}
                      </p>
                      <p className="text-neutral-500">
                        {j.job_no} · {j.customers?.name}
                        {j.business_users?.name && ` · ${j.business_users.name}`}
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="tabular-nums">{formatMoney(totalOf.get(j.id) ?? 0, cur)}</span>
                      <Badge tone={JOB_STATUS[j.status].tone}>{JOB_STATUS[j.status].label}</Badge>
                    </div>
                  </div>
                  {j.promised_on && <p className={`mt-1 text-xs ${late ? "font-medium text-red-700" : "text-neutral-500"}`}>Promised for {j.promised_on}{late && " (late)"}</p>}
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}
