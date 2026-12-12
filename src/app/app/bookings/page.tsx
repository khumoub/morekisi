import Link from "next/link";
import { getSession } from "@/lib/auth/session";
import { userClient } from "@/lib/db/user";
import { formatPula } from "@/lib/money";
import { addDays, dayLabel, localDate, localTime, zonedTime } from "@/lib/bookings/slots";
import { ActionForm } from "@/components/action-form";
import { Badge, buttonClass, Card, Checkbox, Field, Input, Notice, PageHeader, Select } from "@/components/ui";
import { bookingAction, newBooking } from "./actions";

export const metadata = { title: "Bookings · Morekisi" };

const STATUS: Record<string, { label: string; tone: "neutral" | "green" | "amber" | "red" }> = {
  pending: { label: "waiting for deposit", tone: "amber" },
  confirmed: { label: "confirmed", tone: "green" },
  completed: { label: "done", tone: "neutral" },
  cancelled: { label: "cancelled", tone: "red" },
  no_show: { label: "no-show", tone: "red" },
};

const METHODS = [
  ["cash", "Cash"],
  ["card", "Card"],
  ["orange_money", "Orange Money"],
  ["myzaka", "MyZaka"],
  ["smega", "Smega"],
  ["eft", "EFT"],
  ["credit", "On account"],
] as const;

interface Row {
  id: string;
  booking_no: string;
  status: string;
  starts_at: string;
  ends_at: string;
  price: number;
  deposit: number;
  deposit_paid: number;
  staff_id: string | null;
  notes: string | null;
  source: string;
  products: { name: string } | null;
  customers: { name: string; phone: string | null } | null;
}

