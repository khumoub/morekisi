/**
 * Job cards on WhatsApp, for the customer:
 *   - "my jobs", "is my car ready?", "job status" → where each open job is
 *   - a quote arrives with ✅ Approve / ❌ Decline; replying YES or NO works too (that's how a
 *     customer answers a quote that came as a template, outside the 24-hour window)
 * The staff side (intake, parts and labour, marking ready, collection) is in the dashboard.
 */
import { curOf } from "@/lib/engine/currency";
import { alertMessage } from "@/lib/engine/alerts";
import { formatMoney } from "@/lib/money";
import { JOB, JOB_STATUS_LABEL, jobSummary, jobTitle } from "@/lib/jobs/notify";
import type { Context, Customer, JobInfo } from "@/lib/engine/types";

/** Tells the owners/managers and the person doing the job. */
async function alertJobStaff(ctx: Context, j: JobInfo, text: string) {
  const staff = await ctx.repo.staffToAlert(ctx.business.id, ["owner", "manager", "staff"]);
  for (const s of staff) {
    if (s.role === "owner" || s.role === "manager" || s.userId === j.staffId) {
      await ctx.sendTo(s.waId, alertMessage(s, ctx.now, ctx.business.name, text));
    }
  }
}

export async function showMyJobs(ctx: Context, customer: Customer, jobs?: JobInfo[]): Promise<void> {
  const list = jobs ?? (await ctx.repo.customerJobs(customer.id));
  if (list.length === 0) {
    await ctx.reply({ type: "text", text: "You have no jobs with us at the moment." });
    return;
  }
  const quoted = list.filter((j) => j.status === "quoted");
  if (list.length === 1 || quoted.length === 1) {
    // One job (or one waiting for an answer): show it with the buttons it needs
    const j = quoted[0] ?? list[0];
    const others = list.filter((x) => x.id !== j.id).map((x) => `🔧 ${jobTitle(x)}: ${JOB_STATUS_LABEL[x.status]}`);
    const body = [jobSummary(j, curOf(ctx)), ...(others.length ? ["", ...others] : [])].join("\n");
    if (j.status === "quoted") {
      await ctx.reply({ type: "buttons", body: `${body}\n\nShall we go ahead?`, buttons: [{ id: JOB.approve(j.id), title: "✅ Approve" }, { id: JOB.decline(j.id), title: "❌ Decline" }] });
    } else {
      await ctx.reply({ type: "text", text: body });
    }
    return;
  }
  await ctx.reply({ type: "text", text: `Your jobs with us:\n\n${list.map((j) => `🔧 *${jobTitle(j)}*\n${JOB_STATUS_LABEL[j.status]}`).join("\n\n")}` });
}

async function answerQuote(ctx: Context, j: JobInfo, approve: boolean) {
  let updated: JobInfo;
  try {
    updated = await ctx.repo.respondJobQuote(j.id, approve);
  } catch {
    await ctx.reply({ type: "text", text: `That quote has already been answered. Type *my jobs* to see where job ${j.jobNo} is.` });
    return;
  }
  await ctx.reply({
    type: "text",
    text: approve
      ? `👍 Thank you! We'll go ahead with your ${updated.item} (job ${updated.jobNo}) and let you know when it's ready.`
      : `OK, we won't do the work on your ${updated.item} (job ${updated.jobNo}). Please come and collect it when it suits you.`,
  });
  await alertJobStaff(
    ctx,
    updated,
    approve
      ? `👍 *Quote approved*: ${updated.jobNo}, ${updated.customerName}, ${updated.item} (${formatMoney(updated.total, curOf(ctx))}). You can start the work.`
      : `❌ *Quote declined*: ${updated.jobNo}, ${updated.customerName}, ${updated.item}. The item is waiting to be collected.`,
  );
}

/** Handles a job button; false when the id isn't a job one. */
export async function handleJobTap(ctx: Context, customer: Customer, id: string): Promise<boolean> {
  if (!id.startsWith("job:")) return false;
  const [, action, arg] = id.split(":");
  if (action === "mine") {
    await showMyJobs(ctx, customer);
    return true;
  }
  const j = arg ? await ctx.repo.jobById(ctx.business.id, arg) : null;
  if (!j || j.customerId !== customer.id) {
    await ctx.reply({ type: "text", text: "Sorry, I couldn't find that job. Type *my jobs* to see your jobs." });
    return true;
  }
  if (action === "ok" || action === "no") {
    if (j.status !== "quoted") {
      await ctx.reply({ type: "text", text: `That quote has already been answered.\n\n${jobSummary(j, curOf(ctx))}` });
      return true;
    }
    await answerQuote(ctx, j, action === "ok");
    return true;
  }
  await showMyJobs(ctx, customer, [j]);
  return true;
}

const YES = /^(yes|yebo|ee|ok|okay|approve[d]?|go ahead|proceed|do it)\b/;
const NO = /^(no|nope|nyaa|decline[d]?|don'?t|do not|cancel)\b/;
const STATUS = /\b(my|our)\s+(jobs?|repairs?)\b|\bjob\s*(status|card)\b|\bjc-?\d+|\b(is|are)\s+(my|it|they|the)\b.*\b(ready|done|finished|fixed|repaired)\b|\b(repair|job)\b.*\b(ready|done|finished|status)\b/;

/** Typed messages about jobs; false when it isn't one (or the customer has no jobs it could be about). */
export async function handleJobText(ctx: Context, customer: Customer, text: string): Promise<boolean> {
  const t = text.trim().toLowerCase();
  const yes = YES.test(t);
  const no = !yes && NO.test(t);
  const status = STATUS.test(t);
  if (!yes && !no && !status) return false;
  const jobs = await ctx.repo.customerJobs(customer.id);
  if (yes || no) {
    // A bare YES/NO answers the quote that's waiting, if there's exactly one
    const quoted = jobs.filter((j) => j.status === "quoted");
    if (quoted.length === 1 && t.split(/\s+/).length <= 4) {
      await answerQuote(ctx, quoted[0], yes);
      return true;
    }
    if (quoted.length > 1) {
      await showMyJobs(ctx, customer, quoted.slice(0, 1));
      return true;
    }
    return false;
  }
  if (jobs.length === 0 && !/\b(my|our)\s+(jobs?|repairs?)\b|\bjob\s*(status|card)\b/.test(t)) return false;
  await showMyJobs(ctx, customer, jobs);
  return true;
}
