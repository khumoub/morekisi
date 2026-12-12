"use client";
import { useEffect, useState } from "react";
import { Button } from "./ui";

/**
 * "Put Morekisi on your home screen". Android Chrome (and desktop Chrome/Edge) offer a real install
 * prompt; iPhones need Share → Add to Home Screen; other Android browsers have it in their menu.
 * Hidden once installed, when opened from the home screen, or for two weeks after "Not now".
 */

interface InstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

type Mode = "hidden" | "prompt" | "ios" | "android" | "desktop" | "installed";

const DISMISSED = "morekisi-install-dismissed";
const TWO_WEEKS = 14 * 86_400_000;

function dismissedRecently(): boolean {
  try {
    const at = Number(localStorage.getItem(DISMISSED));
    return Number.isFinite(at) && at > 0 && Date.now() - at < TWO_WEEKS;
  } catch {
    return false;
  }
}

/** Which instructions fit this browser, from its user agent. Exported for tests. */
export function installMode(ua: string, touchPoints: number, standalone: boolean): Exclude<Mode, "prompt" | "installed"> {
  if (standalone) return "hidden";
  if (/iphone|ipad|ipod/i.test(ua) || (/macintosh/i.test(ua) && touchPoints > 1)) return "ios";
  if (/android/i.test(ua)) return "android";
  return "desktop";
}

/** `always`: on the welcome page, show instructions everywhere and no "Not now" (the page has its own heading). */
export function InstallApp({ appUrl, always = false }: { appUrl: string; always?: boolean }) {
  const [mode, setMode] = useState<Mode>("hidden");
  const [prompt, setPrompt] = useState<InstallPromptEvent | null>(null);

  useEffect(() => {
    const standalone = window.matchMedia("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone === true;
    const base = installMode(navigator.userAgent, navigator.maxTouchPoints ?? 0, standalone);
    if (base === "hidden" || (!always && dismissedRecently())) return;
    // On a computer the home-page card only appears when the browser offers a real install
    if (base !== "desktop" || always) setMode(base);
    const onPrompt = (e: Event) => {
      e.preventDefault(); // we show our own button
      setPrompt(e as InstallPromptEvent);
      setMode("prompt");
    };
    const onInstalled = () => setMode("installed");
    window.addEventListener("beforeinstallprompt", onPrompt);
    window.addEventListener("appinstalled", onInstalled);
    return () => {
      window.removeEventListener("beforeinstallprompt", onPrompt);
      window.removeEventListener("appinstalled", onInstalled);
    };
  }, [always]);

  if (mode === "hidden") return null;
  if (mode === "installed") {
    return (
      <p className="rounded-xl bg-emerald-50 p-4 text-sm text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300">
        ✅ Morekisi is on your home screen. Open it from there next time.
      </p>
    );
  }

  const notNow = () => {
    try {
      localStorage.setItem(DISMISSED, String(Date.now()));
    } catch {
      /* private browsing: it just shows again next time */
    }
    setMode("hidden");
  };

  return (
    <div className="rounded-xl border border-emerald-200 bg-emerald-50/60 p-4 dark:border-emerald-900 dark:bg-emerald-950/40" data-install={mode}>
      {!always && <p className="mb-1 font-semibold">📲 Put Morekisi on your phone</p>}
      <p className="text-sm text-neutral-600 dark:text-neutral-400">
        It opens like an app, full screen, straight from your home screen. The till keeps working when the signal drops.
      </p>
      {mode === "prompt" && (
        <div className="mt-3 flex gap-2">
          <Button
            onClick={async () => {
              if (!prompt) return;
              await prompt.prompt();
              const { outcome } = await prompt.userChoice;
              setPrompt(null);
              setMode(outcome === "accepted" ? "installed" : "android");
            }}
          >
            Install Morekisi
          </Button>
          {!always && (
            <Button variant="secondary" onClick={notNow}>
              Not now
            </Button>
          )}
        </div>
      )}
      {mode !== "prompt" && (
        <>
          <ol className="mt-3 list-decimal space-y-1 pl-5 text-sm">
            {mode === "ios" && (
              <>
                <li>
                  Open this page in <strong>Safari</strong>.
                </li>
                <li>
                  Tap the <strong>Share</strong> button (the square with an arrow ⬆️).
                </li>
                <li>
                  Choose <strong>Add to Home Screen</strong>, then <strong>Add</strong>.
                </li>
              </>
            )}
            {mode === "android" && (
              <>
                <li>
                  Open this page in <strong>Chrome</strong>.
                </li>
                <li>
                  Tap the menu <strong>⋮</strong> at the top right.
                </li>
                <li>
                  Choose <strong>Install app</strong> or <strong>Add to Home screen</strong>.
                </li>
              </>
            )}
            {mode === "desktop" && (
              <>
                <li>
                  On your phone, open <strong className="break-all">{appUrl}</strong> and sign in with your number.
                </li>
                <li>
                  iPhone: Safari → Share ⬆️ → <strong>Add to Home Screen</strong>. Android: Chrome → menu ⋮ → <strong>Install app</strong>.
                </li>
              </>
            )}
          </ol>
          {!always && (
            <button type="button" className="mt-3 text-sm underline" onClick={notNow}>
              Not now
            </button>
          )}
        </>
      )}
    </div>
  );
}
