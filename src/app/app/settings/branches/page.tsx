import { requireRole } from "@/lib/auth/session";
import { adminClient } from "@/lib/db/server";
import { Badge, buttonClass, Card, Field, Input, Notice, PageHeader, Select } from "@/components/ui";
import { addBranch, setStaffBranch, updateBranch } from "./actions";

export const metadata = { title: "Branches · Morekisi" };

export default async function BranchesPage({ searchParams }: { searchParams: Promise<{ done?: string }> }) {
  const { current } = await requireRole("owner");
  const { done } = await searchParams;
  const db = adminClient();
  const [{ data: branches }, { data: people }] = await Promise.all([
    db.from("branches").select("id, name, address, is_main, active").eq("business_id", current.businessId).order("is_main", { ascending: false }).order("name"),
    db.from("business_users").select("id, name, role, branch_id").eq("business_id", current.businessId).eq("active", true).order("name"),
  ]);
  const open = (branches ?? []).filter((b) => b.active);
  const main = (branches ?? []).find((b) => b.is_main);

  return (
    <>
      <PageHeader
        title="Branches"
        description="Each branch keeps its own stock. Sales, stock received and counts are recorded at the branch of the person who sends them (owners and anyone without a branch: the main branch). Move stock with transfers."
      />
      {done && (
        <div className="mb-6">
          <Notice tone={done.includes("⚠️") ? "error" : "success"}>{done}</Notice>
        </div>
      )}
      <div className="grid gap-6 lg:grid-cols-2">
        <div className="space-y-4">
          {(branches ?? []).map((b) => (
            <Card key={b.id}>
              <form action={updateBranch} className="flex flex-wrap items-end gap-2">
                <input type="hidden" name="id" value={b.id} />
                <div className="min-w-40 flex-1">
                  <Field label={b.is_main ? "Main branch" : "Branch"}>
                    <Input name="name" defaultValue={b.name} aria-label="Branch name" />
                  </Field>
                </div>
                <button className={buttonClass("secondary")}>Rename</button>
                {!b.is_main && (
                  <button name="action" value="toggle" className={buttonClass(b.active ? "danger" : "secondary")}>
                    {b.active ? "Close" : "Reopen"}
                  </button>
                )}
              </form>
              {!b.active && (
                <div className="mt-2">
                  <Badge>closed</Badge>
                </div>
              )}
            </Card>
          ))}
          <Card>
            <h2 className="mb-3 font-semibold">Add a branch</h2>
            <form action={addBranch} className="space-y-3">
              <Field label="Name">
                <Input name="name" placeholder="Tlokweng" required />
              </Field>
              <Field label="Address (optional)">
                <Input name="address" placeholder="Plot 123, Tlokweng" />
              </Field>
              <button className={buttonClass()}>Add branch</button>
            </form>
          </Card>
        </div>

        <Card>
          <h2 className="mb-3 font-semibold">Who works where</h2>
          <ul className="space-y-3">
            {(people ?? []).map((p) => (
              <li key={p.id}>
                <form action={setStaffBranch} className="flex flex-wrap items-center gap-2">
                  <input type="hidden" name="user_id" value={p.id} />
                  <span className="min-w-32 flex-1 text-sm">
                    {p.name} <span className="text-xs text-neutral-500">{p.role}</span>
                  </span>
                  <div className="w-44">
                    <Select name="branch_id" defaultValue={p.branch_id ?? ""} aria-label={`Branch for ${p.name}`}>
                      <option value="">{main ? `${main.name} (default)` : "Main"}</option>
                      {open.filter((b) => !b.is_main).map((b) => (
                        <option key={b.id} value={b.id}>
                          {b.name}
                        </option>
                      ))}
                    </Select>
                  </div>
                  <button className="text-sm text-emerald-700 underline">Save</button>
                </form>
              </li>
            ))}
          </ul>
        </Card>
      </div>
    </>
  );
}
