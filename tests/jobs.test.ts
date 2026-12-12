import { describe, expect, it } from "vitest";
import { jobNotice, jobNoticeText, jobQuoteText } from "@/lib/jobs/notify";
import type { JobInfo } from "@/lib/engine/types";
import { CUSTOMER, OWNER, STAFF, fakeShop } from "./fake-shop";

const NOW = new Date("2026-12-14T08:00:00Z");

function job(over: Partial<JobInfo> = {}): JobInfo {
  return {
    id: "j1",
    jobNo: "JC-00001",
    status: "quoted",
    item: "Toyota Corolla",
    itemRef: "B 123 ABC",
    problem: "Squeaks when braking",
    promisedOn: null,
    staffId: "u1",
    staffName: "Kago",
    customerId: `wc-${CUSTOMER}`,
    customerName: "Lesego Dube",
    customerWaId: CUSTOMER,
    lines: [
      { kind: "part", description: "Brake pads", qty: 2, unitPrice: 45000 },
      { kind: "labour", description: "Fit front pads", qty: 1, unitPrice: 30000 },
    ],
    total: 120000,
    paid: 0,
    createdAt: "2026-12-14T07:00:00Z",
    ...over,
  };
}

describe("job card messages", () => {
  it("the quote lists the parts and labour with Approve / Decline inside the 24-hour window", () => {
    const m = jobNotice("quote", job(), "Bra Joe Motors", "2026-12-14T07:30:00Z", NOW);
    expect(m?.type).toBe("buttons");
    if (m?.type !== "buttons") return;
    expect(m.body).toContain("Hello Lesego, here's the quote for your Toyota Corolla (B 123 ABC), job JC-00001");
    expect(m.body).toContain("• Brake pads × 2: P900.00");
    expect(m.body).toContain("• Fit front pads: P300.00");
    expect(m.body).toContain("*Total: P1,200.00*");
    expect(m.buttons.map((b) => b.id)).toEqual(["job:ok:j1", "job:no:j1"]);
  });

  it("outside the window it uses the utility template (reply YES/NO), or isn't sent", () => {
    const m = jobNotice("quote", job(), "Bra Joe Motors", null, NOW, { template: "job_update" });
    expect(m).toMatchObject({ type: "template", name: "job_update", category: "utility" });
    if (m?.type !== "template") return;
    expect(m.components?.[0].parameters.map((p) => p.text)).toEqual([
      "Lesego",
      "Bra Joe Motors",
      "the quote for your Toyota Corolla (B 123 ABC), job JC-00001 is P1,200.00. Reply YES to go ahead or NO if you don't want the work done.",
    ]);
    expect(jobNotice("quote", job(), "Bra Joe Motors", null, NOW)).toBeNull();
  });

  it("ready: what's left to pay and the pay link", () => {
    const m = jobNotice("ready", job({ status: "ready", paid: 20000 }), "Bra Joe Motors", "2026-12-14T07:30:00Z", NOW, { payUrl: "https://pay.test/x" });
    expect(m?.type === "text" && m.text).toContain("is ready for collection ✅");
    expect(m?.type === "text" && m.text).toContain("To pay: *P1,000.00*\nPay online now: https://pay.test/x");
    expect(jobNoticeText("ready", job({ paid: 120000 }))).toContain("It's paid.");
    expect(jobQuoteText(job({ paid: 20000 }))).toContain("(paid P200.00)");
  });
});

describe("job cards on WhatsApp", () => {
  const garage = (over: Partial<JobInfo> = {}) => {
    const shop = fakeShop({ businessType: "both", now: NOW, payments: true });
    shop.jobs.push(job(over));
    return shop;
  };

  it("Approve on the quote: the job is approved and the owner and mechanic are told", async () => {
    const shop = garage();
    await shop.tap(CUSTOMER, "job:ok:j1");
    expect(shop.jobs[0].status).toBe("approved");
    expect(shop.sentTo(CUSTOMER).at(-1)).toContain("We'll go ahead with your Toyota Corolla (job JC-00001)");
    expect(shop.sentTo(OWNER).at(-1)).toContain("👍 *Quote approved*: JC-00001, Lesego Dube, Toyota Corolla (P1,200.00)");
    expect(shop.sentTo(STAFF).at(-1)).toContain("Quote approved");

    await shop.tap(CUSTOMER, "job:no:j1");
    expect(shop.jobs[0].status).toBe("approved");
    expect(shop.lastText()).toContain("already been answered");
  });

  it("a typed YES or NO answers the quote that's waiting", async () => {
    const shop = garage();
    await shop.say(CUSTOMER, "No thanks");
    expect(shop.jobs[0].status).toBe("declined");
    expect(shop.sentTo(CUSTOMER).at(-1)).toContain("we won't do the work");
    expect(shop.sentTo(OWNER).at(-1)).toContain("❌ *Quote declined*");
  });

  it("“is my car ready?” shows where the job is", async () => {
    const shop = garage({ status: "in_progress" });
    await shop.say(CUSTOMER, "Is my car ready?");
    expect(shop.lastText()).toContain("🔧 *Toyota Corolla (B 123 ABC) · JC-00001*");
    expect(shop.lastText()).toContain("Being worked on");
    // Not a quote waiting, so "yes" goes to the normal conversation
    await shop.say(CUSTOMER, "yes");
    expect(shop.jobs[0].status).toBe("in_progress");
  });

  it("customers can't answer someone else's quote", async () => {
    const shop = garage({ customerId: "c-other" });
    await shop.tap(CUSTOMER, "job:ok:j1");
    expect(shop.jobs[0].status).toBe("quoted");
    expect(shop.lastText()).toContain("couldn't find that job");
  });

  it("retail shops don't treat YES as a quote answer", async () => {
    const shop = fakeShop({ now: NOW });
    shop.jobs.push(job());
    await shop.say(CUSTOMER, "yes");
    expect(shop.jobs[0].status).toBe("quoted");
  });
});
