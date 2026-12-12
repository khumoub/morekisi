"use server";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { userClient } from "@/lib/db/user";
import { BUSINESS_COOKIE } from "@/lib/auth/session";
import type { ActionResult } from "@/components/action-form";
import { COUNTRY_CODES, DEFAULT_COUNTRY } from "@/lib/countries";

export async function createBusiness(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  const name = String(form.get("name") ?? "").trim();
  const ownerName = String(form.get("owner_name") ?? "").trim();
  if (name.length < 2) return { error: "Enter your business's name." };
  if (ownerName.length < 2) return { error: "Enter your name." };
  const type = String(form.get("business_type") ?? "retail");
  if (!["retail", "services", "both", "group"].includes(type)) return { error: "Choose what your business does." };

  const country = String(form.get("country") ?? DEFAULT_COUNTRY);
  if (!(COUNTRY_CODES as string[]).includes(country)) return { error: "Choose your country." };

  const db = await userClient();
  const { data, error } = await db.rpc("create_business", { p_name: name, p_owner_name: ownerName, p_type: type, p_country: country });
  if (error) return { error: error.message };

  (await cookies()).set(BUSINESS_COOKIE, data as string, { path: "/", httpOnly: true, sameSite: "lax" });
  // Straight to the welcome screen: send your first sale on WhatsApp and install the app
  redirect("/app/start");
}
