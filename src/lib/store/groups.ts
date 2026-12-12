/**
 * WhatsApp for savings groups and burial societies: members check where they stand, get a link or
 * the group's payment details to pay, and send a screenshot of the payment (read and confirmed like
 * any proof of payment, see ./proofs.ts). Everything else goes to a committee member.
 */
import { countryOf, curOf } from "@/lib/engine/currency";
import { walletList } from "@/lib/countries";
import { formatMoney } from "@/lib/money";
import { balanceText } from "@/lib/groups/ledger";
import { handleCustomerImage } from "./proofs";
import type { Context, Customer } from "@/lib/engine/types";

export const GRP = { balance: "grp:balance", pay: "grp:pay", human: "store:human" } as const;

async function menu(ctx: Context, customer: Customer, intro?: string): Promise<void> {
  const member = await ctx.repo.groupMember(ctx.business.id, customer.id);
  const welcome = ctx.business.welcomeMessage ?? `Welcome to *${ctx.business.name}* 👋`;
  if (!member) {
    await ctx.reply({
      type: "buttons",
      body: `${intro ? `${intro}\n\n` : ""}${welcome}\nThis number is for members. We couldn't find you on the member list: tap below and someone from the committee will help you (for example to join).`,
      buttons: [{ id: GRP.human, title: "Talk to a person" }],
    });
    return;
  }
  await ctx.reply({
    type: "buttons",
    body: `${intro ? `${intro}\n\n` : ""}${welcome}\nCheck your contributions and cover, or pay.`,
    footer: "Type “balance”, “pay”, or send a screenshot of a payment",
    buttons: [
      { id: GRP.balance, title: "💰 My balance" },
      { id: GRP.pay, title: "💳 Pay" },
      { id: GRP.human, title: "Talk to a person" },
    ],
  });
}

async function showBalance(ctx: Context, customer: Customer): Promise<void> {
  const m = await ctx.repo.groupMember(ctx.business.id, customer.id);
  if (!m) return menu(ctx, customer);
  await ctx.reply({
    type: "buttons",
    body: balanceText(ctx.business.name, m.rules, m.position, { loans: m.loans, dependants: m.dependants, today: m.today }, curOf(ctx)),
    buttons: [
      { id: GRP.pay, title: "💳 Pay" },
      { id: GRP.human, title: "Talk to a person" },
    ],
  });
}

async function showPay(ctx: Context, customer: Customer): Promise<void> {
  const m = await ctx.repo.groupMember(ctx.business.id, customer.id);
  if (!m) return menu(ctx, customer);
  const [targets, { paymentDetails }] = await Promise.all([ctx.repo.paymentTargets(customer.id), ctx.repo.proofSettings(ctx.business.id)]);
  const owed = targets.filter((t) => t.kind === "contribution" || t.kind === "group_loan");
  const lines: string[] = [];
  for (const t of owed) {
    const what = t.kind === "group_loan" ? `Loan ${t.label.split(" ")[0]}` : t.label === "next contribution" ? "Next month's contribution" : "Contributions owed";
    const url = await ctx.repo
      .createPaymentLink({ businessId: ctx.business.id, customerId: customer.id, kind: t.kind as "contribution" | "group_loan", targetId: t.targetId, amount: t.due, description: `${ctx.business.name}: ${what.toLowerCase()}` })
      .catch(() => null);
    lines.push(`• ${what}: *${formatMoney(t.due, curOf(ctx))}*${url ? `\n  Pay online: ${url}` : ""}`);
  }
  await ctx.reply({
    type: "text",
    text: [
      `💳 *Paying ${ctx.business.name}*`,
      "",
      ...(lines.length ? lines : ["You're up to date. 🎉 You can still pay ahead."]),
      ...(paymentDetails ? ["", `To pay by ${walletList(countryOf(ctx))} or the bank: ${paymentDetails}`] : []),
      "",
      "📸 After paying, send a screenshot of the payment message here and we'll record it.",
    ].join("\n"),
  });
}

export async function handleGroup(ctx: Context, customer: Customer, handover: (text: string, reason: string) => Promise<void>): Promise<void> {
  const c = ctx.message.content;
  const human = () => handover(`👤 Someone from the *${ctx.business.name}* committee will reply to you here shortly.`, "asked to talk to a person");

  if (c.kind === "button" || c.kind === "list") {
    if (c.id === GRP.balance) return showBalance(ctx, customer);
    if (c.id === GRP.pay) return showPay(ctx, customer);
    if (c.id === GRP.human) return human();
    return menu(ctx, customer);
  }
  if (c.kind === "image") return handleCustomerImage(ctx, customer, c.mediaId, c.caption?.trim() || null);
  if (c.kind !== "text") return menu(ctx, customer);

  const t = c.text.trim().toLowerCase().replace(/[?!.]+$/, "");
  if (/^(stop|unsubscribe|opt out|stop messages)$/.test(t)) {
    await ctx.repo.setOptOut(customer.id, true);
    return ctx.reply({ type: "text", text: `✅ Done. ${ctx.business.name} won't send you reminders any more. You can still message us any time. Reply *START* to get them again.` });
  }
  if (/^(start|subscribe)$/.test(t)) {
    await ctx.repo.setOptOut(customer.id, false);
    return ctx.reply({ type: "text", text: `✅ You'll get reminders from ${ctx.business.name} again. Reply *STOP* any time to stop them.` });
  }
  if (/\b(talk to|speak to|call me|agent|human|person|someone|committee|chairperson|treasurer|secretary)\b/.test(t)) return human();
  if (/\b(i(?:'ve| have)? (?:paid|sent|deposited)|paid already|proof|pop)\b/.test(t)) {
    return ctx.reply({ type: "text", text: "🙏 Thank you! Please send a screenshot of the payment message here so we can record it." });
  }
  if (/\b(balance|statement|owe|owing|arrears|my account|behind|up to date)\b/.test(t)) return showBalance(ctx, customer);
  if (/\b(pay|contribute|contribution|deposit|account number|send money)\b/.test(t)) return showPay(ctx, customer);
  if (/\b(how much|cover(?:ed)?|savings|saved|loans?)\b/.test(t)) return showBalance(ctx, customer);
  if (/^(thanks|thank you|ke a leboga|bye|ok thanks)\b/.test(t)) return ctx.reply({ type: "text", text: `You're welcome! 🙏 *${ctx.business.name}*` });
  if (/^(hi|hello|hey|dumela|menu|start|good (morning|afternoon|evening))\b/.test(t) && t.split(/\s+/).length <= 4) return menu(ctx, customer);
  return menu(ctx, customer, "Sorry, I didn't quite get that 🙏");
}
