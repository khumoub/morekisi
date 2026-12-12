import { getSession, hasRole } from "@/lib/auth/session";
import { userClient } from "@/lib/db/user";
import type { CounterProduct } from "@/lib/counter";
import { loadProducts } from "../products/data";
import { CounterScreen } from "./counter-screen";

export const metadata = { title: "Counter sale · Morekisi" };

export default async function CounterPage() {
  const { current } = await getSession();
  const db = await userClient();
  const manager = hasRole(current.role, "manager");
  const [rows, customers, shop] = await Promise.all([
    loadProducts(current.businessId, false),
    db.from("customers").select("id, name, phone, trade").eq("business_id", current.businessId).order("name").limit(5000),
    db.from("businesses").select("max_discount_bp").eq("id", current.businessId).single(),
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
      tradePrice: p.trade_price,
      available: p.available,
      trackStock: p.track_stock,
    }));

  return (
    <CounterScreen
      products={products}
      customers={(customers.data ?? []).map((c) => ({ id: c.id, name: c.name, phone: c.phone, trade: c.trade }))}
      canLinkBarcodes={manager}
      maxDiscountBp={manager ? null : Number(shop.data?.max_discount_bp ?? 0)}
      country={current.country}
      businessId={current.businessId}
      generatedAt={new Date().toISOString()}
    />
  );
}
