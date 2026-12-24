const APPROVAL_CONTENT_CHANGED = "approval_content_changed";
export const POST_ALREADY_SUBMITTED = "post_already_submitted";
export const POST_ALREADY_PUBLISHED = "post_already_published";
export const POST_PUBLISHING = "post_publishing";
export const POST_MEDIA_UNPUBLISHABLE = "post_media_unpublishable";

export function approvalErrorCode(message: string): string {
  return [APPROVAL_CONTENT_CHANGED, POST_ALREADY_SUBMITTED, POST_ALREADY_PUBLISHED, POST_PUBLISHING, "approval_version_revoked", "approval_schedule_expired", "approval_invalid_state", "approval_queue_cancelled", "approval_timezone_unavailable", "approval_incomplete"]
    .find((code) => message.includes(code)) ?? "post_approve_failed";
}
export function approvalConflictMessage(code: string): string | null {
  if (code === APPROVAL_CONTENT_CHANGED) return "This content changed after you reviewed it. Nothing was approved. Review the latest version and approve again.";
  if (code === POST_ALREADY_PUBLISHED) return "This post is already on Instagram, so it can't be changed or cancelled here. Nothing was changed. Edit or remove it in the Instagram app.";
  if (code === POST_PUBLISHING) return "Instagram is publishing this post right now, so it can't be changed or cancelled. Nothing was changed. Refresh in a minute to see the result.";
  if (code === POST_ALREADY_SUBMITTED) return "Instagram may already have this post, so Voom won't send it again. Check your Instagram account first. If it isn't there, create a new post.";
  if (code === POST_MEDIA_UNPUBLISHABLE) return "Instagram can't publish this file type, so nothing was approved. Replace it with a JPEG or PNG picture, or an MP4 video, then approve again.";
  if (code === "approval_schedule_expired") return "This schedule has expired. Nothing was approved. Choose a future time with Change time or Edit, then review and approve again.";
  if (code === "approval_version_revoked") return "This version was cancelled, rejected or expired. Save a new content or schedule version, review the complete post and approve it again.";
  if (code === "approval_queue_cancelled") return "Publishing was cancelled. Changing the time cannot resume it. Open the platform editor, review the content and explicitly approve again.";
  if (code === "approval_invalid_state") return "This approval is no longer available. Refresh and review the current item before continuing.";
  if (code === "approval_timezone_unavailable") return "Your business timezone could not be verified. Nothing was approved. Check your business settings and retry.";
  if (code === "approval_incomplete") return "Review the complete content with its image or video before approving.";
  return null;
}
