import { getCurrentUser } from "@/lib/voom/server-data";
import { listPictureVersions } from "@/lib/post/versions";
import { createAdminClient } from "@/utils/supabase/admin";

export const runtime = "nodejs";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * Wave 2.3 version strip. Read-only: lists the signed-in owner's picture
 * versions for one post. It never changes the post, its approval or credits.
 */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) return Response.json({ error: "Please log in again." }, { status: 401 });
  const { id } = await params;
  if (!UUID_RE.test(id)) return Response.json({ error: "That post was not found." }, { status: 404 });
  try {
    const result = await listPictureVersions(createAdminClient(), user.id, id);
    if (!result) return Response.json({ error: "That post was not found." }, { status: 404 });
    return Response.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return Response.json({ error: "Picture versions couldn't load. The post itself is unchanged." }, { status: 503 });
  }
}
