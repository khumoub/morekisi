import { describe, expect, it } from "vitest";
import { parseSocialWebhook, socialAddress, socialReplyWindow, socialSendBody } from "@/lib/social/meta";

const messenger = (messaging: unknown[]) => ({ object: "page", entry: [{ id: "111111", time: 1765100000000, messaging }] });

describe("Messenger and Instagram webhooks", () => {
  it("reads a customer's Messenger text", () => {
    const [e] = parseSocialWebhook(
      messenger([{ sender: { id: "5550001" }, recipient: { id: "111111" }, timestamp: 1765100000000, message: { mid: "m_1", text: "Do you have cement?" } }]),
    );
    expect(e).toMatchObject({ platform: "messenger", accountId: "111111", person: "5550001", mid: "m_1", direction: "in", text: "Do you have cement?" });
    expect(e.at.getTime()).toBe(1765100000000);
  });

  it("an echo is the shop's own message, to the customer", () => {
    const [e] = parseSocialWebhook(
      messenger([{ sender: { id: "111111" }, recipient: { id: "5550001" }, timestamp: 1, message: { mid: "m_2", text: "Yes, P95", is_echo: true } }]),
    );
    expect(e).toMatchObject({ person: "5550001", direction: "out", text: "Yes, P95" });
  });

  it("Instagram photos, story replies and buttons become readable text", () => {
    const events = parseSocialWebhook({
      object: "instagram",
      entry: [
        {
          id: "222222",
          messaging: [
            { sender: { id: "77" }, recipient: { id: "222222" }, timestamp: 1, message: { mid: "ig_1", attachments: [{ type: "image", payload: { url: "https://cdn.example/x.jpg" } }] } },
            { sender: { id: "77" }, recipient: { id: "222222" }, timestamp: 2, message: { mid: "ig_2", text: "how much?", reply_to: { story: { id: "s1", url: "u" } } } },
            { sender: { id: "77" }, recipient: { id: "222222" }, timestamp: 3, postback: { mid: "ig_3", title: "See prices", payload: "PRICES" } },
          ],
        },
      ],
    });
    expect(events.map((e) => [e.platform, e.text])).toEqual([
      ["instagram", "📷 Photo: https://cdn.example/x.jpg"],
      ["instagram", "↩️ Replied to your story:\nhow much?"],
      ["instagram", "🔘 See prices"],
    ]);
  });

  it("ignores reads, deliveries, reactions, deleted messages and other webhooks", () => {
    expect(
      parseSocialWebhook(
        messenger([
          { sender: { id: "1" }, recipient: { id: "111111" }, read: { watermark: 1 } },
          { sender: { id: "1" }, recipient: { id: "111111" }, delivery: { mids: ["x"] } },
          { sender: { id: "1" }, recipient: { id: "111111" }, reaction: { mid: "x", reaction: "love" } },
          { sender: { id: "1" }, recipient: { id: "111111" }, message: { mid: "d", is_deleted: true } },
        ]),
      ),
    ).toEqual([]);
    expect(parseSocialWebhook({ object: "whatsapp_business_account", entry: [] })).toEqual([]);
    expect(parseSocialWebhook(null)).toEqual([]);
  });
});

describe("replying on Messenger and Instagram", () => {
  const now = new Date("2026-12-07T12:00:00Z");
  it("24 hours normally, 7 days for a person with Meta's Human Agent approval", () => {
    expect(socialReplyWindow("2026-12-07T01:00:00Z", now, false)).toBe("open");
    expect(socialReplyWindow("2026-12-05T12:00:00Z", now, false)).toBe("closed");
    expect(socialReplyWindow("2026-12-05T12:00:00Z", now, true)).toBe("human_agent");
    expect(socialReplyWindow("2026-11-29T12:00:00Z", now, true)).toBe("closed");
    expect(socialReplyWindow(null, now, true)).toBe("closed");
  });

  it("tags replies after 24 hours", () => {
    expect(socialSendBody("5550001", "hi", "open")).toEqual({ recipient: { id: "5550001" }, message: { text: "hi" }, messaging_type: "RESPONSE" });
    expect(socialSendBody("5550001", "hi", "human_agent")).toMatchObject({ messaging_type: "MESSAGE_TAG", tag: "HUMAN_AGENT" });
  });

  it("conversation addresses never look like WhatsApp numbers", () => {
    expect(socialAddress("fb:5550001")).toEqual({ platform: "messenger", person: "5550001" });
    expect(socialAddress("ig:77")).toEqual({ platform: "instagram", person: "77" });
    expect(socialAddress("26771234567")).toBeNull();
  });
});
