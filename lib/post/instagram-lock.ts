import "server-only";
import type { createAdminClient } from "@/utils/supabase/admin";
import { getQueueItemForDraft, mayAlreadyBeOnInstagram } from "@/lib/instagram/publish-queue";
import { POST_ALREADY_PUBLISHED, POST_ALREADY_SUBMITTED, POST_PUBLISHING } from "./approval-safety";

type AdminClient = ReturnType<typeof createAdminClient>;

/**
 * Refuses a change to a post Instagram has, is receiving, or may already have.
 * Editing one would drop its approval and calendar record while the live post
 * stays up, and a later approval could send it twice. Throws when the queue
 * cannot be read: an unknown state is never treated as unsent.
 */
export async function assertPostNotOnInstagram(admin: AdminClient, ownerId: string, draftId: string): Promise<void> {
  const row = await getQueueItemForDraft(admin, ownerId, draftId);
  if (row?.status === "published" || row?.instagram_media_id) throw new Error(POST_ALREADY_PUBLISHED);
  if (row?.status === "publishing") throw new Error(POST_PUBLISHING);
  if (mayAlreadyBeOnInstagram(row)) throw new Error(POST_ALREADY_SUBMITTED);
}
