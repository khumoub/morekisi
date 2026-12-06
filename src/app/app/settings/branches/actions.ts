"use server";
import { redirect } from "next/navigation";
import { requireRole } from "@/lib/auth/session";
import { adminClient } from "@/lib/db/server";

const back = (msg: string) => redirect(`/app/settings/branches?done=${encodeURIComponent(msg)}`);
const str = (f: FormData, k: string) => String(f.get(k) ?? "").trim();

export async function addBranch(form: FormData): Promise<void> {
  const { current } = await requireRole("owner");
  const name = str(form, "name");
  if (name.length < 2) back("⚠️ Enter the branch's name.");
  const { error } = await adminClient().from("branches").insert({ business_id: current.businessId, name, address: str(form, "address") || null });
  back(error ? (error.message.includes("branches_unique_name") ? "⚠️ You already have a branch with that name." : `⚠️ ${error.message}`) : `${name} added.`);
}

export async function updateBranch(form: FormData): Promise<void> {
  const { current } = await requireRole("owner");
  const db = adminClient();
  const id = str(form, "id");
  const { data: b } = await db.from("branches").select("id, name, is_main, active").eq("id", id).eq("business_id", current.businessId).maybeSingle();
  if (!b) back("⚠️ Branch not found.");
  if (str(form, "action") === "toggle") {
    if (b!.is_main) back("⚠️ The main branch can't be closed.");
    await db.from("branches").update({ active: !b!.active }).eq("id", id);
    back(`${b!.name} ${b!.active ? "closed" : "reopened"}.`);
  }
  const name = str(form, "name");
  if (name.length < 2) back("⚠️ Enter a name.");
  const { error } = await db.from("branches").update({ name }).eq("id", id);
  back(error ? `⚠️ ${error.message.includes("branches_unique_name") ? "That name is taken." : error.message}` : "Branch renamed.");
}

export async function setStaffBranch(form: FormData): Promise<void> {
  const { current } = await requireRole("owner");
  const db = adminClient();
  const branch = str(form, "branch_id") || null;
  if (branch) {
    const { data } = await db.from("branches").select("id").eq("id", branch).eq("business_id", current.businessId).maybeSingle();
    if (!data) back("⚠️ Branch not found.");
  }
  const { data } = await db.from("business_users").update({ branch_id: branch }).eq("id", str(form, "user_id")).eq("business_id", current.businessId).select("name").maybeSingle();
  back(data ? `${data.name} updated.` : "⚠️ Staff member not found.");
}
