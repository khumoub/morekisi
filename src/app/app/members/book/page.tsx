import Link from "next/link";
import { redirect } from "next/navigation";
import { getSession, hasRole } from "@/lib/auth/session";
import { adminClient } from "@/lib/db/server";
import { formatMoney, parseMoney } from "@/lib/money";
import { methodName } from "@/lib/countries";
import { groupOverview } from "@/lib/groups/data";
import { ENTRY_LABEL, MONEY_IN, hasSavings, nextInLine, shareOut, type EntryKind } from "@/lib/groups/ledger";
import { ActionForm } from "@/components/action-form";
import { buttonClass, Card, Field, Input, Notice, PageHeader, Select } from "@/components/ui";
import { recordEntry, recordPayout, recordShareOut } from "../actions";
import { MethodSelect, dateLabel } from "../ui";

export const metadata = { title: "Group book · Morekisi" };

interface Entry {
  id: string;
  kind: EntryKind;
  amount: number;
  method: string | null;
  reference: string | null;
  entry_date: string;
  note: string | null;
  member_id: string | null;
  voided_at: string | null;
}

export default async function GroupBookPage({ searchParams }: { searchParams: Promise<{ pool?: string; shared?: string }> }) {
  const { current } = await getSession();
  const cur = current.currency;
  if (current.businessType !== "group") redirect("/app");
  const { pool: poolParam, shared } = await searchParams;
  const g = await groupOverview(current.businessId);
  const isManager = hasRole(current.role, "manager");
  const isOwner = hasRole(current.role, "owner");
  const nameOf = new Map(g.positions.map((p) => [p.memberId, `${p.name} (${p.memberNo})`]));

  const db = adminClient();
  const [{ data: rows }, { data: payoutRows }] = await Promise.all([
    db
      .from("group_entries")
      .select("id, kind, amount, method, reference, entry_date, note, member_id, voided_at")
      .eq("business_id", current.businessId)
      .is("voided_at", null)
      .order("entry_date", { ascending: false })
      .order("created_at", { ascending: false })
      .limit(60),
    db.from("group_entries").select("member_id").eq("business_id", current.businessId).eq("kind", "payout").is("voided_at", null),
  ]);
  const entries = (rows ?? []) as Entry[];
  const totals = (kinds: readonly string[]) => g.cash.filter((c) => kinds.includes(c.kind)).reduce((s, c) => s + c.total, 0);
  const moneyIn = totals(MONEY_IN);
  const moneyOut = totals(["loan_out", "payout", "claim", "share_out", "other_out"]);

  const savings = hasSavings(g.rules.kind);
  const rotating = savings && g.rules.model === "rotating";
  const accumulating = savings && g.rules.model === "accumulating";
  const active = g.positions.filter((p) => p.status === "active");

  // Rotating: whose turn it is
  const payouts: Record<string, number> = {};
  for (const r of payoutRows ?? []) if (r.member_id) payouts[r.member_id] = (payouts[r.member_id] ?? 0) + 1;
  const next = rotating ? nextInLine(g.positions, payouts) : null;

  // Accumulating: share-out of the pool by what each member saved this cycle
  const loansOut = g.positions.reduce((s, p) => s + p.loanOwed, 0);
  const pool = Math.max(0, Math.min(parseMoney(poolParam ?? "", cur) ?? g.inHand, g.inHand));
  const shares = accumulating ? shareOut(g.positions.map((p) => ({ ...p, saved: p.cycleSaved })), pool).filter((s) => s.saved > 0) : [];
  const savedTotal = shares.reduce((s, m) => s + m.cycleSaved, 0);

  return (
    <>
      <PageHeader title="Group book" description={`Every ${cur.name.toLowerCase()} in and out of ${g.name}${g.rules.cycleStart ? `, this cycle since ${dateLabel(g.rules.cycleStart)}` : ""}.`} />
      {shared && (
        <div className="mb-4">
          <Notice tone="success">Share-out recorded. A new savings cycle starts tomorrow.</Notice>
        </div>
      )}

      <div className="mb-6 grid grid-cols-3 gap-3">
        {[
          ["Money in", moneyIn],
          ["Money out", moneyOut],
          ["In hand", g.inHand],
        ].map(([label, value]) => (
          <div key={label} className="rounded-lg border border-neutral-200 bg-white p-3 dark:border-neutral-800 dark:bg-neutral-900">
            <p className="text-xs text-neutral-500">{label}</p>
            <p className="mt-1 whitespace-nowrap text-lg font-semibold tabular-nums">{formatMoney(Number(value), cur)}</p>
          </div>
        ))}
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <h2 className="mb-3 font-semibold">Where the money came from and went</h2>
          <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 text-sm">
            {g.cash.length === 0 && <dd className="text-neutral-500">Nothing recorded yet.</dd>}
            {[...g.cash]
              .sort((a, b) => Number(MONEY_IN.includes(b.kind as EntryKind)) - Number(MONEY_IN.includes(a.kind as EntryKind)) || b.total - a.total)
              .map((c) => (
                <div key={c.kind} className="contents">
                  <dt>{ENTRY_LABEL[c.kind as EntryKind] ?? c.kind}</dt>
                  <dd className={`text-right tabular-nums ${MONEY_IN.includes(c.kind as EntryKind) ? "text-emerald-700" : "text-red-700"}`}>
                    {MONEY_IN.includes(c.kind as EntryKind) ? "+" : "−"}
                    {formatMoney(c.total, cur)}
                  </dd>
                </div>
              ))}
          </dl>
        </Card>

        {rotating && (
          <Card>
            <h2 className="mb-1 font-semibold">This month&apos;s payout</h2>
            <p className="mb-4 text-sm text-neutral-500">
              {next ? (
                <>
                  Next in line: <span className="font-medium text-neutral-900 dark:text-neutral-100">{next.name}</span> ({payouts[next.memberId] ?? 0} payouts so far).
                </>
              ) : (
                "Add members to start the rotation."
              )}
            </p>
            {isManager && next && (
              <ActionForm action={recordPayout} submitLabel="Record payout">
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label="To">
                    <Select name="member_id" defaultValue={next.memberId}>
                      {active.map((p) => (
                        <option key={p.memberId} value={p.memberId}>
                          {p.name} · {payouts[p.memberId] ?? 0} payouts
                        </option>
                      ))}
                    </Select>
                  </Field>
                  <Field label={`Amount (${cur.symbol})`}>
                    <Input name="amount" inputMode="decimal" required defaultValue={String((g.rules.contribution * active.length) / 100)} />
                  </Field>
                  <Field label="Paid by">
                    <MethodSelect country={current.country} />
                  </Field>
                  <Field label="Reference">
                    <Input name="reference" maxLength={120} />
                  </Field>
                </div>
              </ActionForm>
            )}
          </Card>
        )}

        {isManager && (
          <Card>
            <h2 className="mb-1 font-semibold">Other money in or out</h2>
            <p className="mb-4 text-sm text-neutral-500">Bank interest, bank charges, a tent for a funeral, catering at the year-end party…</p>
            <ActionForm action={recordEntry} submitLabel="Record">
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="In or out">
                  <Select name="kind" defaultValue="other_out">
                    <option value="other_out">Money out</option>
                    <option value="other_in">Money in</option>
                  </Select>
                </Field>
                <Field label={`Amount (${cur.symbol})`}>
                  <Input name="amount" inputMode="decimal" required />
                </Field>
                <Field label="What for">
                  <Input name="note" required maxLength={300} placeholder="Bank charges" />
                </Field>
                <Field label="Paid by">
                  <MethodSelect country={current.country} />
                </Field>
                <Field label="Date">
                  <Input name="entry_date" type="date" defaultValue={g.today} max={g.today} />
                </Field>
                <Field label="Reference">
                  <Input name="reference" maxLength={120} />
                </Field>
              </div>
            </ActionForm>
          </Card>
        )}
      </div>

      {accumulating && (
        <div className="mt-8">
          <h2 className="mb-1 font-semibold">Share-out</h2>
          <p className="mb-4 text-sm text-neutral-500">
            At the end of the cycle the money in hand (savings plus the interest earned on loans) is shared in proportion to what each member saved this cycle.
            {loansOut > 0 && ` ${formatMoney(loansOut, cur)} is still out on loan: it's usually collected first.`}
          </p>
          <form className="mb-4 flex flex-wrap items-end gap-2">
            <Field label={`Amount to share (${cur.symbol})`}>
              <Input name="pool" inputMode="decimal" defaultValue={String(pool / 100)} className="w-40" />
            </Field>
            <button className={buttonClass("secondary")}>Work it out</button>
          </form>
          {shares.length === 0 ? (
            <Card>
              <p className="text-sm text-neutral-500">Nobody has saved anything this cycle yet.</p>
            </Card>
          ) : (
            <Card>
              <ActionForm action={recordShareOut} submitLabel={`Record share-out of ${formatMoney(shares.reduce((s, m) => s + m.share, 0), cur)}`}>
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-left text-xs text-neutral-500">
                      <th className="py-1 font-normal">Member</th>
                      <th className="py-1 text-right font-normal">Saved</th>
                      <th className="py-1 text-right font-normal">Share ({cur.symbol})</th>
                    </tr>
                  </thead>
                  <tbody>
                    {shares.map((s) => (
                      <tr key={s.memberId} className="border-t border-neutral-100 dark:border-neutral-800">
                        <td className="py-1.5 pr-2">{s.name}</td>
                        <td className="py-1.5 pr-3 text-right tabular-nums">{formatMoney(s.cycleSaved, cur)}</td>
                        <td className="py-1.5 text-right">
                          {isOwner ? (
                            <div className="ml-auto w-28">
                              <Input name={`share_${s.memberId}`} inputMode="decimal" defaultValue={(s.share / 100).toFixed(2)} className="text-right" aria-label={`Share for ${s.name}`} />
                            </div>
                          ) : (
                            <span className="tabular-nums">{formatMoney(s.share, cur)}</span>
                          )}
                        </td>
                      </tr>
                    ))}
                    <tr className="border-t border-neutral-200 font-medium dark:border-neutral-700">
                      <td className="py-1.5">Total</td>
                      <td className="py-1.5 pr-3 text-right tabular-nums">{formatMoney(savedTotal, cur)}</td>
                      <td className="py-1.5 text-right tabular-nums">{formatMoney(shares.reduce((s, m) => s + m.share, 0), cur)}</td>
                    </tr>
                  </tbody>
                </table>
                {isOwner ? (
                  <Field label="Paid out by">
                    <MethodSelect country={current.country} />
                  </Field>
                ) : (
                  <p className="text-sm text-neutral-500">Only the owner can record the share-out.</p>
                )}
              </ActionForm>
            </Card>
          )}
        </div>
      )}

      <h2 className="mb-2 mt-8 font-semibold">Latest entries</h2>
      {entries.length === 0 ? (
        <Card>
          <p className="text-sm text-neutral-500">Nothing recorded yet.</p>
        </Card>
      ) : (
        <ul className="divide-y divide-neutral-100 rounded-lg border border-neutral-200 bg-white text-sm dark:divide-neutral-800 dark:border-neutral-800 dark:bg-neutral-900">
          {entries.map((e) => {
            const isIn = MONEY_IN.includes(e.kind);
            return (
              <li key={e.id} className="flex flex-wrap items-start justify-between gap-2 p-3">
                <div className="min-w-0">
                  <p className="font-medium">
                    {ENTRY_LABEL[e.kind]}
                    {e.member_id && (
                      <>
                        {" · "}
                        <Link href={`/app/members/${e.member_id}`} className="font-normal underline">
                          {nameOf.get(e.member_id) ?? "member"}
                        </Link>
                      </>
                    )}
                  </p>
                  <p className="text-xs text-neutral-500">
                    {dateLabel(e.entry_date)}
                    {e.method && ` · ${methodName(e.method, current.country)}`}
                    {e.reference && ` · ${e.reference}`}
                    {e.note && ` · ${e.note}`}
                  </p>
                </div>
                <span className={`whitespace-nowrap pr-1 font-medium tabular-nums ${isIn ? "text-emerald-700" : "text-red-700"}`}>
                  {isIn ? "+" : "−"}
                  {formatMoney(Number(e.amount), cur)}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}
