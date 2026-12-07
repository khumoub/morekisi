import { describe, expect, it } from "vitest";
import { displayWaId, isPhoneWaId, parseWebhook } from "@/lib/whatsapp/inbound";
import { buildPayload } from "@/lib/whatsapp/outbound";
import { handleUserIdChange } from "@/lib/engine/handle";
import { CUSTOMER, fakeShop, STAFF } from "./fake-shop";

const hook = (value: Record<string, unknown>) => ({
  object: "whatsapp_business_account",
  entry: [{ changes: [{ field: "messages", value: { metadata: { phone_number_id: "PN1" }, ...value } }] }],
});
const text = (extra: Record<string, unknown>) => ({ id: "wamid.1", timestamp: "1765100000", type: "text", text: { body: "hi" }, ...extra });

describe("webhooks from people with WhatsApp usernames", () => {
  it("phone shared: replies go to the phone, the user id is kept", () => {
    const { messages } = parseWebhook(
      hook({
        contacts: [{ wa_id: "26772000002", user_id: "BW.1234567890", profile: { name: "Tumelo", username: "tumelo.bw" } }],
        messages: [text({ from: "26772000002", from_user_id: "BW.1234567890" })],
      }),
    );
    expect(messages[0]).toMatchObject({ from: "26772000002", phone: "26772000002", userId: "BW.1234567890", username: "tumelo.bw", profileName: "Tumelo" });
  });

  it("number hidden: no phone anywhere, replies go to the user id", () => {
    const { messages } = parseWebhook(
      hook({ contacts: [{ user_id: "BW.555", profile: { name: "Lesedi" } }], messages: [text({ from_user_id: "BW.555" })] }),
    );
    expect(messages[0]).toMatchObject({ from: "BW.555", phone: null, userId: "BW.555", profileName: "Lesedi" });
    // some payloads put the user id in `from`
    const alt = parseWebhook(hook({ contacts: [{ user_id: "BW.556" }], messages: [text({ from: "BW.556" })] }));
    expect(alt.messages[0]).toMatchObject({ from: "BW.556", phone: null, userId: "BW.556" });
  });

  it("old-style payloads keep working", () => {
    const { messages } = parseWebhook(hook({ contacts: [{ wa_id: "26772000002", profile: { name: "Tumelo" } }], messages: [text({ from: "26772000002" })] }));
    expect(messages[0]).toMatchObject({ from: "26772000002", phone: "26772000002", userId: null, profileName: "Tumelo" });
  });

  it("id changes come as system messages; statuses can name the user id", () => {
    const { messages, idChanges, statuses } = parseWebhook(
      hook({
        messages: [{ id: "wamid.s", timestamp: "1765100000", type: "system", system: { type: "user_changed_user_id", previous_user_id: "BW.old", user_id: "BW.new" } }],
        statuses: [{ id: "wamid.2", status: "delivered", recipient_user_id: "BW.new" }],
      }),
    );
    expect(messages).toHaveLength(0);
    expect(idChanges).toEqual([{ phoneNumberId: "PN1", previousUserId: "BW.old", userId: "BW.new", phone: null }]);
    expect(statuses[0]).toMatchObject({ recipient: "BW.new", status: "delivered" });
  });

  it("sends to a user id with `recipient`, to a phone with `to`", () => {
    expect(buildPayload("BW.555", { type: "text", text: "hi" })).toMatchObject({ recipient: "BW.555" });
    expect(buildPayload("BW.555", { type: "text", text: "hi" })).not.toHaveProperty("to");
    expect(buildPayload("26772000002", { type: "text", text: "hi" })).toMatchObject({ to: "26772000002" });
  });

  it("shows hidden numbers sensibly and never mistakes a user id for a phone", () => {
    expect(isPhoneWaId("26772000002")).toBe(true);
    expect(isPhoneWaId("US.13491208655302741918")).toBe(false);
    expect(displayWaId("26772000002")).toBe("+26772000002");
    expect(displayWaId("BW.555", "tumelo.bw")).toBe("@tumelo.bw");
    expect(displayWaId("BW.555")).toBe("WhatsApp user (number hidden)");
  });
});

describe("recognising staff and customers who hide their number", () => {
  it("staff are remembered by user id once seen with their phone", async () => {
    const shop = fakeShop();
    await shop.say(STAFF, "stock cement", { userId: "BW.kago" });
    await shop.say("BW.kago", "stock cement", { phone: null, userId: "BW.kago" });
    expect(shop.sent.at(-1)!.to).toBe("BW.kago");
    expect(shop.lastText()).toContain("*Cement 42.5N 50kg*: 54 bag"); // the staff stock answer
  });

  it("an unknown hidden number is a customer, even if its id contains digits", async () => {
    const shop = fakeShop();
    await shop.say("US.26771000001", "stock cement", { phone: null, userId: "US.26771000001" });
    expect(shop.lastText()).not.toContain("54 bag"); // not mistaken for staff phone +26771000001
    expect(shop.conversations.has("US.26771000001")).toBe(true);
  });

  it("staff link a hidden number with a one-time code", async () => {
    const shop = fakeShop();
    shop.linkCodes.set("482913", "+" + STAFF);
    await shop.say("BW.new", "join 111111", { phone: null, userId: "BW.new" });
    expect(shop.lastText()).toContain("didn't work");
    await shop.say("BW.new", "join 482913", { phone: null, userId: "BW.new" });
    expect(shop.lastText()).toContain("Linked! Hi Kago Sello");
    await shop.say("BW.new", "stock cement", { phone: null, userId: "BW.new" });
    expect(shop.lastText()).toContain("*Cement 42.5N 50kg*: 54 bag");
    expect(shop.linkCodes.size).toBe(0); // single use
  });

  it("stops accepting codes after 5 wrong tries from a chat", async () => {
    const shop = fakeShop();
    shop.linkCodes.set("482913", "+" + STAFF);
    for (let i = 0; i < 5; i++) await shop.say("BW.guess", `join 10000${i}`, { phone: null, userId: "BW.guess" });
    expect(shop.lastText()).toContain("Too many tries");
    await shop.say("BW.guess", "join 482913", { phone: null, userId: "BW.guess" });
    expect(shop.lastText()).toContain("didn't work"); // even the right code is refused now
    expect(shop.linkCodes.size).toBe(1);
  });

  it("a customer keeps one conversation when their number disappears", async () => {
    const shop = fakeShop();
    await shop.say(CUSTOMER, "hi", { userId: "BW.cust" });
    await shop.say("BW.cust", "hi again", { phone: null, userId: "BW.cust" });
    expect(shop.conversations.size).toBe(1);
  });

  it("staff stay recognised after WhatsApp re-issues their user id", async () => {
    const shop = fakeShop();
    await shop.say(STAFF, "stock cement", { userId: "BW.old" });
    await handleUserIdChange(shop.repo, { phoneNumberId: "SHOP_NUMBER", previousUserId: "BW.old", userId: "BW.new", phone: null });
    await shop.say("BW.new", "stock cement", { phone: null, userId: "BW.new" });
    expect(shop.lastText()).toContain("*Cement 42.5N 50kg*: 54 bag");
  });
});
