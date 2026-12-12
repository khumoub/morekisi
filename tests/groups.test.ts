import { describe, expect, it } from "vitest";
import { balanceText, cashInHand, claimWarnings, loanTotal, nextInLine, nextDueDate, reminderDue, shareOut, type GroupRules, type MemberPosition } from "@/lib/groups/ledger";
import { groupReminder } from "@/lib/groups/notify";
import { rateFor } from "@/lib/groups/rows";
import { matchTarget } from "@/lib/payments/proof-match";
import { proofReceivedText } from "@/lib/payments/proof-messages";
import type { GroupMemberView } from "@/lib/engine/types";
import { CUSTOMER, fakeShop } from "./fake-shop";

const RULES: GroupRules = {
  kind: "both",
  contribution: 10000,
  dueDay: 5,
  joiningFee: 5000,
  model: "accumulating",
  interestBp: 2000,
  cover: 500000,
  dependentCover: 300000,
  waitingMonths: 3,
  arrearsAllowed: 2,
  cycleStart: null,
};

function position(over: Partial<MemberPosition> = {}): MemberPosition {
  return {
    memberId: "m1",
    customerId: `wc-${CUSTOMER}`,
    name: "Lesego Dube",
    phone: "+26772000002",
    waId: CUSTOMER,
    memberNo: "MB-00001",
    status: "active",
    joinedOn: "2026-06-01",
    rotationOrder: 1,
    monthsDue: 7,
    dues: 70000,
    contributed: 50000,
    arrears: 20000,
    monthsBehind: 2,
    monthly: 10000,
    cycleSaved: 50000,
    loanOwed: 0,
    coveredFrom: "2026-09-01",
    covered: true,
    ...over,
  };
}