export default async function BookingsPage({ searchParams }: { searchParams: Promise<{ date?: string; all?: string }> }) {
  const { current } = await getSession();
  const { date: dateParam, all } = await searchParams;
  const db = await userClient();
  const { data: biz } = await db.from("businesses").select("timezone").eq("id", current.businessId).single();
  const tz = biz?.timezone ?? "Africa/Gaborone";
  const today = localDate(new Date(), tz);
  const date = dateParam && /^\d{4}-\d{2}-\d{2}$/.test(dateParam) ? dateParam : today;

  const [{ data: rows }, { data: staff }, { data: services }] = await Promise.all([
    db
      .from("bookings")
      .select("id, booking_no, status, starts_at, ends_at, price, deposit, deposit_paid, staff_id, notes, source, products(name), customers(name, phone)")
      .eq("business_id", current.businessId)
      .gte("starts_at", zonedTime(date, "00:00", tz).toISOString())
      .lt("starts_at", zonedTime(addDays(date, 1), "00:00", tz).toISOString())
      .order("starts_at"),
    db.from("business_users").select("id, name").eq("business_id", current.businessId).eq("active", true).eq("bookable", true).order("created_at"),
    db.from("products").select("id, name, sell_price, duration_minutes").eq("business_id", current.businessId).eq("kind", "service").eq("active", true).order("name"),
  ]);
  const bookings = ((rows ?? []) as unknown as Row[]).filter((b) => all || (b.status !== "cancelled" && b.status !== "no_show"));
  const hidden = (rows ?? []).length - bookings.length;
  const columns = [...(staff ?? []).map((s) => ({ id: s.id as string | null, name: s.name })), ...(bookings.some((b) => !b.staff_id) || !(staff ?? []).length ? [{ id: null, name: staff?.length ? "Not assigned" : "Bookings" }] : [])];
  const takings = bookings.filter((b) => b.status !== "cancelled" && b.status !== "no_show").reduce((t, b) => t + Number(b.price), 0);

  const dayLink = (d: string) => `/app/bookings?date=${d}${all ? "&all=1" : ""}`;

  return (
    <>
      <PageHeader
        title="Bookings"
        description={`${dayLabel(date)}${date === today ? " (today)" : ""} · ${bookings.length} booking${bookings.length === 1 ? "" : "s"} · ${formatPula(takings)}`}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Link href={dayLink(addDays(date, -1))} className={buttonClass("secondary")} aria-label="Previous day">
              ←
            </Link>
            {date !== today && (
              <Link href={dayLink(today)} className={buttonClass("secondary")}>
                Today
              </Link>
            )}
            <Link href={dayLink(addDays(date, 1))} className={buttonClass("secondary")} aria-label="Next day">
              →
            </Link>
            <form className="flex gap-1">
              <Input type="date" name="date" defaultValue={date} className="w-auto" />
              <button className={buttonClass("secondary")}>Go</button>
            </form>
          </div>
        }
      />

      {(services ?? []).length === 0 && (
        <div className="mb-6">
          <Notice>
            Add your services first (name, price and how long they take) under <Link href="/app/products/new" className="underline">Services</Link>, then choose who takes bookings under{" "}
            <Link href="/app/settings/staff" className="underline">Staff</Link>. Customers can then book on WhatsApp by typing “book”.
          </Notice>
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-[1fr_320px]">
        <div>
          <div className="grid gap-4" style={{ gridTemplateColumns: `repeat(auto-fit, minmax(220px, 1fr))` }}>
            {columns.map((col) => {
              const mine = bookings.filter((b) => b.staff_id === col.id);
              return (
                <section key={col.id ?? "none"} className="min-w-0">
                  <h2 className="mb-2 text-sm font-semibold text-neutral-600 dark:text-neutral-300">
                    {col.name} <span className="font-normal text-neutral-400">· {mine.length}</span>
                  </h2>
                  {mine.length === 0 ? (
                    <p className="rounded-lg border border-dashed border-neutral-300 p-4 text-center text-sm text-neutral-400 dark:border-neutral-700">Free all day</p>
                  ) : (
                    <ul className="space-y-2">
                      {mine.map((b) => {
                        const open = b.status === "pending" || b.status === "confirmed";
                        const due = Number(b.price) - Number(b.deposit_paid);
                        return (
                          <li key={b.id} className={`rounded-lg border bg-white p-3 text-sm dark:bg-neutral-900 ${open ? "border-neutral-200 dark:border-neutral-800" : "border-neutral-100 opacity-70 dark:border-neutral-800"}`}>
                            <div className="flex items-start justify-between gap-2">
                              <p className="font-semibold tabular-nums">
                                {localTime(new Date(b.starts_at), tz)}–{localTime(new Date(b.ends_at), tz)}
                              </p>
                              <Badge tone={STATUS[b.status].tone}>{STATUS[b.status].label}</Badge>
                            </div>
                            <p className="mt-1">{b.products?.name}</p>
                            <p className="text-neutral-500">
                              {b.customers?.name}
                              {b.customers?.phone && <span className="tabular-nums"> · {b.customers.phone}</span>}
                            </p>
                            <p className="mt-1 text-xs text-neutral-500">
                              {b.booking_no} · {formatPula(Number(b.price))}
                              {Number(b.deposit_paid) > 0 && ` · deposit ${formatPula(Number(b.deposit_paid))} paid`}
                              {b.source === "whatsapp" && " · WhatsApp"}
                            </p>
                            {b.notes && <p className="mt-1 text-xs italic text-neutral-500">{b.notes}</p>}
                            {open && (
                              <div className="mt-3 space-y-2 border-t border-neutral-100 pt-2 dark:border-neutral-800">
                                <form action={bookingAction} className="flex flex-wrap items-center gap-1">
                                  <input type="hidden" name="id" value={b.id} />
                                  <input type="hidden" name="action" value="complete" />
                                  <select name="method" defaultValue="cash" aria-label="Paid with" className="rounded-md border border-neutral-300 bg-transparent px-1.5 py-1 text-xs dark:border-neutral-700">
                                    {METHODS.map(([v, l]) => (
                                      <option key={v} value={v}>
                                        {l}
                                      </option>
                                    ))}
                                  </select>
                                  <button className="rounded-md bg-emerald-700 px-2 py-1 text-xs font-medium text-white">✓ Done{due > 0 ? `, ${formatPula(due)}` : ""}</button>
                                </form>
                                <div className="flex gap-3 text-xs">
                                  <form action={bookingAction}>
                                    <input type="hidden" name="id" value={b.id} />
                                    <input type="hidden" name="action" value="no_show" />
                                    <button className="text-neutral-500 underline">No-show</button>
                                  </form>
                                  <form action={bookingAction}>
                                    <input type="hidden" name="id" value={b.id} />
                                    <input type="hidden" name="action" value="cancel" />
                                    <button className="text-red-700 underline">Cancel</button>
                                  </form>
                                </div>
                              </div>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </section>
              );
            })}
          </div>
          {hidden > 0 && !all && (
            <p className="mt-4 text-sm text-neutral-500">
              {hidden} cancelled or no-show hidden. <Link href={`/app/bookings?date=${date}&all=1`} className="underline">Show them</Link>
            </p>
          )}
        </div>

        <Card>
          <h2 className="mb-1 font-semibold">New booking</h2>
          <p className="mb-4 text-sm text-neutral-500">For phone calls and walk-ins. Confirmed straight away; no deposit asked.</p>
          <ActionForm action={newBooking} submitLabel="Book">
            <Field label="Service">
              <Select name="service_id" required defaultValue="">
                <option value="" disabled>
                  Choose…
                </option>
                {(services ?? []).map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} · {s.duration_minutes} min · {formatPula(Number(s.sell_price))}
                  </option>
                ))}
              </Select>
            </Field>
            {(staff ?? []).length > 0 && (
              <Field label="With">
                <Select name="staff_id" required defaultValue={(staff ?? []).length === 1 ? staff![0].id : ""}>
                  <option value="" disabled>
                    Choose…
                  </option>
                  {(staff ?? []).map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </Select>
              </Field>
            )}
            <div className="grid grid-cols-2 gap-3">
              <Field label="Day">
                <Input type="date" name="date" defaultValue={date} required />
              </Field>
              <Field label="Time">
                <Input type="time" name="time" step={300} required />
              </Field>
            </div>
            <Field label="Customer's name">
              <Input name="customer_name" autoComplete="off" />
            </Field>
            <Field label="Customer's WhatsApp number" hint="Finds the customer if they've booked or bought before.">
              <Input name="customer_phone" inputMode="tel" placeholder="71 234 567" autoComplete="off" />
            </Field>
            <Field label="Notes">
              <Input name="notes" placeholder="e.g. wants a fade, car reg B 123 ABC" />
            </Field>
            <Checkbox name="notify" label="Tell the customer on WhatsApp" defaultChecked />
          </ActionForm>
        </Card>
      </div>
    </>
  );
}
