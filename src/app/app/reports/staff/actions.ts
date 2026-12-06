"use server";
import { redirect } from "next/navigation";
import { requireRole } from "@/lib/auth/session";
import { adminClient } from "@/lib/db/server";

const back = (msg: string) => redirect(`/app/reports/staff?done=${encodeURIComponent(msg)}`);

export async function setCommission(form: FormData): Promise<void> {
  const { current } = await requireRole("owner");
  const pct = Number(String(form.get("pct") ?? "").replace(",", "."));
  if (!Number.isFinite(pct) || pct < 0 || pct > 50) back("⚠️ Commission must be between 0 and 50%.");
  const { data } = await adminClient()
    .from("business_users")
    .update({ commission_bp: Math.round(pct * 100) })
    .eq("id", String(form.get("id")))
    .eq("business_id", current.businessId)
    .select("name")
    .maybeSingle();
  back(data ? `${data.name}: commission set to ${pct}%.` : "⚠️ Staff member not found.");
}

export async function clockOutFor(form: FormData): Promise<void> {
  const { current } = await requireRole("manager");
  const db = adminClient();
  const { data: u } = await db.from("business_users").select("id, name").eq("id", String(form.get("id"))).eq("business_id", current.businessId).maybeSingle();
  if (!u) back("⚠️ Staff member not found.");
  const { data, error } = await db.rpc("clock_out", { p_user: u!.id, p_by: current.userId });
  if (error) back(`⚠️ ${error.message}`);
  back((data as unknown[]).length ? `${u!.name} clocked out.` : `${u!.name} wasn't clocked in.`);
}
