import { ClaudeProvider } from "./claude";
import { DeepSeekProvider } from "./deepseek";
import { OpenAIProvider } from "./openai";
import type { LlmProvider } from "./provider";

export * from "./provider";

let cached: LlmProvider | null | undefined;

type Env = Record<string, string | undefined>;

function makeProvider(kind: string, model: string | undefined, env: Env, setting: string): LlmProvider | null {
  if (kind === "claude") return new ClaudeProvider(model || "claude-opus-5-5", env.ANTHROPIC_API_KEY);
  if (kind === "openai") {
    if (!model) throw new Error(`${setting}=openai needs ${setting === "AI_PROVIDER" ? "AI_MODEL" : "AI_PHOTO_MODEL"} set to the OpenAI model to use`);
    return new OpenAIProvider(model, env.OPENAI_API_KEY);
  }
  if (kind === "deepseek") return new DeepSeekProvider(model || "deepseek-chat", env.DEEPSEEK_API_KEY);
  if (kind !== "" && kind !== "none") console.error(`${setting}=${kind} is not a known AI provider (use claude, openai or deepseek)`);
  return null;
}

/**
 * Everyday text goes to the main provider; requests with a photo (receipts, payment screenshots)
 * go to the photo provider. Exported for tests.
 */
export function withPhotoProvider(main: LlmProvider, photos: LlmProvider): LlmProvider {
  return {
    name: `${main.name} (photos: ${photos.name})`,
    readsImages: true,
    json: (req) => (req.image ? photos.json(req) : main.json(req)),
    text: (req) => main.text(req),
  };
}

/**
 * The configured provider, or null when no AI is set up (the bot then falls back to simple
 * keyword commands so it still works in development and if the AI provider is down).
 *
 *   AI_PROVIDER=claude  ANTHROPIC_API_KEY=…  [AI_MODEL=claude-opus-5-5]
 *   AI_PROVIDER=openai  OPENAI_API_KEY=…     AI_MODEL=<model name>
 *   AI_PROVIDER=deepseek DEEPSEEK_API_KEY=… [AI_MODEL=deepseek-chat]
 *
 * DeepSeek can't read photos. Add a photo provider to read receipts and payment screenshots:
 *   AI_PHOTO_PROVIDER=claude|openai  [AI_PHOTO_MODEL=…]  (with that provider's key)
 */
export function getProvider(env: Env = process.env): LlmProvider | null {
  if (cached !== undefined) return cached;
  const kind = (env.AI_PROVIDER ?? (env.ANTHROPIC_API_KEY ? "claude" : env.OPENAI_API_KEY ? "openai" : env.DEEPSEEK_API_KEY ? "deepseek" : "")).toLowerCase();
  const main = makeProvider(kind, env.AI_MODEL, env, "AI_PROVIDER");

  // A mistake in the photo setting only loses photo reading; text messages keep working
  const photoKind = (env.AI_PHOTO_PROVIDER ?? "").toLowerCase();
  let photos: LlmProvider | null = null;
  try {
    photos = photoKind ? makeProvider(photoKind, env.AI_PHOTO_MODEL, env, "AI_PHOTO_PROVIDER") : null;
  } catch (err) {
    console.error((err as Error).message);
  }
  if (photos && !photos.readsImages) {
    console.error(`AI_PHOTO_PROVIDER=${photoKind} can't read photos (use claude or openai)`);
    photos = null;
  }

  cached = main && photos && !main.readsImages ? withPhotoProvider(main, photos) : main;
  return cached;
}
