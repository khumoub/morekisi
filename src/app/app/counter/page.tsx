import { getSession, hasRole } from "@/lib/auth/session";
import { userClient } from "@/lib/db/user";
import type { CounterProduct } from "@/lib/counter";
import { loadProducts } from "../products/data";
import { CounterScreen } from "./counter-screen";

export const metadata = { title: "Counter sale · Morekisi" };

export default async function CounterPage() {
  const { current } = await getSession();
  const db = await userClient();
  const [rows, customers] = await Promise.all([
    loadProducts(current.businessId, false),
    db.from("customers").select("id, name, phone").eq("business_id", current.businessId).order("name").limit(5000),
  ]);

  const products: CounterProduct[] = rows
    .filter((p) => p.active)
    .map((p) => ({
      id: p.id,
      name: p.name,
      sku: p.sku,
      barcode: p.barcode,
      unit: p.unit,
      price: p.sell_price,
      available: p.available,
      trackStock: p.track_stock,
    }));

  return (
    <CounterScreen
      products={products}
      customers={(customers.data ?? []).map((c) => ({ id: c.id, name: c.name, phone: c.phone }))}
      canLinkBarcodes={hasRole(current.role, "manager")}
      country={current.country}
      businessId={current.businessId}
      generatedAt={new Date().toISOString()}
    />
  );
}
