import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { adminClient } from "@/lib/db/server";
import { formatMoney } from "@/lib/money";
import { currencyOf } from "@/lib/countries";

/**
 * Public shop page: the shop's catalogue for anyone with the link, with "Order on WhatsApp" buttons
 * that open the shop's chat with the order already typed (the bot adds it to the cart).
 * Only shown when the owner turned it on (Settings → Public shop page). Never shows cost or stock counts.
 */

async function loadShop(slug: string) {
  const db = adminClient();
  const { data: b } = await db
    .from("businesses")
    .select("id, name, address, phone, welcome_message, public_shop_enabled, country, wa_accounts(display_phone, active)")
    .eq("slug", slug)
    .maybeSingle();
  if (!b || !b.public_shop_enabled) return null;
  const wa = (b.wa_accounts as unknown as { display_phone: string; active: boolean }[]).find((a) => a.active);
  return { ...b, waDigits: wa ? wa.display_phone.replace(/\D/g, "") : null };
}

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const shop = await loadShop((await params).slug);
  return shop ? { title: `${shop.name} · Order on WhatsApp`, description: `Browse ${shop.name}'s products and order on WhatsApp.` } : { title: "Shop not found" };
}

const waLink = (digits: string, text: string) => `https://wa.me/${digits}?text=${encodeURIComponent(text)}`;

export default async function PublicShopPage({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<{ c?: string; q?: string }> }) {
  const { slug } = await params;
  const { c, q = "" } = await searchParams;
  const shop = await loadShop(slug);
  if (!shop) notFound();
  const cur = currencyOf(shop.country);

  const db = adminClient();
  const [{ data: categories }, { data: products }] = await Promise.all([
    db.from("categories").select("id, name").eq("business_id", shop.id).order("sort_order").order("name"),
    db.rpc("shop_products", { p_business: shop.id, p_category: c ?? null }),
  ]);
  const needle = q.trim().toLowerCase();
  const list = ((products ?? []) as { id: string; name: string; description: string | null; unit: string; price: number; available: number }[]).filter(
    (p) => !needle || p.name.toLowerCase().includes(needle) || (p.description ?? "").toLowerCase().includes(needle),
  );

  return (
    <div className="min-h-screen bg-neutral-50 dark:bg-neutral-950">
      <header className="bg-emerald-800 text-white">
        <div className="mx-auto max-w-5xl px-4 py-6">
          <h1 className="text-2xl font-semibold">{shop.name}</h1>
          {shop.address && <p className="text-sm text-emerald-100">{shop.address}</p>}
          <p className="mt-2 max-w-xl text-sm text-emerald-50">
            {shop.welcome_message ?? "Browse our products and order on WhatsApp. We'll confirm your order and delivery fee in the chat."}
          </p>
          {shop.waDigits && (
            <a
              href={waLink(shop.waDigits, "hi")}
              className="mt-4 inline-flex items-center gap-2 rounded-full bg-white px-4 py-2 text-sm font-semibold text-emerald-800 hover:bg-emerald-50"
            >
              💬 Chat with us on WhatsApp
            </a>
          )}
        </div>
      </header>

      <main className="mx-auto max-w-5xl px-4 py-6">
        <form className="mb-4">
          {c && <input type="hidden" name="c" value={c} />}
          <input
            name="q"
            defaultValue={q}
            placeholder="Search products"
            className="w-full rounded-full border border-neutral-300 bg-white px-4 py-2 text-sm outline-none focus:border-emerald-600 dark:border-neutral-700 dark:bg-neutral-900"
          />
        </form>
        {(categories ?? []).length > 0 && (
          <nav className="mb-6 flex gap-2 overflow-x-auto pb-1">
            <Link href={`/s/${slug}`} className={`whitespace-nowrap rounded-full px-3 py-1.5 text-sm ${!c ? "bg-emerald-700 text-white" : "bg-white ring-1 ring-neutral-200 dark:bg-neutral-900 dark:ring-neutral-800"}`}>
              All
            </Link>
            {categories!.map((cat) => (
              <Link
                key={cat.id}
                href={`/s/${slug}?c=${cat.id}`}
                className={`whitespace-nowrap rounded-full px-3 py-1.5 text-sm ${c === cat.id ? "bg-emerald-700 text-white" : "bg-white ring-1 ring-neutral-200 dark:bg-neutral-900 dark:ring-neutral-800"}`}
              >
                {cat.name}
              </Link>
            ))}
          </nav>
        )}

        {list.length === 0 ? (
          <p className="text-sm text-neutral-500">No products found.</p>
        ) : (
          <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {list.map((p) => (
              <li key={p.id} className="flex flex-col rounded-xl bg-white p-4 ring-1 ring-neutral-200 dark:bg-neutral-900 dark:ring-neutral-800">
                <p className="font-medium">{p.name}</p>
                {p.description && <p className="mt-1 text-sm text-neutral-500">{p.description}</p>}
                <p className="mt-2 text-lg font-semibold tabular-nums">
                  {formatMoney(Number(p.price), cur)} <span className="text-sm font-normal text-neutral-500">/ {p.unit}</span>
                </p>
                <p className="text-xs text-emerald-700 dark:text-emerald-400">✅ In stock</p>
                {shop.waDigits && (
                  <a
                    href={waLink(shop.waDigits, `add 1 ${p.name}`)}
                    className="mt-3 inline-flex justify-center rounded-lg bg-emerald-700 px-3 py-2 text-sm font-medium text-white hover:bg-emerald-800"
                  >
                    Order on WhatsApp
                  </a>
                )}
              </li>
            ))}
          </ul>
        )}
        <p className="mt-10 text-center text-xs text-neutral-400">
          Prices include VAT where applicable. Orders are confirmed by the shop on WhatsApp. · Powered by Morekisi
        </p>
      </main>
    </div>
  );
}
