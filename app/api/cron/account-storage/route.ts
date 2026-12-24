import { eraseDeletedAccountStorage } from "@/lib/account/storage-erasure";
import { bearerMatches } from "@/utils/bearer-auth";
import { createAdminClient } from "@/utils/supabase/admin";
import { logWorkerFailure } from "@/utils/worker-diagnostics";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** Hourly (vercel.json): removes the stored files of accounts that were deleted. */
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return Response.json({ error: "Account storage cleanup is not configured." }, { status: 503 });
  if (!bearerMatches(request, secret)) return Response.json({ error: "Unauthorized." }, { status: 401 });
  try {
    const result = await eraseDeletedAccountStorage(createAdminClient());
    if (result.failed) logWorkerFailure("account-storage", new Error("account_storage_partly_failed"));
    return Response.json(result, { status: result.failed ? 503 : 200, headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    logWorkerFailure("account-storage", error);
    return Response.json({ error: "Account storage cleanup could not complete safely." }, { status: 503 });
  }
}

export const POST = GET;
