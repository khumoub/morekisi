"use server";
import { ALL_SALE_METHODS } from "@/lib/countries";
import { after } from "next/server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireRole } from "@/lib/auth/session";
import { adminClient } from "@/lib/db/server";
import { userClient } from "@/lib/db/user";
import { findOrCreateCustomer } from "@/lib/customers/quick";
import { parseMoney } from "@/lib/money";
import { notifyJobCustomer, type JobNotifyResult } from "@/lib/jobs/service";
import type { JobNotice } from "@/lib/jobs/notify";
import type { ActionResult } from "@/components/action-form";

const str = (form: FormData, key: string) => String(form.get(key) ?? "").trim();
const METHODS = ALL_SALE_METHODS;
const PHOTO_TYPES = /^image\/(jpeg|png|webp|heic)$/;
const MAX_PHOTO = 5 * 1024 * 1024;
const MAX_PHOTOS = 4;
const MAX_PHOTOS_TOTAL = 15 * 1024 * 1024;
/** Jobs whose parts and labour can no longer change (a declined quote can be revised and sent again). */
const LOCKED = ["collected", "cancelled"];

async function notify(businessId: string, jobId: string, kind: JobNotice): Promise<JobNotifyResult> {
  try {
    return await notifyJobCustomer(businessId, jobId, kind);
  } catch (err) {
    console.error("job notice failed", err);
    return "failed";
  }
}

/** A job the signed-in user's business owns (read under RLS), or null. */
async function ownJob(id: string) {
  const { current } = await requireRole("staff");
  const db = await userClient();
  const { data } = await db.from("job_cards").select("id, status, job_no, customer_id").eq("business_id", current.businessId).eq("id", id).maybeSingle();
  return data ? { current, job: data as { id: string; status: string; job_no: string; customer_id: string } } : null;
}

/** Intake: the customer brings in their item. */
export async function newJob(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  const { current } = await requireRole("staff");
  const biz = current.businessId;
  const db = await userClient();
  const admin = adminClient();

  const item = str(form, "item").slice(0, 200);
  if (!item) return { error: "Say what the item is (e.g. Toyota Corolla 2012, Samsung A14)." };
  const promised = str(form, "promised_on");
  if (promised && !/^\d{4}-\d{2}-\d{2}$/.test(promised)) return { error: "Choose a valid promised date." };
  const photos = form.getAll("photos").filter((f): f is File => f instanceof File && f.size > 0);
  if (photos.length > MAX_PHOTOS) return { error: `Add at most ${MAX_PHOTOS} photos.` };
  if (photos.reduce((t, f) => t + f.size, 0) > MAX_PHOTOS_TOTAL) return { error: "The photos are too big together (15 MB max). Add fewer or smaller photos." };
  for (const f of photos) {
    if (f.size > MAX_PHOTO) return { error: `${f.name} is too big (5 MB max per photo).` };
    if (!PHOTO_TYPES.test(f.type)) return { error: `${f.name} isn't a photo (use JPG, PNG, WebP or HEIC).` };
  }

  const customer = await findOrCreateCustomer(db, biz, str(form, "customer_name"), str(form, "customer_phone"), current.country);
  if ("error" in customer) return { error: customer.error };

  const { data, error } = await admin.rpc("create_job_card", {
    p_business: biz,
    p_user: current.userId,
    p_customer: customer.id,
    p_item: item,
    p_item_ref: str(form, "item_ref").slice(0, 100) || null,
    p_problem: str(form, "problem").slice(0, 2000) || null,
    p_promised: promised || null,
    p_staff: str(form, "staff_id") || null,
    p_notes: str(form, "notes").slice(0, 2000) || null,
  });
  if (error) return { error: error.message };
  const job = data as { id: string; job_no: string };

  for (const f of photos) {
    const bytes = Buffer.from(await f.arrayBuffer());
    const { data: r, error: upErr } = await admin
      .from("receipts")
      .insert({ business_id: biz, uploaded_by: current.userId, mime_type: f.type, data: `\\x${bytes.toString("hex")}` })
      .select("id")
      .single();
    if (upErr) {
      console.error("job photo upload", upErr);
      continue;
    }
    await admin.from("job_card_photos").insert({ job_id: job.id, receipt_id: r.id });
  }

  if (form.get("notify") === "on" && customer.phone) after(() => notify(biz, job.id, "received"));
  revalidatePath("/app/jobs");
  redirect(`/app/jobs/${job.id}?created=1`);
}

