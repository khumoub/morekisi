import Link from "next/link";
import { getSession, hasRole } from "@/lib/auth/session";
import { userClient } from "@/lib/db/user";
import { Card, PageHeader } from "@/components/ui";
import { InstallApp } from "@/components/install-app";

export const metadata = { title: "Welcome · Morekisi" };

const appUrl = () => (process.env.APP_URL ?? "http://localhost:3000").replace(/\/$/, "");

/** The Morekisi office WhatsApp number (digits only), when one is set up. */
function officeNumber(): string | null {
  const n = process.env.MOREKISI_OFFICE_WHATSAPP?.trim();
  return n && /^\d{8,15}$/.test(n) ? n : null;
}

/** Right after sign-up: send your first sale on WhatsApp, and put Morekisi on your phone. */
export default async function StartPage() {
  const { current, phone: authPhone } = await getSession();
  const phone = authPhone ? `+${authPhone.replace(/^\+/, "")}` : null;
  const db = await userClient();
  const [wa, sales] = await Promise.all([
    db.from("wa_accounts").select("display_phone").eq("business_id", current.businessId).eq("active", true).maybeSingle(),
    db.from("sales").select("id", { count: "exact", head: true }).eq("business_id", current.businessId),
  ]);
  const office = officeNumber();
  const ownNumber = wa.data?.display_phone ?? null;
  const isOwner = hasRole(current.role, "owner");
  const group = current.businessType === "group";
  const cur = current.currency.symbol;
  const firstSaleDone = (sales.count ?? 0) > 0;

  const examples = group
    ? ["help", "members", "report this month"]
    : current.businessType === "services"
      ? [`sold haircut at ${cur}50 cash`, "bookings today", "report today"]
      : [`sold 2 bread at ${cur}10 cash`, "how many bread left?", "report today"];

  const target = office ?? null;
  const waLink = target ? `https://wa.me/${target}?text=${encodeURIComponent(`${current.country.greeting} Morekisi`)}` : null;

  return (
    <>
      <PageHeader title={`🎉 ${current.businessName} is ready`} description="Two quick steps and you can run it from your phone." />

      <div className="space-y-6">
        <Card>
          <p className="text-xs font-semibold uppercase tracking-wide text-emerald-700">Step 1</p>
          <h2 className="mt-1 text-lg font-semibold">
            {!waLink && !ownNumber
              ? "Connect your WhatsApp number"
              : group
                ? "Talk to Morekisi on WhatsApp"
                : firstSaleDone
                  ? "✅ You've sent your first sale"
                  : "Send your first sale on WhatsApp"}
          </h2>
          {waLink ? (
            <>
              <p className="mt-2 text-sm text-neutral-600 dark:text-neutral-400">
                Message Morekisi on <strong>+{target}</strong>
                {phone ? (
                  <>
                    {" "}
                    from <strong>{phone}</strong>, the number you signed up with
                  </>
                ) : null}
                . Say it the way you would tell a friend, or send a voice note:
              </p>
              <ul className="mt-3 space-y-1 text-sm">
                {examples.map((e) => (
                  <li key={e}>
                    💬 <span className="rounded bg-neutral-100 px-1.5 py-0.5 font-mono dark:bg-neutral-800">{e}</span>
                  </li>
                ))}
              </ul>
              {!group && (
                <p className="mt-3 text-sm text-neutral-600 dark:text-neutral-400">
                  No products yet? No problem: when you sell something new and give the price, Morekisi offers to add it for you.
                </p>
              )}
              <a
                href={waLink}
                target="_blank"
                rel="noopener noreferrer"
                className="mt-4 inline-flex items-center justify-center rounded-lg bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-700"
              >
                Open WhatsApp
              </a>
              {ownNumber && <p className="mt-3 text-sm text-neutral-500">Your customers order on your own number, {ownNumber}. You can use that one too.</p>}
            </>
          ) : ownNumber ? (
            <>
              <p className="mt-2 text-sm text-neutral-600 dark:text-neutral-400">
                Message your shop number <strong>{ownNumber}</strong> from {phone ? <strong>{phone}</strong> : "your phone"}. Morekisi knows it&apos;s you, so you can say:
              </p>
              <ul className="mt-3 space-y-1 text-sm">
                {examples.map((e) => (
                  <li key={e}>
                    💬 <span className="rounded bg-neutral-100 px-1.5 py-0.5 font-mono dark:bg-neutral-800">{e}</span>
                  </li>
                ))}
              </ul>
            </>
          ) : (
            <>
              <p className="mt-2 text-sm text-neutral-600 dark:text-neutral-400">
                Connect your business&apos;s WhatsApp number. Then you and your staff record sales by message, and your customers can order on it.
              </p>
              {isOwner ? (
                <Link
                  href="/app/settings/whatsapp"
                  className="mt-4 inline-flex items-center justify-center rounded-lg bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-700"
                >
                  Connect WhatsApp
                </Link>
              ) : (
                <p className="mt-2 text-sm text-neutral-500">Ask the owner to connect the shop&apos;s WhatsApp number.</p>
              )}
            </>
          )}
        </Card>

        <Card>
          <p className="text-xs font-semibold uppercase tracking-wide text-emerald-700">Step 2</p>
          <h2 className="mt-1 mb-3 text-lg font-semibold">Put Morekisi on your phone</h2>
          <InstallApp appUrl={`${appUrl()}/app`} always />
          <p className="mt-3 text-sm text-neutral-500">Already on your home screen? You&apos;re done with this step.</p>
        </Card>

        <Card>
          <h2 className="font-semibold">Later, when you have a minute</h2>
          <ul className="mt-3 space-y-2 text-sm">
            {group ? (
              <li>
                👥{" "}
                <Link href="/app/members" className="font-medium text-emerald-700 underline">
                  Add your members
                </Link>
              </li>
            ) : (
              <li>
                📦{" "}
                <Link href="/app/products/import" className="font-medium text-emerald-700 underline">
                  Import your products
                </Link>{" "}
                from a spreadsheet (optional)
              </li>
            )}
            {isOwner && (
              <li>
                🧑‍🤝‍🧑{" "}
                <Link href="/app/settings/staff" className="font-medium text-emerald-700 underline">
                  Add your staff
                </Link>
                : they record sales on WhatsApp too
              </li>
            )}
            {isOwner && office && !ownNumber && (
              <li>
                📱{" "}
                <Link href="/app/settings/whatsapp" className="font-medium text-emerald-700 underline">
                  Connect your own WhatsApp number
                </Link>{" "}
                so customers can order from you
              </li>
            )}
          </ul>
        </Card>

        <Link href="/app" className="inline-block text-sm font-medium underline">
          Go to my dashboard →
        </Link>
      </div>
    </>
  );
}
