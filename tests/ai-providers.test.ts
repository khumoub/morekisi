import { describe, expect, it, vi } from "vitest";

describe("provider selection", () => {
  async function pick(env: Record<string, string>) {
    vi.resetModules();
    const { getProvider } = await import("@/lib/ai");
    return getProvider(env)?.name ?? null;
  }
  it("picks the provider named in AI_PROVIDER", async () => {
    expect(await pick({ AI_PROVIDER: "deepseek", DEEPSEEK_API_KEY: "x" })).toBe("deepseek");
    expect(await pick({ AI_PROVIDER: "claude", ANTHROPIC_API_KEY: "x" })).toBe("claude");
    expect(await pick({ AI_PROVIDER: "openai", OPENAI_API_KEY: "x", AI_MODEL: "m" })).toBe("openai");
  });
  it("falls back to whichever key is present, or none", async () => {
    expect(await pick({ DEEPSEEK_API_KEY: "x" })).toBe("deepseek");
    expect(await pick({ AI_PROVIDER: "none" })).toBeNull();
  });
  it("requires a model name for OpenAI", async () => {
    await expect(pick({ AI_PROVIDER: "openai", OPENAI_API_KEY: "x" })).rejects.toThrow(/AI_MODEL/);
  });
});

describe("photo provider", () => {
  async function load(env: Record<string, string>) {
    vi.resetModules();
    const { getProvider } = await import("@/lib/ai");
    return getProvider(env);
  }
  it("adds photo reading to DeepSeek", async () => {
    const p = await load({ AI_PROVIDER: "deepseek", DEEPSEEK_API_KEY: "x", AI_PHOTO_PROVIDER: "claude", ANTHROPIC_API_KEY: "y" });
    expect(p?.readsImages).toBe(true);
    expect(p?.name).toBe("deepseek (photos: claude)");
  });
  it("leaves DeepSeek without photos when none is set or the setting is wrong", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await load({ AI_PROVIDER: "deepseek", DEEPSEEK_API_KEY: "x" }))?.readsImages).toBe(false);
    expect((await load({ AI_PROVIDER: "deepseek", DEEPSEEK_API_KEY: "x", AI_PHOTO_PROVIDER: "deepseek" }))?.name).toBe("deepseek");
    expect((await load({ AI_PROVIDER: "deepseek", DEEPSEEK_API_KEY: "x", AI_PHOTO_PROVIDER: "openai", OPENAI_API_KEY: "y" }))?.name).toBe("deepseek");
    expect(err).toHaveBeenCalledTimes(2);
    err.mockRestore();
  });
  it("is not needed when the main provider reads photos", async () => {
    expect((await load({ AI_PROVIDER: "claude", ANTHROPIC_API_KEY: "x", AI_PHOTO_PROVIDER: "openai", OPENAI_API_KEY: "y", AI_PHOTO_MODEL: "m" }))?.name).toBe("claude");
  });
  it("sends photos to the photo provider and everything else to the main one", async () => {
    const { withPhotoProvider } = await import("@/lib/ai");
    const calls: string[] = [];
    const fake = (name: string, readsImages: boolean) => ({
      name,
      readsImages,
      json: async () => (calls.push(`${name}.json`), {}),
      text: async () => (calls.push(`${name}.text`), ""),
    });
    const p = withPhotoProvider(fake("deepseek", false), fake("claude", true));
    const req = { instructions: "", shopContext: "", input: "", schemaName: "x", schema: {} };
    await p.json(req);
    await p.json({ ...req, image: { data: Buffer.from("x"), mimeType: "image/jpeg" } });
    await p.text({ instructions: "", input: "" });
    expect(calls).toEqual(["deepseek.json", "claude.json", "deepseek.text"]);
  });
});

describe("DeepSeek adapter", () => {
  it("sends JSON mode with the schema in the instructions, and parses the reply", async () => {
    const { DeepSeekProvider } = await import("@/lib/ai/deepseek");
    const seen: { url: string; body: Record<string, unknown> }[] = [];
    const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      seen.push({ url: String(url), body: JSON.parse(String((init as RequestInit).body)) });
      return new Response(
        JSON.stringify({ id: "1", object: "chat.completion", created: 0, model: "deepseek-chat", choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: '{"intent":"help"}' } }] }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });
    const p = new DeepSeekProvider("deepseek-chat", "test-key", { baseURL: "http://deepseek.test", fetch: fetchMock as typeof fetch });
    const out = await p.json({ instructions: "INSTR", shopContext: "SHOP", input: "hi", schemaName: "x", schema: { type: "object" } });
    expect(out).toEqual({ intent: "help" });
    expect(seen[0].url).toBe("http://deepseek.test/chat/completions");
    expect(seen[0].body.response_format).toEqual({ type: "json_object" });
    const system = (seen[0].body.messages as { role: string; content: string }[])[0].content;
    expect(system).toContain("INSTR");
    expect(system).toContain("SHOP");
    expect(system).toContain('{"type":"object"}');
  });

  it("reports a cut-off reply instead of using it", async () => {
    const { DeepSeekProvider } = await import("@/lib/ai/deepseek");
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ id: "1", object: "chat.completion", created: 0, model: "m", choices: [{ index: 0, finish_reason: "length", message: { role: "assistant", content: '{"inte' } }] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    const p = new DeepSeekProvider("deepseek-chat", "test-key", { baseURL: "http://deepseek.test", fetch: fetchMock as typeof fetch });
    await expect(p.json({ instructions: "", shopContext: "", input: "", schemaName: "x", schema: {} })).rejects.toThrow(/cut off/);
  });
});

describe("Claude adapter with a photo", () => {
  it("sends the receipt image before the text", async () => {
    const { ClaudeProvider } = await import("@/lib/ai/claude");
    const seen: Record<string, unknown>[] = [];
    const fetchMock = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      seen.push(JSON.parse(String((init as RequestInit).body)));
      return new Response(
        JSON.stringify({ id: "m", type: "message", role: "assistant", model: "x", stop_reason: "end_turn", content: [{ type: "text", text: '{"is_receipt":true}' }], usage: { input_tokens: 1, output_tokens: 1 } }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });
    const p = new ClaudeProvider("test-model", "test-key", { baseURL: "http://claude.test", fetch: fetchMock as typeof fetch });
    expect(p.readsImages).toBe(true);
    const out = await p.json({ instructions: "I", shopContext: "S", input: "No caption.", schemaName: "receipt", schema: { type: "object" }, image: { data: Buffer.from("jpg"), mimeType: "image/jpeg; charset=binary" } });
    expect(out).toEqual({ is_receipt: true });
    const content = (seen[0].messages as { content: { type: string; source?: { media_type: string; data: string } }[] }[])[0].content;
    expect(content[0]).toMatchObject({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: Buffer.from("jpg").toString("base64") } });
    expect(content[1]).toMatchObject({ type: "text", text: "No caption." });
  });

  it("DeepSeek says it can't read photos", async () => {
    const { DeepSeekProvider } = await import("@/lib/ai/deepseek");
    expect(new DeepSeekProvider("deepseek-chat", "k").readsImages).toBe(false);
  });
});
