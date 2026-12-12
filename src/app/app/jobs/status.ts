/** How each job status shows in the dashboard. */
export const JOB_STATUS: Record<string, { label: string; tone: "neutral" | "green" | "amber" | "red" }> = {
  received: { label: "received", tone: "neutral" },
  quoted: { label: "quote sent", tone: "amber" },
  approved: { label: "approved", tone: "green" },
  in_progress: { label: "in progress", tone: "amber" },
  ready: { label: "ready", tone: "green" },
  collected: { label: "collected", tone: "neutral" },
  declined: { label: "declined", tone: "red" },
  cancelled: { label: "cancelled", tone: "red" },
};

export const PAY_METHODS = [
  ["cash", "Cash"],
  ["card", "Card"],
  ["orange_money", "Orange Money"],
  ["myzaka", "MyZaka"],
  ["smega", "Smega"],
  ["eft", "EFT"],
  ["credit", "On account"],
] as const;
