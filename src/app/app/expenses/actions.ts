"use server";
import { ALL_MONEY_METHODS } from "@/lib/countries";
import { redirect } from "next/navigation";
import { getSession, hasRole } from "@/lib/auth/session";
import { adminClient } from "@/lib/db/server";
import { isCategory } from "@/lib/expenses";
import { formatMoney, parseMoney } from "@/lib/money";
import type { ActionResult } from "@/components/action-form";

const METHODS: readonly string[] = ALL_MONEY_METHODS;
const MAX_RECEIPT = 5 * 1024 * 1024;
const str = (f: FormData, k: string) => String(f.get(k) ?? "").trim();

export async function addExpense(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  const { current } = await getSession();
  const cur = current.currency;
  const amount = parseMoney(str(form, "amount"), cur);
  const vat = str(form, "vat") ? parseMoney(str(form, "vat"), cur) : 0;
  const category = str(form, "category");
  const description = str(form, "description");
  const method = str(form, "method");
  const date = str(form, "date");
  if (!amount || amount <= 0) return { error: "Enter the amount paid." };
  if (vat === null || vat > amount) return { error: "VAT must be an amount no bigger than the total." };
  if (!isCategory(category)) return { error: "Choose a category." };
  if (description.length < 2) return { error: "Say what the expense was for." };
  if (!METHODS.includes(method)) return { error: "Choose how it was paid." };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date > new Date(Date.now() + 86_400_000).toISOString().slice(0, 10)) return { error: "Enter a valid date (not in the future)." };

  const db = adminClient();
  let receiptId: string | null = null;
  const file = form.get("receipt");
  if (file instanceof File && file.size > 0) {
    if (file.size > MAX_RECEIPT) return { error: "The receipt file is too big (5 MB max)." };
    if (!/^(image\/(jpeg|png|webp|heic)|application\/pdf)$/.test(file.type)) return { error: "Receipts must be a photo (JPG, PNG) or a PDF." };
    const data = Buffer.from(await file.arrayBuffer());
    const { data: row, error } = await db
      .from("receipts")
      .insert({ business_id: current.businessId, uploaded_by: current.userId, mime_type: file.type, data: `\\x${data.toString("hex")}` })
      .select("id")
      .single();
    if (error) return { error: error.message };
    receiptId = row.id;
  }

  const { data, error } = await db.rpc("record_expense", {
    p_business: current.businessId,
    p_user: current.userId,
    p_date: date,
    p_category: category,
    p_description: description,
    p_payee: str(form, "payee") || null,
    p_amount: amount,
    p_vat: vat,
    p_method: method,
    p_receipt: receiptId,
  });
  if (error) return { error: error.message };
  redirect(`/app/expenses?month=${date.slice(0, 7)}&done=${encodeURIComponent(`${(data as { expense_no: string }).expense_no} saved: ${formatMoney(amount, cur)}.`)}`);
}

export async function voidExpense(form: FormData): Promise<void> {
  const { current } = await getSession();
  if (!hasRole(current.role, "manager")) redirect("/app/expenses?done=" + encodeURIComponent("⚠️ Only an owner or manager can void an expense."));
  const { data } = await adminClient()
    .from("expenses")
    .update({ voided_at: new Date().toISOString(), voided_by: current.userId })
    .eq("id", str(form, "id"))
    .eq("business_id", current.businessId)
    .is("voided_at", null)
    .select("expense_no, spent_on")
    .maybeSingle();
  redirect(`/app/expenses?month=${data?.spent_on.slice(0, 7) ?? ""}&done=${encodeURIComponent(data ? `${data.expense_no} voided.` : "⚠️ Expense not found.")}`);
}
