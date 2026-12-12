"use client";

/** Sign out, and tell the service worker to forget the till saved on this device. */
export function SignOutForm({ action }: { action: () => Promise<void> }) {
  return (
    <form
      action={action}
      onSubmit={() => {
        try {
          navigator.serviceWorker?.controller?.postMessage("forget-pages");
        } catch {
          /* no service worker */
        }
      }}
    >
      <button className="text-neutral-500 underline">Sign out</button>
    </form>
  );
}
