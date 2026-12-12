import { requireRole } from "@/lib/auth/session";
import { userClient } from "@/lib/db/user";
import { ActionForm } from "@/components/action-form";
import { adminClient } from "@/lib/db/server";
import { Badge, Card, Field, Input, Notice, PageHeader, Select, Textarea } from "@/components/ui";
import { addStaff, makeLinkCode, saveBookingStaff, updateStaff } from "../actions";
import { formatHours, normaliseHours } from "@/lib/bookings/slots";

export const metadata = { title: "Staff · Morekisi" };

const ROLE_HELP = {
  owner: "Everything, including settings, staff and costs",
  manager: "Products, stock, costs and approvals; no settings",
  staff: "Sales, stock checks, quotes, payments and orders; no cost prices",
  driver: "WhatsApp only: the deliveries assigned to them",
};

export default async function StaffPage({ searchParams }: { searchParams: Promise<{ code?: string; for?: string }> }) {
  const session = await requireRole("owner");
  const { code, for: codeFor } = await searchParams;
  const db = await userClient();
  const { data: people } = await db
    .from("business_users")
    .select("id, name, phone, role, active, auth_user_id, bookable, work_hours")
    .eq("business_id", session.current.businessId)
    .order("active", { ascending: false })
    .order("name");
  // Whose WhatsApp account we know (user ids are hidden from the browser API, so read them here)
  const { data: ids } = await adminClient()
    .from("business_users")
    .select("id, wa_user_id")
    .eq("business_id", session.current.businessId)
    .not("wa_user_id", "is", null);
  const linked = new Set((ids ?? []).map((r) => r.id));
  const takesBookings = session.current.businessType !== "retail";
  const bookingPeople = (people ?? []).filter((p) => p.active && p.role !== "driver");

  return (
    <>
      <PageHeader
        title="Staff"
        description="Everyone listed here can use your shop's WhatsApp number as staff (back office) and sign in to this dashboard."
      />
      {code && /^\d{6}$/.test(code) && (
        <div className="mb-6">
          <Notice tone="success">
            Link code for <strong>{codeFor}</strong>: <span className="font-mono text-lg font-bold tracking-widest">{code}</span>. Ask them to send{" "}
            <strong>join {code}</strong> to your shop&apos;s WhatsApp number. It works once, within 24 hours.
          </Notice>
        </div>
      )}
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="lg:col-span-2">
          <div className="overflow-x-auto rounded-xl border border-neutral-200 bg-white dark:border-neutral-800 dark:bg-neutral-900">
            <table className="w-full text-sm">
              <thead className="border-b border-neutral-200 text-left text-neutral-500 dark:border-neutral-800">
                <tr>
                  <th className="px-4 py-3 font-medium">Name</th>
                  <th className="px-4 py-3 font-medium">Phone</th>
                  <th className="px-4 py-3 font-medium">Role</th>
                  <th className="px-4 py-3 font-medium" />
                </tr>
              </thead>
              <tbody className="divide-y divide-neutral-100 dark:divide-neutral-800">
                {(people ?? []).map((p) => {
                  const isMe = p.id === session.current.userId;
                  return (
                    <tr key={p.id} className={p.active ? "" : "text-neutral-400"}>
                      <td className="px-4 py-3">
                        {p.name}
                        {isMe && <span className="ml-2 text-xs text-neutral-400">(you)</span>}
                        {!p.auth_user_id && p.active && (
                          <span className="ml-2">
                            <Badge>not signed in yet</Badge>
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3 tabular-nums">
                        {p.phone}
                        {p.active && (
                          <div className="mt-1 flex items-center gap-2 whitespace-nowrap text-xs">
                            {linked.has(p.id) ? (
                              <span className="text-emerald-700">✓ WhatsApp linked</span>
                            ) : (
                              <span className="text-neutral-400" title="Linked automatically on their first message. If their WhatsApp hides their number (username), use a link code.">
                                not linked yet
                              </span>
                            )}
                            <form action={makeLinkCode}>
                              <input type="hidden" name="id" value={p.id} />
                              <button className="text-neutral-500 underline">Link code</button>
                            </form>
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        {isMe ? (
                          <Badge tone="green">{p.role}</Badge>
                        ) : (
                          <form action={updateStaff} className="flex gap-1">
                            <input type="hidden" name="id" value={p.id} />
                            <select
                              name="action"
                              defaultValue={p.role}
                              className="rounded-md border border-neutral-300 bg-transparent px-2 py-1 text-sm dark:border-neutral-700"
                            >
                              <option value="owner">owner</option>
                              <option value="manager">manager</option>
                              <option value="staff">staff</option>
                              <option value="driver">driver</option>
                            </select>
                            <button className="text-xs text-neutral-500 underline">Change</button>
                          </form>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right">
                        {!isMe && (
                          <form action={updateStaff}>
                            <input type="hidden" name="id" value={p.id} />
                            <input type="hidden" name="action" value={p.active ? "deactivate" : "activate"} />
                            <button className={`text-xs underline ${p.active ? "text-red-700" : "text-emerald-700"}`}>
                              {p.active ? "Remove access" : "Restore access"}
                            </button>
                          </form>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {takesBookings && (
            <Card className="mt-6">
              <h2 className="mb-1 font-semibold">Who takes bookings</h2>
              <p className="mb-4 text-sm text-neutral-500">
                Customers choose one of these people (or “anyone available”) when they book. Leave hours empty to use your opening hours (Shop settings).
              </p>
              <ActionForm action={saveBookingStaff} submitLabel="Save">
                <div className="divide-y divide-neutral-100 dark:divide-neutral-800">
                  {bookingPeople.map((p) => (
                    <div key={p.id} className="grid gap-2 py-3 sm:grid-cols-[180px_1fr] sm:items-start">
                      <label className="flex items-center gap-2 text-sm font-medium">
                        <input type="checkbox" name={`bookable_${p.id}`} defaultChecked={p.bookable} /> {p.name}
                      </label>
                      <Textarea
                        name={`hours_${p.id}`}
                        rows={2}
                        placeholder="Same as opening hours"
                        defaultValue={p.work_hours ? formatHours(normaliseHours(p.work_hours)) : ""}
                        aria-label={`${p.name}'s hours`}
                      />
                    </div>
                  ))}
                </div>
              </ActionForm>
            </Card>
          )}
        </div>

        <Card>
          <h2 className="mb-4 font-semibold">Add a person</h2>
          <ActionForm action={addStaff} submitLabel="Add">
            <Field label="Name">
              <Input name="name" placeholder="Kago Sello" required />
            </Field>
            <Field label="WhatsApp number">
              <Input name="phone" type="tel" placeholder={session.current.country.examplePhone} required />
            </Field>
            <Field label="Role">
              <Select name="role" defaultValue="staff">
                <option value="staff">Staff</option>
                <option value="manager">Manager</option>
                <option value="owner">Owner</option>
                <option value="driver">Driver</option>
              </Select>
            </Field>
            <ul className="space-y-1 text-xs text-neutral-500">
              {Object.entries(ROLE_HELP).map(([role, help]) => (
                <li key={role}>
                  <strong className="capitalize">{role}:</strong> {help}
                </li>
              ))}
            </ul>
          </ActionForm>
        </Card>
      </div>
    </>
  );
}
