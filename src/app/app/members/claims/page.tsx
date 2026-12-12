import Link from "next/link";
import { redirect } from "next/navigation";
import { getSession, hasRole } from "@/lib/auth/session";
import { adminClient } from "@/lib/db/server";
import { formatMoney } from "@/lib/money";
import { groupOverview } from "@/lib/groups/data";
import { hasBurial } from "@/lib/groups/ledger";
import { ActionForm } from "@/components/action-form";
import { Badge, Card, Field, Input, Notice, PageHeader } from "@/components/ui";
import { decideClaim, payClaim } from "../actions";
import { MethodSelect, dateLabel } from "../ui";

export const metadata = { title: "Funeral claims · Morekisi" };

const STATUS = {
  pending: ["Waiting for approval", "amber"],
  approved: ["Approved, to pay", "amber"],
  paid: ["Paid", "green"],
  declined: ["Declined", "neutral"],
} as const;

interface Claim {
  id: string;
  claim_no: string;
  member_id: string;
  deceased: string;
  dependent_id: string | null;
  died_on: string;
  amount: number;
  status: keyof typeof STATUS;
  warnings: string[];
  decline_reason: string | null;
  note: string | null;
  created_at: string;
}

const DONE = { approved: "Claim approved. The treasurer can now record the payment.", declined: "Claim declined.", paid: "Claim paid from the group's money." } as const;

export default async function ClaimsPage({ searchParams }: { searchParams: Promise<{ new?: string; done?: string }> }) {
  const { current } = await getSession();
  const cur = current.currency;
  if (current.businessType !== "group") redirect("/app");
  const { new: created, done } = await searchParams;
  const g = await groupOverview(current.businessId);
  const { data } = await adminClient()
    .from("group_claims")
    .select("id, claim_no, member_id, deceased, dependent_id, died_on, amount, status, warnings, decline_reason, note, created_at")
    .eq("business_id", current.businessId)
    .order("created_at", { ascending: false })
    .limit(100);
  const claims = (data ?? []) as Claim[];
  const member = new Map(g.positions.map((p) => [p.memberId, p]));
  const isOwner = hasRole(current.role, "owner");
  const isManager = hasRole(current.role, "manager");

  return (
    <>
      <PageHeader title="Funeral claims" description="Start a claim from the member's page. The chairperson approves it, then the treasurer pays it from the group's money." />
      {created && (
        <div className="mb-4">
          <Notice tone="success">Claim started. Check the warnings (if any) before approving.</Notice>
        </div>
      )}
      {done && done in DONE && (
        <div className="mb-4">
          <Notice tone="success">{DONE[done as keyof typeof DONE]}</Notice>
        </div>
      )}
      {!hasBurial(g.rules.kind) && (
        <div className="mb-4">
          <Notice>This group&apos;s rules don&apos;t include funeral cover. Change it under Group rules if members are covered.</Notice>
        </div>
      )}
      {claims.length === 0 ? (
        <Card>
          <p className="text-sm text-neutral-500">No claims. 🕊️</p>
        </Card>
      ) : (
        <div className="space-y-4">
          {claims.map((c) => {
            const m = member.get(c.member_id);
            const [label, tone] = STATUS[c.status];
            return (
              <Card key={c.id}>
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <p className="font-semibold">
                      {c.deceased} <span className="font-normal text-neutral-500">· {c.claim_no}</span>
                    </p>
                    <p className="text-sm text-neutral-500">
                      {c.dependent_id ? "Dependant of " : "Member "}
                      <Link href={`/app/members/${c.member_id}`} className="underline">
                        {m?.name ?? "member"}
                      </Link>{" "}
                      · passed away {dateLabel(c.died_on)}
                      {c.note && ` · ${c.note}`}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="whitespace-nowrap font-semibold tabular-nums">{formatMoney(Number(c.amount), cur)}</span>
                    <Badge tone={tone}>{label}</Badge>
                  </div>
                </div>
                {c.warnings.length > 0 && c.status !== "paid" && (
                  <ul className="mt-3 space-y-1 rounded-md bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-200">
                    {c.warnings.map((w) => (
                      <li key={w}>⚠️ {w}</li>
                    ))}
                  </ul>
                )}
                {c.decline_reason && <p className="mt-2 text-sm text-neutral-500">Declined: {c.decline_reason}</p>}

                {c.status === "pending" && isOwner && (
                  <div className="mt-4 flex flex-wrap items-end gap-4">
                    <ActionForm action={decideClaim} submitLabel="Approve">
                      <input type="hidden" name="claim_id" value={c.id} />
                      <input type="hidden" name="decision" value="approve" />
                    </ActionForm>
                    <ActionForm action={decideClaim} submitLabel="Decline" variant="secondary" className="flex flex-wrap items-end gap-2">
                      <input type="hidden" name="claim_id" value={c.id} />
                      <input type="hidden" name="decision" value="decline" />
                      <Input name="reason" required placeholder="Why?" className="w-56" aria-label="Reason for declining" />
                    </ActionForm>
                  </div>
                )}
                {c.status === "pending" && !isOwner && <p className="mt-3 text-sm text-neutral-500">Waiting for the owner (chairperson) to approve.</p>}
                {c.status === "approved" && isManager && (
                  <div className="mt-4">
                    <ActionForm action={payClaim} submitLabel={`Record payment of ${formatMoney(Number(c.amount), cur)}`}>
                      <input type="hidden" name="claim_id" value={c.id} />
                      <div className="grid gap-4 sm:grid-cols-2">
                        <Field label="Paid by">
                          <MethodSelect country={current.country} defaultValue="eft" />
                        </Field>
                        <Field label="Reference">
                          <Input name="reference" maxLength={120} />
                        </Field>
                      </div>
                      <p className="text-sm text-neutral-500">In hand: {formatMoney(g.inHand, cur)}</p>
                    </ActionForm>
                  </div>
                )}
              </Card>
            );
          })}
        </div>
      )}
    </>
  );
}