describe("group rules", () => {
  it("shares out in proportion to savings, to the thebe", () => {
    const out = shareOut(
      [
        { memberId: "a", saved: 120000 },
        { memberId: "b", saved: 60000 },
        { memberId: "c", saved: 20000 },
        { memberId: "d", saved: 0 },
      ],
      250001,
    );
    expect(out.map((s) => s.share)).toEqual([150001, 75000, 25000, 0]);
    expect(out.reduce((t, s) => t + s.share, 0)).toBe(250001);
    expect(shareOut([{ memberId: "a", saved: 0 }], 1000)[0].share).toBe(0);
  });

  it("the next payout goes to whoever has had the fewest, in the agreed order", () => {
    const members = [
      { memberId: "a", rotationOrder: 1, status: "active" as const },
      { memberId: "b", rotationOrder: 2, status: "active" as const },
      { memberId: "c", rotationOrder: 3, status: "left" as const },
    ];
    expect(nextInLine(members, {})?.memberId).toBe("a");
    expect(nextInLine(members, { a: 1 })?.memberId).toBe("b");
    expect(nextInLine(members, { a: 1, b: 1 })?.memberId).toBe("a");
    expect(nextInLine([], {})).toBeNull();
  });

  it("loans: flat interest a month on what was borrowed; cash is money in minus money out", () => {
    expect(loanTotal(100000, 2000, 2)).toBe(140000);
    expect(loanTotal(33333, 1000, 1)).toBe(36666);
    expect(cashInHand([{ kind: "contribution", total: 50000 }, { kind: "loan_out", total: 30000 }, { kind: "loan_repayment", total: 12000 }])).toBe(32000);
  });

  it("the contribution in force is the latest change on or before the month", () => {
    const rates = [
      { from_month: "1900-01-01", amount: 10000 },
      { from_month: "2027-01-01", amount: 15000 },
    ];
    expect(rateFor(rates, "2026-12-01")).toBe(10000);
    expect(rateFor(rates, "2027-03-01")).toBe(15000);
    expect(rateFor([], "2027-03-01")).toBe(0);
  });

  it("funeral claims: warns about the waiting period, arrears and dependants taken off", () => {
    expect(claimWarnings({ rules: RULES, member: position(), diedOn: "2026-12-10" })).toEqual([]);
    expect(claimWarnings({ rules: RULES, member: position(), diedOn: "2026-07-10" })[0]).toContain("3-month waiting period: covered from Tue 1 Sept");
    expect(claimWarnings({ rules: RULES, member: position({ monthsBehind: 4, arrears: 40000 }), diedOn: "2026-12-10" })).toEqual([
      "The member is 4 months behind (P400.00); the rules allow 2.",
    ]);
    const dep = { name: "Mma Dube", addedOn: "2026-11-01", removedOn: null };
    expect(claimWarnings({ rules: RULES, member: position(), dependent: dep, diedOn: "2026-12-10" })[0]).toContain("Mma Dube was added on");
    expect(claimWarnings({ rules: RULES, member: position(), dependent: { ...dep, addedOn: "2026-01-01", removedOn: "2026-11-30" }, diedOn: "2026-12-10" })[0]).toContain(
      "taken off the member's cover",
    );
    expect(claimWarnings({ rules: { ...RULES, kind: "savings" }, member: position({ status: "left" }), diedOn: "2026-12-10" })).toEqual([
      "This group doesn't have funeral cover in its rules.",
      "The member is no longer a member.",
    ]);
  });

  it("reminders: two days before the due date, and once a month when behind", () => {
    const m = { status: "active" as const, arrears: 0, monthly: 10000, remindedMonth: null, overdueRemindedMonth: null };
    expect(reminderDue(m, "2026-12-03", 5)).toEqual({ kind: "before", month: "2026-12-01", dueOn: "2026-12-05", amount: 10000 });
    expect(reminderDue({ ...m, remindedMonth: "2026-12-01" }, "2026-12-04", 5)).toBeNull();
    // due on the 1st: the reminder goes out at the end of the month before
    expect(reminderDue(m, "2026-12-30", 1)).toMatchObject({ kind: "before", month: "2027-01-01", dueOn: "2027-01-01" });
    // paid ahead: no reminder
    expect(reminderDue({ ...m, arrears: -10000 }, "2026-12-03", 5)).toBeNull();
    expect(reminderDue({ ...m, arrears: 10000 }, "2026-12-09", 5)).toBeNull();
    expect(reminderDue({ ...m, arrears: 10000, remindedMonth: "2027-01-01" }, "2026-12-10", 5)).toEqual({ kind: "overdue", month: "2026-12-01", dueOn: "2026-12-05", amount: 10000 });
    expect(reminderDue({ ...m, arrears: 10000, overdueRemindedMonth: "2026-12-01" }, "2026-12-20", 5)).toBeNull();
    expect(reminderDue({ ...m, status: "suspended", arrears: 10000 }, "2026-12-20", 5)).toBeNull();
    expect(nextDueDate("2026-12-06", 5)).toBe("2027-01-05");
  });

  it("a reminder is a message with Pay inside the window, the template outside it, or nothing", () => {
    const now = new Date("2026-12-03T08:00:00Z");
    const r = { kind: "before" as const, dueOn: "2026-12-05", amount: 10000 };
    const inside = groupReminder(r, { name: "Lesego Dube" }, "Kopano Society", "2026-12-03T07:00:00Z", now);
    expect(inside).toMatchObject({ type: "buttons" });
    if (inside?.type === "buttons") {
      expect(inside.body).toContain("Hello Lesego, your contribution of P100.00 is due on Sat 5 Dec.");
      expect(inside.buttons[0].id).toBe("grp:pay");
    }
    const outside = groupReminder(r, { name: "Lesego Dube" }, "Kopano Society", null, now, { template: "group_reminder" });
    expect(outside).toMatchObject({ type: "template", name: "group_reminder" });
    if (outside?.type === "template") expect(outside.components?.[0].parameters.map((p) => p.text)).toEqual(["Lesego", "Kopano Society", "your contribution of P100.00 is due on Sat 5 Dec."]);
    expect(groupReminder(r, { name: "Lesego" }, "Kopano", null, now)).toBeNull();
  });

  it("the balance message shows arrears, savings, loans and cover", () => {
    const text = balanceText("Kopano Society", RULES, position({ loanOwed: 42000 }), { loans: [{ loanNo: "LN-00001", owed: 42000, dueOn: "2027-02-01" }], dependants: 2, today: "2026-12-12" });
    expect(text).toContain("Lesego Dube · member MB-00001");
    expect(text).toContain("Monthly contribution: P100.00, due on the 5th");
    expect(text).toContain("*Owed: P200.00* (2 months behind)");
    expect(text).toContain("Saved this cycle: P500.00");
    expect(text).toContain("Loan LN-00001: P420.00 to repay by Mon 1 Feb");
    expect(text).toContain("Funeral cover: active (P5,000.00; 2 dependants, P3,000.00 each)");
    expect(balanceText("K", RULES, position({ covered: false, coveredFrom: "2027-01-01" }), { loans: [], dependants: 0, today: "2026-12-12" })).toContain("Funeral cover starts on Fri 1 Jan");
  });

  it("a proof of payment matches the loan named in it, and thanks the member for their contributions", () => {
    const targets = [
      { kind: "contribution" as const, targetId: "m1", label: "contributions owed", due: 20000 },
      { kind: "group_loan" as const, targetId: "l1", label: "LN-00001 loan", due: 42000 },
    ];
    expect(matchTarget(targets, null, "loan LN1")?.targetId).toBe("l1");
    expect(matchTarget(targets, 20000, "")?.kind).toBe("contribution");
    expect(proofReceivedText({ amount: 20000, kind: "contribution", targetLabel: "contributions owed" })).toContain("of *P200.00* for your contributions.");
  });
});

