/**
 * Phase 4B editor state model (UX rules 4 and 9).
 *
 * Pure, browser-safe functions that map a draft's stored state to the ladder
 * position and the one-line "what happens next" guidance every editor shows.
 * No React, no I/O, no policy: the server keeps ownership of approval,
 * scheduling and publishing rules — this only explains them.
 */

/** Shared Instagram ladder. */
export const PUBLISH_LADDER = ["Draft", "Approved", "Scheduled", "Publishing", "Published"] as const;

/** LinkedIn's queue words its own ladder (its worker confirms each step). */
export const LINKEDIN_LADDER = ["Draft", "Approved", "Scheduled", "Submitting", "Published"] as const;

/** Where the Instagram post sits on the ladder. Approval-cancelled posts stay at Draft. */
export function postLadderStep(input: { internalState: string; approvalCancelled?: boolean }): number {
  if (input.approvalCancelled) return 0;
  switch (input.internalState) {
    case "approved":
      return 1;
    case "scheduled_internal":
    case "ready_to_publish":
      return 2;
    default:
      return 0;
  }
}

export interface PostNextStepInput {
  internalState: string;
  approvalCancelled: boolean;
  dirty: boolean;
  busy: string | null;
  scheduled: boolean;
  /**
   * True only when the Instagram channel is confirmed connected. Anything
   * else (false, null, undefined = still checking or unavailable) must never
   * trigger an auto-publish claim — the customer is told the real next step:
   * connect Instagram in Settings → Channels.
   */
  channelConnected?: boolean | null;
}

/** One sentence that names the state and the next action (UX rules 4 and 9). */
export function postEditorNextStep(input: PostNextStepInput): string {
  if (input.busy === "save") return "Saving your changes…";
  if (input.busy === "approve") return "Approving…";
  if (input.busy === "upload") return "Storing your file privately…";
  if (input.busy) return "Working…";
  if (input.approvalCancelled) {
    return "Approval was cancelled — this post cannot publish. Keep editing and saving it, then create a new post from Create when you want to publish.";
  }
  if (input.dirty) {
    return "You have unsaved changes. Save Draft keeps them; Save and approve stores this exact version for publishing.";
  }
  // Auto-publish wording only for a confirmed connection — never claim Voom
  // will publish while the channel is disconnected, unavailable or unproven.
  const canAutoPublish = input.channelConnected === true;
  if (input.internalState === "approved" || input.internalState === "scheduled_internal" || input.internalState === "ready_to_publish") {
    if (input.scheduled) {
      return canAutoPublish
        ? "Approved and scheduled. Voom publishes automatically at the time above — reschedule or cancel approval any time."
        : "Approved and scheduled. Connect Instagram in Settings → Channels so Voom can publish it at the time above — or cancel approval to keep editing.";
    }
    return canAutoPublish
      ? "Approved without a date. Pick a time above to publish automatically, or cancel approval to keep editing freely."
      : "Approved without a date. Pick a time above, then connect Instagram in Settings → Channels so Voom can publish it.";
  }
  if (input.scheduled) {
    return canAutoPublish
      ? "Ready to approve. Approving saves this version; Voom publishes at the time above — never before you approve."
      : "Ready to approve. Approving saves this version. Connect Instagram in Settings → Channels so Voom can publish it at the time above — never before you approve.";
  }
  return canAutoPublish
    ? "Ready to approve. Approving saves this version; add a date above to publish automatically later."
    : "Ready to approve. Approving saves this version; add a date above, then connect Instagram in Settings → Channels so Voom can publish it.";
}

/** Where a TikTok/YouTube draft sits on the shared ladder. */
export function socialLadderStep(input: { effectiveState: string; status: string }): number {
  const state = input.effectiveState;
  if (state === "published") return 4;
  if (
    state === "submitting" || state === "posting" || state === "uploading" ||
    state === "provider_processing" || state === "send_uncertain" || state === "unresolved"
  ) return 3;
  if (state === "scheduled") return 2;
  return input.status === "approved" ? 1 : 0;
}

export interface SocialNextStepInput {
  channel: "tiktok" | "youtube";
  channelName: string;
  dirty: boolean;
  busy: boolean;
  uploading: boolean;
  locked: boolean;
  hasAsset: boolean;
  status: string;
  effectiveState: string;
  scheduleError?: string;
}

export function socialEditorNextStep(input: SocialNextStepInput): string {
  if (input.busy) return "Saving…";
  if (input.uploading) return "Uploading your video privately…";
  if (input.effectiveState === "published") {
    return `Published — ${input.channelName} confirmed it. Nothing more to do here.`;
  }
  if (
    input.effectiveState === "submitting" || input.effectiveState === "posting" ||
    input.effectiveState === "uploading" || input.effectiveState === "provider_processing"
  ) return `Voom is publishing to ${input.channelName}… you can keep this window open.`;
  if (input.effectiveState === "send_uncertain" || input.effectiveState === "unresolved") {
    return "Voom is checking with the platform whether this went out. Nothing will be sent twice.";
  }
  if (input.scheduleError) return `Fix the schedule first: ${input.scheduleError}`;
  if (input.locked) return "This post is locked while the platform finishes — Voom never resends it.";
  if (input.dirty) return "You have unsaved changes — save them before posting or approving.";
  if (input.channel === "tiktok" && !input.hasAsset) return "Attach a video to enable Post to TikTok.";
  if (input.status === "approved") {
    return input.channel === "youtube"
      ? "Approved. Voom uploads at the scheduled time; Published appears only after YouTube confirms."
      : "Approved. Choose Post to TikTok to review the account, privacy and disclosures, then confirm.";
  }
  return input.channel === "youtube"
    ? "Save your changes, then approve to queue this video."
    : "Save your changes, then choose Post to TikTok to review and confirm.";
}

/** Where a LinkedIn text post sits on its ladder. */
export function linkedinLadderStep(input: { jobStatus: string | null; status: string }): number {
  const job = input.jobStatus;
  if (job === "published") return 4;
  if (job === "claimed" || job === "submitting") return 3;
  if (job === "scheduled") return 2;
  return input.status === "approved" ? 1 : 0;
}
