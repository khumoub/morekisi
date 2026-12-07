"use server";
import { stockAlertsAfterResponse } from "@/lib/crm/stock-alerts";
import { redirect } from "next/navigation";
import { requireRole } from "@/lib/auth/session";
import { adminClient } from "@/lib/db/server";
import type { ActionResult } from "@/components/action-form";

export async function submitCount(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  const { current } = await requireRole("manager");
  const items: { product_id: string; counted: number }[] = [];
  for (const id of form.getAll("product_id").map(String)) {
    const raw = String(form.get(`count_${id}`) ?? "").trim();
    if (raw === "") continue; // not counted
    const counted = Number(raw);
    if (!Number.isFinite(counted) || counted < 0) return { error: "Counts must be numbers, 0 or more." };
    items.push({ product_id: id, counted });
  }
  if (items.length === 0) return { error: "Enter at least one count (leave products you didn't count empty)." };
  const { data, error } = await adminClient().rpc("apply_stock_count", {
    p_business: current.businessId,
    p_user: current.userId,
    p_items: items,
    p_channel: "dashboard",
    p_branch: String(form.get("branch_id") ?? "") || null,
  });
  if (error) return { error: error.message };
  stockAlertsAfterResponse(current.businessId);
  redirect(`/app/products/count?done=${encodeURIComponent((data as { id: string }).id)}`);
}
