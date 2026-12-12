"use client";
import { useActionState, useState, type ReactNode } from "react";
import { useFormStatus } from "react-dom";
import { Button, Notice } from "@/components/ui";
import type { SecretResult } from "./actions";

function Submit({ label, variant }: { label: string; variant: "primary" | "secondary" }) {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" variant={variant} disabled={pending}>
      {pending ? "Working…" : label}
    </Button>
  );
}

/** Like ActionForm, but shows a key or secret returned by the action once, with a copy button. */
export function SecretForm({
  action,
  submitLabel,
  variant = "primary",
  children,
  className = "space-y-4",
}: {
  action: (prev: SecretResult, form: FormData) => Promise<SecretResult>;
  submitLabel: string;
  variant?: "primary" | "secondary";
  children?: ReactNode;
  className?: string;
}) {
  const [state, formAction] = useActionState(action, undefined);
  const [copied, setCopied] = useState(false);
  return (
    <form action={formAction} className={className}>
      {children}
      {state?.error && <Notice tone="error">{state.error}</Notice>}
      {state?.success && <Notice tone="success">{state.success}</Notice>}
      {state?.secret && (
        <div className="flex flex-wrap items-center gap-2 rounded-lg bg-neutral-100 p-3 dark:bg-neutral-800">
          <code className="min-w-0 flex-1 break-all text-sm" data-secret>
            {state.secret}
          </code>
          <Button
            type="button"
            variant="secondary"
            onClick={() => {
              navigator.clipboard?.writeText(state.secret!).then(() => setCopied(true));
            }}
          >
            {copied ? "Copied" : "Copy"}
          </Button>
        </div>
      )}
      <Submit label={submitLabel} variant={variant} />
    </form>
  );
}

/** A section that opens and closes; it stays as the person left it when the page refreshes after an action (so a new secret stays visible). */
export function Disclosure({ title, initiallyOpen, children }: { title: string; initiallyOpen: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(initiallyOpen);
  return (
    <div className="rounded-lg border border-neutral-200 p-3 dark:border-neutral-800">
      <button type="button" className="text-sm font-medium" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? "▾" : "▸"} {title}
      </button>
      <div hidden={!open}>{children}</div>
    </div>
  );
}
