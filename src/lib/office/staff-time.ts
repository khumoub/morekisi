import type { Interpretation } from "@/lib/ai/intent";
import type { Context } from "@/lib/engine/types";
import { PERIOD_LABEL, periodRange, type Period } from "@/lib/periods";
import { formatMoney } from "@/lib/money";
import { curOf } from "@/lib/engine/currency";

/** Clock in/out and "my sales": staff keep track of their own day on WhatsApp. */

export function timeOfDay(at: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hour12: false }).format(at);
}

export function duration(ms: number): string {
  const mins = Math.max(0, Math.round(ms / 60_000));
  return `${Math.floor(mins / 60)}h ${String(mins % 60).padStart(2, "0")}m`;
}

/** Commission is rounded to the thebe, as in the dashboard report. */
export function commission(salesExcl: number, bp: number): number {
  return Math.round((salesExcl * bp) / 10000);
}

export async function clockIn(ctx: Context): Promise<void> {
  if (ctx.party.kind !== "staff") return;
  const { timezone } = await ctx.repo.shopSettings(ctx.business.id);
  const r = await ctx.repo.clockIn(ctx.business.id, ctx.party.user.id);
  const first = ctx.party.user.name.split(" ")[0];
  await ctx.reply({
    type: "text",
    text: r.started
      ? `🕗 Clocked in at *${timeOfDay(r.at, timezone)}*. Have a good day, ${first}! Send *out* when you finish.`
      : `You're already clocked in since *${timeOfDay(r.at, timezone)}*. Send *out* when you finish.`,
  });
}

export async function clockOut(ctx: Context): Promise<void> {
  if (ctx.party.kind !== "staff") return;
  const { timezone } = await ctx.repo.shopSettings(ctx.business.id);
  const shift = await ctx.repo.clockOut(ctx.party.user.id);
  if (!shift) {
    await ctx.reply({ type: "text", text: "You weren't clocked in. Send *in* when you start work (if you forgot today, ask your manager to correct it)." });
    return;
  }
  const { from, to } = periodRange("today", ctx.now, timezone);
  const s = await ctx.repo.staffSales(ctx.business.id, ctx.party.user.id, from, to);
  const lines = [
    `👋 Clocked out at *${timeOfDay(shift.to, timezone)}*: you worked *${duration(shift.to.getTime() - shift.from.getTime())}* (since ${timeOfDay(shift.from, timezone)}).`,
  ];
  if (s.count > 0) lines.push(`Your sales today: ${formatMoney(s.total, curOf(ctx))} from ${s.count} invoice${s.count === 1 ? "" : "s"}.`);
  lines.push("Thank you, go well! 🙏");
  await ctx.reply({ type: "text", text: lines.join("\n") });
}

export async function mySales(ctx: Context, it: Interpretation): Promise<void> {
  if (ctx.party.kind !== "staff") return;
  const period: Period = it.period ?? "today";
  const { timezone } = await ctx.repo.shopSettings(ctx.business.id);
  const { from, to } = periodRange(period, ctx.now, timezone);
  const s = await ctx.repo.staffSales(ctx.business.id, ctx.party.user.id, from, to);
  const lines = [`📈 *Your sales: ${PERIOD_LABEL[period].toLowerCase()}*`, "", `${formatMoney(s.total, curOf(ctx))} from ${s.count} invoice${s.count === 1 ? "" : "s"} (${formatMoney(s.salesExcl, curOf(ctx))} excl. VAT)`];
  if (s.commissionBp > 0) lines.push(`Commission at ${s.commissionBp / 100}%: *${formatMoney(commission(s.salesExcl, s.commissionBp), curOf(ctx))}*`);
  await ctx.reply({ type: "text", text: lines.join("\n") });
}
