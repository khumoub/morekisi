import Link from "next/link";
import { adminClient } from "@/lib/db/server";
import { getPlans } from "@/lib/billing/data";
import { PlanCards } from "@/components/plan-cards";
import type { Plan } from "@/lib/billing/access";

export const dynamic = "force-dynamic";

const modules = [
  { title: "WhatsApp shop", text: "Customers browse, ask for quotes and order on your shop's own WhatsApp number." },
  { title: "Customer book", text: "Every chat becomes a customer profile with orders, balances, loyalty points and history." },
  { title: "Back office", text: "Staff record sales, stock, expenses and payments by message. Invoices go out as PDFs." },
  { title: "Owner dashboard", text: "Sales, profit, debtors, stock across branches and the daily cash-up in one place." },
];

const steps = [
  "Sign up with your phone number: no card needed.",
  "Name your shop, add products and staff.",
  "Connect your WhatsApp Business number and start selling.",
];

async function publicPlans(): Promise<Plan[]> {
  try {
    return (await getPlans(adminClient())).filter((p) => p.public);
  } catch {
    return []; // the page still works if the database is unreachable
  }
}

export default async function Home() {
  const plans = await publicPlans();
  return (
    <main className="mx-auto max-w-4xl px-4 py-16">
      <div className="flex items-center justify-between">
        <p className="text-sm font-semibold uppercase tracking-wide text-emerald-700">Morekisi</p>
        <Link href="/login" className="text-sm font-medium text-emerald-800 underline">
          Log in
        </Link>
      </div>
      <h1 className="mt-6 text-4xl font-bold tracking-tight">Your Business. Your WhatsApp. One Platform.</h1>
      <p className="mt-4 text-lg text-neutral-600 dark:text-neutral-400">
        Morekisi turns your WhatsApp into your shop, your customer book and your back office. Every business gets its own account, its own
        WhatsApp number and its own private data.
      </p>
      <div className="mt-8 flex flex-wrap gap-3">
        <Link href="/login?next=/onboarding" className="rounded-lg bg-emerald-700 px-5 py-2.5 text-sm font-semibold text-white hover:bg-emerald-800">
          Start your 14-day free trial
        </Link>
        <Link href="/app" className="rounded-lg px-5 py-2.5 text-sm font-semibold text-emerald-800 ring-1 ring-emerald-700 hover:bg-emerald-50 dark:text-emerald-300 dark:hover:bg-emerald-950">
          Open my dashboard
        </Link>
      </div>

      <div className="mt-12 grid gap-4 sm:grid-cols-2">
        {modules.map((m) => (
          <div key={m.title} className="rounded-xl border border-neutral-200 p-5 dark:border-neutral-800">
            <h2 className="font-semibold">{m.title}</h2>
            <p className="mt-1 text-sm text-neutral-600 dark:text-neutral-400">{m.text}</p>
          </div>
        ))}
      </div>

      <section className="mt-14">
        <h2 className="text-2xl font-bold">Get started in minutes</h2>
        <ol className="mt-4 grid gap-3 sm:grid-cols-3">
          {steps.map((s, i) => (
            <li key={s} className="rounded-xl bg-emerald-50 p-4 text-sm text-emerald-950 dark:bg-emerald-950 dark:text-emerald-100">
              <span className="mb-1 block text-lg font-bold">{i + 1}</span>
              {s}
            </li>
          ))}
        </ol>
      </section>

      {plans.length > 0 && (
        <section className="mt-14">
          <h2 className="text-2xl font-bold">Pricing</h2>
          <p className="mb-4 mt-1 text-sm text-neutral-600 dark:text-neutral-400">
            Every plan starts with a 14-day free trial. Pay monthly by bank transfer or mobile money; no contract.
          </p>
          <PlanCards
            plans={plans}
            action={() => (
              <Link href="/login?next=/onboarding" className="block rounded-lg border border-emerald-700 px-4 py-2 text-center text-sm font-medium text-emerald-800 hover:bg-emerald-50 dark:text-emerald-300 dark:hover:bg-emerald-950">
                Start free trial
              </Link>
            )}
          />
        </section>
      )}
    </main>
  );
}
