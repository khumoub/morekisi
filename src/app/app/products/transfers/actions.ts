"use server";
import { redirect } from "next/navigation";
import { requireRole } from "@/lib/auth/session";
import { adminClient } from "@/lib/db/server";
import type { ActionResult } from "@/components/action-form";

export async function createTransfer(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  const { current } = await requireRole("manager");
  const from = String(form.get("from") ?? "");
  const to = String(form.get("to") ?? "");
  if (!from || !to || from === to) return { error: "Choose two different branches." };
  const items: { product_id: string; qty: number }[] = [];
  for (const id of form.getAll("product_id").map(String)) {
    const raw = String(form.get(`qty_${id}`) ?? "").trim();
    if (!raw) continue;
    const qty = Number(raw);
    if (!Number.isFinite(qty) || qty <= 0) return { error: "Quantities must be more than 0." };
    items.push({ product_id: id, qty });
  }
  if (items.length === 0) return { error: "Enter a quantity for at least one product." };
  const { data, error } = await adminClient().rpc("transfer_stock", { p_business: current.businessId, p_user: current.userId, p_from: from, p_to: to, p_items: items, p_notes: String(form.get("notes") ?? "").trim() || null });
  if (error) return { error: error.message.replace(/^only/, "Only") };
  redirect(`/app/products/transfers?done=${encodeURIComponent(`${(data as { transfer_no: string }).transfer_no} done.`)}`);
}
