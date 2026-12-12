import { Badge, Select } from "@/components/ui";
import { formatPula } from "@/lib/money";
import type { MemberPosition } from "@/lib/groups/ledger";

export const METHOD_OPTIONS = [
  ["cash", "Cash"],
  ["orange_money", "Orange Money"],
  ["myzaka", "MyZaka"],
  ["smega", "Smega"],
  ["eft", "Bank transfer"],
  ["card", "Card"],
] as const;

export const methodLabel = (m: string | null) => METHOD_OPTIONS.find(([v]) => v === m)?.[1] ?? "";

export function MethodSelect({ name = "method", defaultValue = "cash" }: { name?: string; defaultValue?: string }) {
  return (
    <Select name={name} defaultValue={defaultValue}>
      {METHOD_OPTIONS.map(([v, l]) => (
        <option key={v} value={v}>
          {l}
        </option>
      ))}
    </Select>
  );
}

/** Owed, ahead or up to date. */
export function StandingBadge({ p }: { p: Pick<MemberPosition, "arrears" | "monthsBehind" | "status"> }) {
  if (p.status === "left") return <Badge>Left</Badge>;
  if (p.arrears > 0) return <Badge tone={p.monthsBehind > 1 ? "red" : "amber"}>Owes {formatPula(p.arrears)}</Badge>;
  if (p.arrears < 0) return <Badge tone="green">{formatPula(-p.arrears)} ahead</Badge>;
  return <Badge tone="green">Up to date</Badge>;
}

export const STATUS_LABEL: Record<string, string> = { active: "Active", suspended: "Suspended", left: "Left" };

/** "Dec 2026" */
export const monthName = (d: string) => new Date(`${d.slice(0, 7)}-01T00:00:00Z`).toLocaleDateString("en-GB", { month: "short", year: "numeric", timeZone: "UTC" });

/** "12 Dec 2026" */
export const dateLabel = (d: string) => new Date(`${d.slice(0, 10)}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
