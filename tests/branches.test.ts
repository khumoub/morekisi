import { describe, expect, it } from "vitest";
import { parseCommand } from "@/lib/office";
import { fakeShop, OWNER, STAFF } from "./fake-shop";

const TWO = [
  { id: "br1", name: "Main shop", isMain: true },
  { id: "br2", name: "Tlokweng", isMain: false },
];

describe("branches and transfers", () => {
  it("parses transfer commands", () => {
    expect(parseCommand("send 20 cement 42.5 to tlokweng branch")).toMatchObject({ intent: "transfer_stock", branch: "tlokweng", items: [{ product: "cement 42.5", qty: 20 }] });
    expect(parseCommand("move rebar y12 5 and 10 cement 32.5 to the main shop")).toMatchObject({ intent: "transfer_stock", branch: "main" });
  });

  it("owner transfers: summary with branch stock → confirm → done", async () => {
    const shop = fakeShop({ branches: TWO });
    await shop.say(OWNER, "send 20 cement 42.5 to tlokweng");
    const text = shop.lastText();
    expect(text).toContain("🚚 *Transfer: Main shop → Tlokweng*");
    expect(text).toContain("20 bag Cement 42.5N 50kg _(Main shop has 54)_");
    await shop.tap(OWNER, "pa:yes");
    expect(shop.transfers[0]).toMatchObject({ transferNo: "TR-00001", from: "br1", to: "br2", approvedBy: null, items: [{ productId: "p1", qty: 20 }] });
    expect(shop.lastText()).toContain("✅ Transfer *TR-00001* done: Main shop → Tlokweng");

    await shop.say(OWNER, "stock cement 42.5");
    expect(shop.lastText()).toContain("Main shop 34 · Tlokweng 20");
  });

  it("refuses more than the branch has, unknown branches, and single-branch shops", async () => {
    const shop = fakeShop({ branches: TWO });
    await shop.say(OWNER, "send 99 cement 42.5 to tlokweng");
    expect(shop.lastText()).toContain("*Main shop* only has 54 bag of *Cement 42.5N 50kg*");
    await shop.say(OWNER, "send 2 cement 42.5 to gabane");
    expect(shop.lastText()).toContain("couldn't tell which branch *gabane* is");
    await shop.say(OWNER, "send 2 cement 42.5 to main");
    expect(shop.lastText()).toContain("You're at *Main shop* already");
    const one = fakeShop();
    await one.say(OWNER, "send 2 cement 42.5 to tlokweng");
    expect(one.lastText()).toContain("Your shop has one branch");
  });

  it("staff transfers need approval; counts compare with the staff member's branch", async () => {
    const shop = fakeShop({ branches: TWO, staffBranches: { u1: "br2" } });
    await shop.say(OWNER, "send 10 cement 42.5 to tlokweng");
    await shop.tap(OWNER, "pa:yes");
    await shop.say(STAFF, "send 4 cement 42.5 to main");
    expect(shop.lastText()).toContain("Transfer: Tlokweng → Main shop");
    expect(shop.lastText()).toContain("Needs the owner's approval: stock transfer by staff");
    await shop.tap(STAFF, "pa:yes");
    await shop.tap(OWNER, `appr:yes:${shop.approvals[0].id}`);
    expect(shop.transfers[1]).toMatchObject({ from: "br2", to: "br1", approvedBy: "u2" });

    await shop.say(STAFF, "count cement 42.5 6");
    expect(shop.lastText()).toContain("📋 *Stock count: Tlokweng*");
    expect(shop.lastText()).toContain("counted 6, system 6 ✅");
  });
});
