"use client";
import { useEffect } from "react";

/**
 * Installs the service worker (public/sw.js) that keeps the counter working offline, and asks it
 * to save a fresh copy of the counter while there is a connection. Production builds only: in
 * development it would fight with live reload.
 */
export function ServiceWorker({ saveCounter = false }: { saveCounter?: boolean }) {
  useEffect(() => {
    if (process.env.NODE_ENV !== "production" || !("serviceWorker" in navigator)) return;
    navigator.serviceWorker
      .register("/sw.js", { scope: "/" })
      .then(() => navigator.serviceWorker.ready)
      .then((reg) => {
        if (saveCounter && navigator.onLine) reg.active?.postMessage("save-counter");
      })
      .catch((err) => console.warn("offline support unavailable", err));
  }, [saveCounter]);
  return null;
}