describe("members on WhatsApp", () => {
  const member = (over: Partial<MemberPosition> = {}): GroupMemberView => ({
    rules: RULES,
    position: position(over),
    loans: [],
    dependants: 1,
    today: "2026-12-12",
  });

  it("someone not on the member list is offered a person, not a shop", async () => {
    const shop = fakeShop({ businessType: "group" });
    await shop.say(CUSTOMER, "hi");
    expect(shop.lastText()).toContain("We couldn't find you on the member list");
    expect(shop.lastText()).not.toContain("Browse");
  });

  it("members see their balance and get a link to pay what they owe", async () => {
    const shop = fakeShop({ businessType: "group", payments: true, paymentDetails: "Orange Money 71 234 567 (Kopano Society)" });
    shop.groupMembers.set(`wc-${CUSTOMER}`, member());
    shop.paymentTargets.set(`wc-${CUSTOMER}`, [{ kind: "contribution", targetId: "m1", label: "contributions owed", due: 20000 }]);

    await shop.say(CUSTOMER, "hello");
    const menu = shop.last();
    expect(menu.type === "buttons" && menu.buttons.map((b) => b.id)).toEqual(["grp:balance", "grp:pay", "store:human"]);

    await shop.say(CUSTOMER, "how much do I owe?");
    expect(shop.lastText()).toContain("*Owed: P200.00* (2 months behind)");

    await shop.tap(CUSTOMER, "grp:pay");
    expect(shop.lastText()).toContain("• Contributions owed: *P200.00*\n  Pay online: https://pay.test/PAY-1");
    expect(shop.lastText()).toContain("Orange Money 71 234 567 (Kopano Society)");
    expect(shop.lastText()).toContain("send a screenshot");
    expect(shop.paymentLinks[0]).toMatchObject({ kind: "contribution", targetId: "m1", amount: 20000 });

    await shop.say(CUSTOMER, "I have paid");
    expect(shop.lastText()).toContain("Please send a screenshot");
  });

  it("a screenshot from a member goes to the proof-of-payment check", async () => {
    const shop = fakeShop({ businessType: "group" });
    shop.groupMembers.set(`wc-${CUSTOMER}`, member());
    shop.paymentTargets.set(`wc-${CUSTOMER}`, [{ kind: "contribution", targetId: "m1", label: "contributions owed", due: 20000 }]);
    await shop.say(CUSTOMER, { kind: "image", mediaId: "img1", caption: "paid" });
    expect(shop.paymentProofs).toHaveLength(1);
    expect(shop.paymentProofs[0]).toMatchObject({ kind: "contribution", targetId: "m1" });
    expect(shop.sentTo(CUSTOMER).at(-1)).toContain("for your contributions");
  });
});
