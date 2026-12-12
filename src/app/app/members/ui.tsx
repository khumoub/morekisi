import { Badge, Select } from "@/components/ui";
import { formatMoney } from "@/lib/money";
import { methodName, moneyMethods, type Country, type Currency } from "@/lib/countries";
import type { MemberPosition } from "@/lib/groups/ledger";

/** How money was paid: cash, the country's mobile money, card, bank transfer. */
export function MethodSelect({ country, name = "method", defaultValue = "cash" }: { country: Country; name?: string; defaultValue?: string }) {
  return (
    <Select name={name} defaultValue={defaultValue}>
      {moneyMethods(country).map((m) => (
        <option key={m} value={m}>
          {methodName(m, country)}
        </option>
      ))}
    </Select>
  );
}

/** Owed, ahead or up to date. */
export function StandingBadge({ p, cur }: { p: Pick<MemberPosition, "arrears" | "monthsBehind" | "status">; cur: Currency }) {
  if (p.status === "left") return <Badge>Left</Badge>;
  if (p.arrears > 0) return <Badge tone={p.monthsBehind > 1 ? "red" : "amber"}>Owes {formatMoney(p.arrears, cur)}</Badge>;
  if (p.arrears < 0) return <Badge tone="green">{formatMoney(-p.arrears, cur)} ahead</Badge>;
  return <Badge tone="green">Up to date</Badge>;
}

export const STATUS_LABEL: Record<string, string> = { active: "Active", suspended: "Suspended", left: "Left" };

/** "Dec 2026" */
export const monthName = (d: string) => new Date(`${d.slice(0, 7)}-01T00:00:00Z`).toLocaleDateString("en-GB", { month: "short", year: "numeric", timeZone: "UTC" });

/** "12 Dec 2026" */
export const dateLabel = (d: string) => new Date(`${d.slice(0, 10)}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