/** Adds a part (from stock) or labour to a job. */
export async function addJobLine(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  const own = await ownJob(str(form, "job_id"));
  if (!own) return { error: "Job not found." };
  if (LOCKED.includes(own.job.status)) return { error: "This job is closed, so it can't be changed." };
  const admin = adminClient();
  const kind = str(form, "kind");
  const qty = Number(str(form, "qty") || "1");
  if (!(qty > 0) || qty > 100000) return { error: "Enter a quantity above 0." };

  if (kind === "part") {
    const productId = str(form, "product_id");
    if (!productId) return { error: "Choose the part." };
    const db = await userClient();
    const { data: p } = await db.from("products").select("id, name, sell_price").eq("business_id", own.current.businessId).eq("id", productId).maybeSingle();
    if (!p) return { error: "Part not found." };
    const priceText = str(form, "unit_price");
    const price = priceText ? parseMoney(priceText, own.current.currency) : Number(p.sell_price);
    if (price === null || price < 0) return { error: "Enter a valid price, e.g. 450 or 450.00." };
    const { error } = await admin.from("job_card_lines").insert({ job_id: own.job.id, kind: "part", product_id: p.id, description: p.name, qty, unit_price: price });
    if (error) return { error: error.message };
  } else if (kind === "labour") {
    const description = str(form, "description").slice(0, 200) || "Labour";
    const price = parseMoney(str(form, "amount"), own.current.currency);
    if (price === null || price < 0) return { error: "Enter the labour amount, e.g. 300." };
    const { error } = await admin.from("job_card_lines").insert({ job_id: own.job.id, kind: "labour", description, qty, unit_price: price });
    if (error) return { error: error.message };
  } else return { error: "Choose part or labour." };

  await admin.from("job_cards").update({ updated_at: new Date().toISOString() }).eq("id", own.job.id);
  revalidatePath(`/app/jobs/${own.job.id}`);
  return { success: "Added." };
}

export async function removeJobLine(form: FormData): Promise<void> {
  const own = await ownJob(str(form, "job_id"));
  if (!own || LOCKED.includes(own.job.status)) return;
  await adminClient().from("job_card_lines").delete().eq("job_id", own.job.id).eq("id", Number(str(form, "line_id")));
  revalidatePath(`/app/jobs/${own.job.id}`);
}

/**
 * Moves the job along: send quote, approved/declined (by phone), start, ready, collect, cancel.
 * On success it goes back to the job page with ?done=<step>&told=<WhatsApp result>, because the
 * button that was pressed is usually gone once the status has changed.
 */
export async function jobStep(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  const own = await ownJob(str(form, "job_id"));
  if (!own) return { error: "Job not found." };
  const { current, job } = own;
  const admin = adminClient();
  const step = str(form, "step");
  let told: JobNotifyResult | null = null;

  if (step === "collect") {
    const method = str(form, "method") as (typeof METHODS)[number];
    if (!METHODS.includes(method)) return { error: "Choose how the customer paid." };
    const { error } = await admin.rpc("collect_job", { p_job: job.id, p_user: current.userId, p_method: method });
    if (error) return { error: error.message };
  } else if (step === "notify_ready" || step === "notify_quote") {
    told = await notify(current.businessId, job.id, step === "notify_ready" ? "ready" : "quote");
  } else {
    const status = { quote: "quoted", approve: "approved", decline: "declined", start: "in_progress", ready: "ready", cancel: "cancelled" }[step];
    if (!status) return { error: "Unknown step." };
    const answer = (step === "approve" || step === "decline") && job.status === "quoted"; // the customer told us in person or by phone
    const { error } = answer
      ? await admin.rpc("respond_job_quote", { p_job: job.id, p_approve: step === "approve" })
      : await admin.rpc("set_job_status", { p_job: job.id, p_status: status });
    if (error) return { error: error.message };
    const notice: JobNotice | null = step === "quote" ? "quote" : step === "ready" ? "ready" : step === "cancel" ? "cancelled" : null;
    if (notice && form.get("notify") === "on") told = await notify(current.businessId, job.id, notice);
  }
  revalidatePath("/app/jobs");
  redirect(`/app/jobs/${job.id}?done=${step}${told ? `&told=${told}` : ""}`);
}
