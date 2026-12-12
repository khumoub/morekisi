import { COUNTRIES, type Country, type Currency } from "@/lib/countries";
import type { Context } from "./types";

/** The business's country pack (Botswana when not given, e.g. in older tests). */
export const countryOf = (ctx: Pick<Context, "business">): Country => ctx.business.country ?? COUNTRIES.BW;
/** The currency of the business this message is for. */
export const curOf = (ctx: Pick<Context, "business">): Currency => countryOf(ctx).currency;
