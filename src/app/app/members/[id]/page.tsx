import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getSession, hasRole } from "@/lib/auth/session";
import { adminClient } from "@/lib/db/server";
import { formatMoney } from "@/lib/money";
import { methodName } from "@/lib/countries";
import { groupOverview } from "@/lib/groups/data";
import { ENTRY_LABEL, MONEY_IN, hasBurial, hasSavings, loanTotal, ordinal, percent, type EntryKind } from "@/lib/groups/ledger";
import { ActionForm } from "@/components/action-form";
import { Badge, Card, Field, Input, Notice, PageHeader, Select } from "@/components/ui";
import { addDependent, createClaim, issueLoan, recordEntry, removeDependent, setMemberStatus, voidEntry } from "../actions";
import { MethodSelect, StandingBadge, STATUS_LABEL, dateLabel } from "../ui";

export const metadata = { title: "Member · Morekisi" };

interface Entry {
  id: string;
  kind: EntryKind;
  amount: number;
  method: string | null;
  reference: string | null;
  entry_date: string;
  note: string | null;
  payment_ref: string | null;
  voided_at: string | null;
  void_reason: string | null;
  group_loans: { loan_no: string } | null;
}

export default async function MemberPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ added?: string }> }) {
  const { current } = await getSession();
  const cur = current.currency;
  if (current.businessType !== "group") redirect("/app");
  const { id } = await params;
  const { added } = await searchParams;
  const g = await groupOverview(current.businessId);
  const p = g.positions.find((x) => x.memberId === id);
  if (!p) notFound();
  const isManager = hasRole(current.role, "manager");
  const savings = hasSavings(g.rules.kind);
  const burial = hasBurial(g.rules.kind);

  const db = adminClient();
  const [{ data: entryRows }, { data: loanRows }, { data: depRows }, { data: claimRows }] = await Promise.all([
    db
      .from("group_entries")
      .select("id, kind, amount, method, reference, entry_date, note, payment_ref, voided_at, void_reason, group_loans(loan_no)")
      .eq("business_id", current.businessId)
      .eq("member_id", id)
      .order("entry_date", { ascending: false })
      .order("created_at", { ascending: false })
      .limit(200),
    db.from("group_loans").select("id, loan_no, principal, interest_bp, months, total_due, issued_on, due_on, status").eq("member_id", id).order("issued_on", { ascending: false }),
    db.from("group_dependents").select("id, name, relationship, born_on, added_on, removed_on").eq("member_id", id).order("created_at"),
    db.from("group_claims").select("id, claim_no, deceased, died_on, amount, status").eq("member_id", id).order("created_at", { ascending: false }),
  ]);
  const entries = (entryRows ?? []) as unknown as Entry[];
  const repaid = new Map<string, number>();
  for (const e of entries) if (e.kind === "loan_repayment" && !e.voided_at && e.group_loans) repaid.set(e.group_loans.loan_no, (repaid.get(e.group_loans.loan_no) ?? 0) + Number(e.amount));
  const loans = (loanRows ?? []).map((l) => ({ ...l, owed: Number(l.total_due) - (repaid.get(l.loan_no) ?? 0) }));
  const openLoans = loans.filter((l) => l.status === "open");
  const dependants = (depRows ?? []).filter((d) => !d.removed_on);
  const suggested = p.arrears > 0 ? p.arrears : p.monthly;

  return (
    <>
      <PageHeader
        title={p.name}
        description={`${p.memberNo}${p.phone ? ` · ${p.phone}` : ""} · joined ${dateLabel(p.joinedOn)}`}
        actions={
          <Link href="/app/members" className="text-sm text-neutral-500 underline">
            All members
          </Link>
        }
      />
      {added && (
        <div className="mb-4">
          <Notice tone="success">Member added.{p.waId ? " They can now message the group's WhatsApp number to check their balance and pay." : ""}</Notice>
        </div>
      )}

      <div className="mb-6 flex flex-wrap items-center gap-2">
        <Badge tone={p.status === "active" ? "green" : p.status === "suspended" ? "amber" : "neutral"}>{STATUS_LABEL[p.status]}</Badge>
        <StandingBadge p={p} cur={cur} />
        {burial && p.status === "active" && (p.covered ? <Badge tone="green">Funeral cover active</Badge> : <Badge tone="amber">{p.coveredFrom > g.today ? `Covered from ${dateLabel(p.coveredFrom)}` : "Cover not active: too far behind"}</Badge>)}
      </div>

      <div className="mb-6 grid grid-cols-2 gap-3 sm:grid-cols-4">
        {[
          ["Monthly", `${formatMoney(p.monthly, cur)} on the ${ordinal(g.rules.dueDay)}`],
          ["Due so far", `${formatMoney(p.dues, cur)} (${p.monthsDue} mo)`],
          ["Paid", formatMoney(p.contributed, cur)],
          [p.arrears >= 0 ? "Owed" : "Ahead", formatMoney(Math.abs(p.arrears), cur)],
          ...(savings && g.rules.model === "accumulating" ? [["Saved this cycle", formatMoney(p.cycleSaved, cur)]] : []),
          ...(savings ? [["Loan to repay", formatMoney(p.loanOwed, cur)]] : []),
        ].map(([label, value]) => (
          <div key={label} className="rounded-lg border border-neutral-200 bg-white p-3 dark:border-neutral-800 dark:bg-neutral-900">
            <p className="text-xs text-neutral-500">{label}</p>
            <p className="mt-1 whitespace-nowrap font-semibold tabular-nums">{value}</p>
          </div>
        ))}
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        {isManager && p.status !== "left" && (
          <Card>
            <h2 className="mb-4 font-semibold">Record money received</h2>
            <ActionForm action={recordEntry} submitLabel="Record">
              <input type="hidden" name="member_id" value={p.memberId} />
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="For">
                  <Select name="kind" defaultValue="contribution">
                    <option value="contribution">Contribution</option>
                    <option value="joining_fee">Joining fee</option>
                    <option value="fine">Fine</option>
                    {openLoans.length > 0 && <option value="loan_repayment">Loan repayment</option>}
                    {savings && g.rules.model === "rotating" && <option value="payout">Payout to this member (money out)</option>}
                  </Select>
                </Field>
                <Field label={`Amount (${cur.symbol})`}>
                  <Input name="amount" inputMode="decimal" required defaultValue={suggested > 0 ? String(suggested / 100) : ""} />
                </Field>
                <Field label="Paid by">
                  <MethodSelect country={current.country} />
                </Field>
                <Field label="Date">
                  <Input name="entry_date" type="date" defaultValue={g.today} max={g.today} />
                </Field>
                {openLoans.length > 0 && (
                  <Field label="Loan (for repayments)">
                    <Select name="loan_id" defaultValue={openLoans[0].id}>
                      {openLoans.map((l) => (
                        <option key={l.id} value={l.id}>
                          {l.loan_no} · {formatMoney(l.owed, cur)} owed
                        </option>
                      ))}
                    </Select>
                  </Field>
                )}
                <Field label="Reference" hint="Orange Money / bank reference, receipt book no.">
                  <Input name="reference" maxLength={120} />
                </Field>
              </div>
            </ActionForm>
          </Card>
        )}

        {savings && (
          <Card>
            <h2 className="mb-1 font-semibold">Loans</h2>
            <p className="mb-4 text-sm text-neutral-500">
              {percent(g.rules.interestBp)} a month on the amount borrowed, agreed up front. Money is lent from what the group has in hand ({formatMoney(g.inHand, cur)}).
            </p>
            {loans.length > 0 && (
              <ul className="mb-4 divide-y divide-neutral-100 text-sm dark:divide-neutral-800">
                {loans.map((l) => (
                  <li key={l.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                    <span>
                      <span className="font-medium">{l.loan_no}</span> · {formatMoney(Number(l.principal), cur)} for {l.months} mo · repay {formatMoney(Number(l.total_due), cur)} by {dateLabel(l.due_on)}
                    </span>
                    {l.status === "open" ? (
                      <Badge tone={l.due_on < g.today ? "red" : "amber"}>
                        {formatMoney(l.owed, cur)} owed{l.due_on < g.today ? " · late" : ""}
                      </Badge>
                    ) : (
                      <Badge tone={l.status === "repaid" ? "green" : "neutral"}>{l.status === "repaid" ? "Repaid" : "Written off"}</Badge>
                    )}
                  </li>
                ))}
              </ul>
            )}
            {isManager && p.status === "active" && (
              <details>
                <summary className="cursor-pointer text-sm font-medium text-emerald-700">Lend money</summary>
                <div className="mt-3">
                  <ActionForm action={issueLoan} submitLabel="Record loan">
                    <input type="hidden" name="member_id" value={p.memberId} />
                    <div className="grid gap-4 sm:grid-cols-2">
                      <Field label={`Amount (${cur.symbol})`}>
                        <Input name="amount" inputMode="decimal" required />
                      </Field>
                      <Field label="Months to repay" hint={`E.g. P1,000 for 2 months: repay ${formatMoney(loanTotal(100_000, g.rules.interestBp, 2), cur)}.`}>
                        <Input name="months" type="number" min={1} max={24} defaultValue={1} required />
                      </Field>
                      <Field label="Given by">
                        <MethodSelect country={current.country} />
                      </Field>
                      <Field label="Note">
                        <Input name="note" maxLength={300} />
                      </Field>
                    </div>
                  </ActionForm>
                </div>
              </details>
            )}
          </Card>
        )}

        {burial && (
          <Card>
            <h2 className="mb-1 font-semibold">Dependants on their cover</h2>
            <p className="mb-4 text-sm text-neutral-500">
              {formatMoney(g.rules.cover, cur)} for the member, {formatMoney(g.rules.dependentCover, cur)} for each dependant, after {g.rules.waitingMonths} months.
            </p>
            {dependants.length === 0 ? (
              <p className="mb-4 text-sm text-neutral-500">No dependants.</p>
            ) : (
              <ul className="mb-4 divide-y divide-neutral-100 text-sm dark:divide-neutral-800">
                {dependants.map((d) => (
                  <li key={d.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                    <span>
                      <span className="font-medium">{d.name}</span> · {d.relationship} · added {dateLabel(d.added_on)}
                    </span>
                    {isManager && (
                      <ActionForm action={removeDependent} submitLabel="Remove" variant="secondary" className="flex items-center gap-2">
                        <input type="hidden" name="member_id" value={p.memberId} />
                        <input type="hidden" name="dependent_id" value={d.id} />
                      </ActionForm>
                    )}
                  </li>
                ))}
              </ul>
            )}
            {isManager && p.status !== "left" && (
              <details>
                <summary className="cursor-pointer text-sm font-medium text-emerald-700">Add a dependant</summary>
                <div className="mt-3">
                  <ActionForm action={addDependent} submitLabel="Add dependant">
                    <input type="hidden" name="member_id" value={p.memberId} />
                    <div className="grid gap-4 sm:grid-cols-2">
                      <Field label="Name">
                        <Input name="name" required maxLength={120} />
                      </Field>
                      <Field label="Relationship">
                        <Input name="relationship" required maxLength={40} placeholder="mother, child, spouse…" />
                      </Field>
                      <Field label="Date of birth">
                        <Input name="born_on" type="date" max={g.today} />
                      </Field>
                      <Field label="Added on" hint="The waiting period counts from here.">
                        <Input name="added_on" type="date" defaultValue={g.today} max={g.today} />
                      </Field>
                    </div>
                  </ActionForm>
                </div>
              </details>
            )}
          </Card>
        )}

        {burial && isManager && (
          <Card>
            <h2 className="mb-1 font-semibold">Funeral claim</h2>
            {(claimRows ?? []).length > 0 && (
              <ul className="mb-4 text-sm">
                {(claimRows ?? []).map((c) => (
                  <li key={c.id}>
                    <Link href="/app/members/claims" className="underline">
                      {c.claim_no}
                    </Link>{" "}
                    · {c.deceased} · {formatMoney(Number(c.amount), cur)} · {c.status}
                  </li>
                ))}
              </ul>
            )}
            <p className="mb-4 text-sm text-neutral-500">Record a death to start a claim. We check the waiting period and arrears; the chairperson approves it before it&apos;s paid.</p>
            <ActionForm action={createClaim} submitLabel="Start claim">
              <input type="hidden" name="member_id" value={p.memberId} />
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Who passed away">
                  <Select name="deceased" defaultValue="member">
                    <option value="member">{p.name} (the member)</option>
                    {dependants.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.name} ({d.relationship})
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field label="Date of death">
                  <Input name="died_on" type="date" required max={g.today} />
                </Field>
                <Field label={`Amount to pay (${cur.symbol})`} hint="Leave empty for the cover amount in the rules.">
                  <Input name="amount" inputMode="decimal" />
                </Field>
                <Field label="Note">
                  <Input name="note" maxLength={300} />
                </Field>
              </div>
            </ActionForm>
          </Card>
        )}
      </div>

      <h2 className="mb-2 mt-8 font-semibold">Statement</h2>
      {entries.length === 0 ? (
        <Card>
          <p className="text-sm text-neutral-500">Nothing recorded yet.</p>
        </Card>
      ) : (
        <ul className="divide-y divide-neutral-100 rounded-lg border border-neutral-200 bg-white text-sm dark:divide-neutral-800 dark:border-neutral-800 dark:bg-neutral-900">
          {entries.map((e) => {
            const isIn = MONEY_IN.includes(e.kind);
            return (
              <li key={e.id} className={`p-3 ${e.voided_at ? "opacity-50" : ""}`}>
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className={e.voided_at ? "line-through" : "font-medium"}>
                      {ENTRY_LABEL[e.kind]}
                      {e.group_loans && ` · ${e.group_loans.loan_no}`}
                    </p>
                    <p className="text-xs text-neutral-500">
                      {dateLabel(e.entry_date)}
                      {e.method && ` · ${methodName(e.method, current.country)}`}
                      {e.reference && ` · ${e.reference}`}
                      {e.payment_ref && ` · ${e.payment_ref.startsWith("POP-") ? "from a screenshot" : "paid online"}`}
                      {e.note && ` · ${e.note}`}
                      {e.voided_at && ` · cancelled: ${e.void_reason}`}
                    </p>
                  </div>
                  <span className={`whitespace-nowrap pr-1 font-medium tabular-nums ${isIn ? "text-emerald-700" : "text-red-700"}`}>
                    {isIn ? "+" : "−"}
                    {formatMoney(Number(e.amount), cur)}
                  </span>
                </div>
                {isManager && !e.voided_at && (
                  <details className="mt-1">
                    <summary className="cursor-pointer text-xs text-neutral-500">Cancel this entry</summary>
                    <ActionForm action={voidEntry} submitLabel="Cancel entry" variant="danger" className="mt-2 flex flex-wrap items-end gap-2">
                      <input type="hidden" name="entry_id" value={e.id} />
                      <Input name="reason" required placeholder="Why? e.g. typed twice" className="w-56" aria-label="Reason" />
                    </ActionForm>
                  </details>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {isManager && (
        <div className="mt-8 max-w-md">
          <Card>
            <h2 className="mb-4 font-semibold">Membership</h2>
            <ActionForm action={setMemberStatus} submitLabel="Save">
              <input type="hidden" name="member_id" value={p.memberId} />
              <Field label="Status" hint="Members who left stop owing from the day they left.">
                <Select name="status" defaultValue={p.status}>
                  <option value="active">Active</option>
                  <option value="suspended">Suspended</option>
                  <option value="left">Left the group</option>
                </Select>
              </Field>
            </ActionForm>
          </Card>
        </div>
      )}
    </>
  );
}
