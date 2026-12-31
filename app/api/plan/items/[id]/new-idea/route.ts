import { z } from "zod";
import { consumeAiRateLimit, rateLimitedResponse } from "@/lib/rate-limit";
import { getCurrentUser } from "@/lib/voom/server-data";
import { regeneratePlanIdea } from "@/lib/voom/workflow/new-idea";
import { WordsError } from "@/lib/voom/workflow/words-service";
import { createAdminClient } from "@/utils/supabase/admin";

export const runtime = "nodejs";
// MARA may write twice: once, and once more when the words do not suit the day.
export const maxDuration = 300;

const requestSchema = z.object({ version: z.number().int().positive() }).strict();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** "New idea from MARA" for one Plan post. Words only; see lib/voom/workflow/new-idea.ts. */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) return Response.json({ error: "Please log in again." }, { status: 401 });
  if (request.headers.get("X-VOOM-Owner") !== user.id) return Response.json({ error: "Your account changed. Reload your Plan." }, { status: 409 });
  const { id } = await params;
  if (!UUID.test(id)) return Response.json({ error: "Plan item not found." }, { status: 404 });
  const parsed = requestSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "Refresh your Plan and try again." }, { status: 400 });
  if (!(await consumeAiRateLimit(user.id, "plan_new_idea"))) return rateLimitedResponse();
  try {
    return Response.json({ ownerId: user.id, ...(await regeneratePlanIdea(createAdminClient(), user.id, id, parsed.data.version)) }, { headers: { "Cache-Control": "no-store" } });
  } catch (reason) {
    const known = reason instanceof WordsError;
    return Response.json({ error: known ? reason.message : "MARA could not finish a new idea. Refresh to see your post before trying again." }, { status: known ? reason.status : 503 });
  }
}
