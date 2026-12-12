import { redirect } from "next/navigation";
import { requireRole } from "@/lib/auth/session";
import { formatMoney } from "@/lib/money";
import { groupOverview } from "@/lib/groups/data";
import { ActionForm } from "@/components/action-form";
import { Card, Field, Input, PageHeader, Select } from "@/components/ui";
import { saveRules } from "../actions";
import { monthName } from "../ui";

export const metadata = { title: "Group rules · Morekisi" };

export default async function GroupRulesPage() {
  const { current } = await requireRole("owner");
  const cur = current.currency;
  if (current.businessType !== "group") redirect("/app");
  const g = await groupOverview(current.businessId);
  const r = g.rules;
  const thisMonth = `${g.today.slice(0, 7)}-01`;
  const upcoming = g.rates.filter((x) => x.from_month > thisMonth && x.amount !== r.contribution);
  const pula = (thebe: number) => String(thebe / 100);

  return (
    <>
      <PageHeader title="Group rules" description="As agreed in your constitution. Members see these when they check their balance on WhatsApp." />
      <div className="max-w-2xl">
        <Card>
          <ActionForm action={saveRules}>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Kind of group">
                <Select name="group_kind" defaultValue={r.kind}>
                  <option value="savings">Savings group (motshelo)</option>
                  <option value="burial">Burial society</option>
                  <option value="both">Both: savings and funeral cover</option>
                </Select>
              </Field>
              <Field
                label={`Monthly contribution (${cur.symbol})`}
                hint={
                  upcoming.length
                    ? `Changes to ${formatMoney(upcoming[upcoming.length - 1].amount, cur)} from ${monthName(upcoming[upcoming.length - 1].from_month)}.`
                    : "A change applies from the next month that isn't due yet; what's already owed stays the same."
                }
              >
                <Input name="contribution" inputMode="decimal" required defaultValue={pula(upcoming.at(-1)?.amount ?? r.contribution)} />
              </Field>
              <Field label="Due on day" hint="Day of the month (1 to 28).">
                <Input name="due_day" type="number" min={1} max={28} required defaultValue={r.dueDay} />
              </Field>
              <Field label={`Joining fee (${cur.symbol})`}>
                <Input name="joining_fee" inputMode="decimal" defaultValue={pula(r.joiningFee)} />
              </Field>
            </div>

            <h2 className="pt-2 font-semibold">Savings</h2>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="How savings are paid out">
                <Select name="savings_model" defaultValue={r.model}>
                  <option value="accumulating">Saved up and shared out at the end of the cycle (with loan interest)</option>
                  <option value="rotating">Each month one member receives everything collected (in turn)</option>
                </Select>
              </Field>
              <Field label="Loan interest (% a month)" hint="Flat, on the amount borrowed. Many groups charge 10% to 30%.">
                <Input name="interest" inputMode="decimal" defaultValue={String(r.interestBp / 100)} />
              </Field>
            </div>

            <h2 className="pt-2 font-semibold">Funeral cover</h2>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label={`Paid when a member dies (${cur.symbol})`}>
                <Input name="cover" inputMode="decimal" defaultValue={pula(r.cover)} />
              </Field>
              <Field label={`Paid for a dependant (${cur.symbol})`}>
                <Input name="dependent_cover" inputMode="decimal" defaultValue={pula(r.dependentCover)} />
              </Field>
              <Field label="Waiting period (months)" hint="New members and dependants are covered after this.">
                <Input name="waiting_months" type="number" min={0} max={24} defaultValue={r.waitingMonths} />
              </Field>
              <Field label="Cover stops after (months behind)" hint="Members further behind than this aren't covered until they catch up.">
                <Input name="arrears_allowed" type="number" min={0} max={24} defaultValue={r.arrearsAllowed} />
              </Field>
            </div>
          </ActionForm>
        </Card>
      </div>
    </>
  );
}
