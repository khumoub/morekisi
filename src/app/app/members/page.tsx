import Link from "next/link";
import { redirect } from "next/navigation";
import { getSession, hasRole } from "@/lib/auth/session";
import { formatMoney } from "@/lib/money";
import { groupOverview } from "@/lib/groups/data";
import { hasBurial, hasSavings, ordinal } from "@/lib/groups/ledger";
import { ActionForm } from "@/components/action-form";
import { Badge, buttonClass, Card, Field, Input, Notice, PageHeader } from "@/components/ui";
import { addMember } from "./actions";
import { MethodSelect, StandingBadge } from "./ui";

export const metadata = { title: "Members · Morekisi" };

const FILTERS = [
  ["active", "Members"],
  ["behind", "Behind"],
  ["left", "Left / suspended"],
] as const;

export default async function MembersPage({ searchParams }: { searchParams: Promise<{ show?: string; q?: string; denied?: string }> }) {
  const { current } = await getSession();
  const cur = current.currency;
  if (current.businessType !== "group") redirect("/app");
  const { show = "active", q = "", denied } = await searchParams;
  const g = await groupOverview(current.businessId);
  const isManager = hasRole(current.role, "manager");
  const term = q.trim().toLowerCase();

  const active = g.positions.filter((p) => p.status === "active");
  const owed = g.positions.filter((p) => p.status !== "left" && p.arrears > 0);
  const shown = g.positions
    .filter((p) => (show === "behind" ? p.status !== "left" && p.arrears > 0 : show === "left" ? p.status !== "active" : p.status === "active"))
    .filter((p) => !term || `${p.name} ${p.phone ?? ""} ${p.memberNo}`.toLowerCase().includes(term));

  const stats = [
    { label: "Active members", value: String(active.length) },
    { label: "Money in hand", value: formatMoney(g.inHand, cur), href: "/app/members/book" },
    { label: "Owed by members", value: formatMoney(owed.reduce((s, p) => s + p.arrears, 0), cur), href: "/app/members?show=behind" },
    ...(hasSavings(g.rules.kind) ? [{ label: "Out on loan", value: formatMoney(g.positions.reduce((s, p) => s + p.loanOwed, 0), cur) }] : []),
    ...(hasBurial(g.rules.kind) ? [{ label: "Covered for funerals", value: `${active.filter((p) => p.covered).length} of ${active.length}` }] : []),
  ];

  return (
    <>
      <PageHeader
        title="Members"
        description={`${g.name}: contributions${hasSavings(g.rules.kind) ? ", savings and loans" : ""}${hasBurial(g.rules.kind) ? ", funeral cover" : ""}.`}
        actions={
          isManager ? (
            <a href="#add" className={buttonClass()}>
              + Add member
            </a>
          ) : null
        }
      />
      {denied && (
        <div className="mb-4">
          <Notice tone="error">That page is only for the chairperson or treasurer.</Notice>
        </div>
      )}
      {g.rules.contribution === 0 && (
        <div className="mb-4">
          <Notice>
            Set the monthly contribution and the group&apos;s other rules first
            {hasRole(current.role, "owner") ? (
              <>
                {" "}
                under{" "}
                <Link href="/app/members/settings" className="underline">
                  Group rules
                </Link>
              </>
            ) : (
              " (the owner can do this under Group rules)"
            )}
            . Until then nobody owes anything.
          </Notice>
        </div>
      )}

      <div className="mb-6 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
        {stats.map((s) => {
          const body = (
            <>
              <p className="text-xs text-neutral-500">{s.label}</p>
              <p className="mt-1 text-lg font-semibold tabular-nums">{s.value}</p>
            </>
          );
          return "href" in s && s.href ? (
            <Link key={s.label} href={s.href} className="rounded-lg border border-neutral-200 bg-white p-3 hover:border-emerald-600 dark:border-neutral-800 dark:bg-neutral-900">
              {body}
            </Link>
          ) : (
            <div key={s.label} className="rounded-lg border border-neutral-200 bg-white p-3 dark:border-neutral-800 dark:bg-neutral-900">
              {body}
            </div>
          );
        })}
      </div>

      <div className="mb-4 flex flex-wrap items-center gap-2">
        {FILTERS.map(([key, label]) => (
          <Link
            key={key}
            href={`/app/members?show=${key}`}
            className={`rounded-full px-3 py-1 text-sm ${key === show ? "bg-emerald-700 text-white" : "bg-neutral-100 text-neutral-700 dark:bg-neutral-800 dark:text-neutral-200"}`}
          >
            {label}
            {key === "behind" && ` · ${owed.length}`}
          </Link>
        ))}
        <form className="ml-auto flex gap-1">
          <input type="hidden" name="show" value={show} />
          <Input name="q" defaultValue={q} placeholder="Name, phone, MB-…" className="w-44" aria-label="Search members" />
          <button className={buttonClass("secondary")}>Search</button>
        </form>
      </div>

      {shown.length === 0 ? (
        <Card>
          <p className="text-sm text-neutral-500">
            {g.positions.length === 0 ? "No members yet. Add your members below; they can then check their balance and pay on WhatsApp." : "Nobody here."}
          </p>
        </Card>
      ) : (
        <ul className="space-y-2">
          {shown.map((p) => (
            <li key={p.memberId}>
              <Link
                href={`/app/members/${p.memberId}`}
                className="block rounded-lg border border-neutral-200 bg-white p-3 text-sm hover:border-emerald-600 dark:border-neutral-800 dark:bg-neutral-900"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="font-semibold">{p.name}</p>
                    <p className="text-neutral-500">
                      {p.memberNo}
                      {p.phone && ` · ${p.phone}`} · paid {formatMoney(p.contributed, cur)}
                      {p.loanOwed > 0 && ` · loan ${formatMoney(p.loanOwed, cur)}`}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {p.status === "suspended" && <Badge tone="amber">Suspended</Badge>}
                    {hasBurial(g.rules.kind) && p.status === "active" && (p.covered ? <Badge tone="green">Covered</Badge> : <Badge tone="amber">Not covered</Badge>)}
                    <StandingBadge p={p} cur={cur} />
                  </div>
                </div>
              </Link>
            </li>
          ))}
        </ul>
      )}

      {isManager && (
        <div id="add" className="mt-8 max-w-xl scroll-mt-4">
          <Card>
            <h2 className="mb-1 font-semibold">Add a member</h2>
            <p className="mb-4 text-sm text-neutral-500">
              Contributions are owed from the month they join (from the next month if they join after the {ordinal(g.rules.dueDay)}). With their WhatsApp number they can check their balance and pay.
            </p>
            <ActionForm action={addMember} submitLabel="Add member">
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Name">
                  <Input name="name" required placeholder="Lesego Kgosi" />
                </Field>
                <Field label="WhatsApp number">
                  <Input name="phone" inputMode="tel" placeholder={current.country.examplePhone} />
                </Field>
                <Field label="Joined on">
                  <Input name="joined_on" type="date" defaultValue={g.today} max={g.today} />
                </Field>
                <Field label="Joining fee paid" hint="Leave at 0 if not paid yet.">
                  <Input name="joining_fee" inputMode="decimal" defaultValue={g.rules.joiningFee ? String(g.rules.joiningFee / 100) : "0"} />
                </Field>
                <Field label="Joining fee paid by">
                  <MethodSelect country={current.country} />
                </Field>
              </div>
            </ActionForm>
          </Card>
        </div>
      )}
    </>
  );
}
