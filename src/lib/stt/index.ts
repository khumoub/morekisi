import OpenAI, { toFile } from "openai";

/**
 * Speech-to-text for WhatsApp voice notes. One interface, adapters per provider.
 *   STT_PROVIDER=openai  OPENAI_API_KEY=…  [STT_MODEL=gpt-4o-transcribe]
 * Without it, voice notes get a polite "please type" reply.
 */
export interface SpeechToText {
  readonly name: string;
  /** `hint`: words likely to be said (the shop's product names) to improve recognition. */
  transcribe(audio: Buffer, mimeType: string, hint?: string): Promise<string>;
}

export class OpenAISpeechToText implements SpeechToText {
  readonly name = "openai";
  private client: OpenAI;
  constructor(
    private model = "gpt-4o-transcribe",
    apiKey?: string,
  ) {
    this.client = new OpenAI({ apiKey, timeout: 60_000, maxRetries: 1 });
  }
  async transcribe(audio: Buffer, mimeType: string, hint?: string): Promise<string> {
    const ext = mimeType.includes("ogg") ? "ogg" : mimeType.includes("mpeg") ? "mp3" : mimeType.includes("mp4") || mimeType.includes("m4a") ? "m4a" : "ogg";
    const res = await this.client.audio.transcriptions.create({
      file: await toFile(audio, `voice.${ext}`, { type: mimeType }),
      model: this.model,
      ...(hint && { prompt: hint.slice(0, 800) }),
    });
    return res.text.trim();
  }
}

let cached: SpeechToText | null | undefined;

export function getSpeechToText(env: Record<string, string | undefined> = process.env): SpeechToText | null {
  if (cached !== undefined) return cached;
  cached = (env.STT_PROVIDER ?? "").toLowerCase() === "openai" ? new OpenAISpeechToText(env.STT_MODEL || "gpt-4o-transcribe", env.OPENAI_API_KEY) : null;
  return cached;
}
