import { handleApi } from "@/lib/api/handler";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The Morekisi API: see src/lib/api/handler.ts and /developers. */
type Params = { params: Promise<{ path: string[] }> };
const handle = async (req: Request, { params }: Params) => handleApi(req, (await params).path);

export const GET = handle;
export const POST = handle;
export const PATCH = handle;
export const PUT = handle;
export const DELETE = handle;
