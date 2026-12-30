import { workOnNextFilm } from "@/lib/creative/studio/customer";
import { serverRenderer } from "@/lib/creative/studio/render";
import { defaultStudioDeps } from "@/lib/creative/studio/runner";
import { bearerMatches } from "@/utils/bearer-auth";
import { logWorkerFailure } from "@/utils/worker-diagnostics";

export const runtime = "nodejs";
export const maxDuration = 800;
export const dynamic = "force-dynamic";

/**
 * Goes on with customers' films when nobody has the page open. It can't start
 * or approve one, and does nothing while films for customers are switched off.
 */
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return Response.json({ error: "Not configured." }, { status: 503 });
  if (!bearerMatches(request, secret)) return Response.json({ error: "Unauthorized." }, { status: 401 });
  try { return Response.json(await workOnNextFilm({ ...defaultStudioDeps(), renderer: serverRenderer }, 400_000)); }
  catch (error) { logWorkerFailure("creative-studio", error); return Response.json({ error: "Films could not be continued." }, { status: 500 }); }
}
