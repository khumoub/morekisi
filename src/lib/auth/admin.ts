import "server-only";
import { notFound, redirect } from "next/navigation";
import { userClient } from "@/lib/db/user";
import { isPlatformAdmin } from "@/lib/billing/access";

/** Morekisi staff who run the platform (PLATFORM_ADMIN_PHONES). Everyone else gets a 404. */
export async function requirePlatformAdmin(): Promise<{ phone: string; label: string }> {
  const db = await userClient();
  const {
    data: { user },
  } = await db.auth.getUser();
  if (!user) redirect("/login?next=/admin");
  const phone = user.phone ? `+${user.phone.replace(/^\+/, "")}` : null;
  if (!isPlatformAdmin(phone)) notFound();
  return { phone: phone!, label: `admin ${phone}` };
}
