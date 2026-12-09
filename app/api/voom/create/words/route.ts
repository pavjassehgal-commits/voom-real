import { z } from "zod";
import { json, sameOrigin } from "@/lib/linkedin/http";
import { draftOneOffWords, OneOffWordsError } from "@/lib/voom/create/one-off-words";
import { ONE_OFF_TOPIC_MAX } from "@/lib/voom/create/one-off";
import { getCurrentUser } from "@/lib/voom/server-data";
import { createAdminClient } from "@/utils/supabase/admin";

export const runtime = "nodejs";

const input = z.object({
  kind: z.enum(["instagram_post", "reel", "story", "linkedin_text", "tiktok_video", "youtube_short", "youtube_video"]),
  topic: z.string().trim().min(1).max(ONE_OFF_TOPIC_MAX),
}).strict();

/**
 * Track A8a — MARA drafts the words for one post outside the plan.
 * Returns words only: no draft is written, no credit is reserved or spent and
 * no picture is made. The browser then creates the draft through the existing
 * create routes with an id it chose, so a retry cannot make a duplicate.
 */
export async function POST(request: Request) {
  const user = await getCurrentUser();
  if (!user) return json({ error: "Please log in again." }, 401);
  if (!sameOrigin(request)) return json({ error: "That request was not valid." }, 403);
  const parsed = input.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return json({ error: `Choose where it goes and describe it in up to ${ONE_OFF_TOPIC_MAX} characters.` }, 400);
  try {
    const words = await draftOneOffWords(createAdminClient(), user.id, parsed.data);
    return json({ words, message: "MARA's words only. Nothing was created yet and no credits were used." });
  } catch (reason) {
    if (reason instanceof OneOffWordsError) return json({ error: reason.message }, reason.status);
    return json({ error: "MARA couldn't draft this right now. Nothing was created and no credits were used." }, 503);
  }
}
