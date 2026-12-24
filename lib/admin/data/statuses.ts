import "server-only";

/**
 * Provider-truthful status vocabularies, copied from each table's CHECK
 * constraint. Statuses are NEVER merged across providers and an in-flight or
 * accepted state is never labelled as published or delivered.
 *
 * Groups (for colour and ordering only):
 *   waiting   — queued in Voom, nothing sent yet
 *   action    — blocked on the customer (permission, declaration, media)
 *   in_flight — handed to a worker or provider; outcome not known
 *   accepted  — provider accepted the request; NOT proof of publication/delivery
 *   confirmed — provider-confirmed published / delivered / completed
 *   failed    — stopped with an error code
 *   closed    — cancelled or skipped
 */
export type StatusGroup = "waiting" | "action" | "in_flight" | "accepted" | "confirmed" | "failed" | "closed";
export type StatusDef = { status: string; label: string; group: StatusGroup };

const def = (status: string, label: string, group: StatusGroup): StatusDef => ({ status, label, group });

export const STATUS_VOCABULARY = {
  instagram_publish_queue: [
    def("scheduled", "Scheduled", "waiting"),
    def("waiting_for_media", "Waiting for media", "action"),
    def("permission_required", "Permission required", "action"),
    def("publishing", "Publishing (not yet confirmed)", "in_flight"),
    def("published", "Published", "confirmed"),
    def("failed", "Failed", "failed"),
    def("cancelled", "Cancelled", "closed"),
  ],
  instagram_publish_jobs: [
    def("pending_confirmation", "Pending confirmation", "action"),
    def("scheduled", "Scheduled", "waiting"),
    def("processing", "Processing (not yet confirmed)", "in_flight"),
    def("published", "Published", "confirmed"),
    def("failed", "Failed", "failed"),
    def("cancelled", "Cancelled", "closed"),
  ],
  tiktok_publish_queue: [
    def("scheduled", "Scheduled", "waiting"),
    def("waiting_for_media", "Waiting for media", "action"),
    def("needs_declaration", "Needs declaration", "action"),
    def("permission_required", "Permission required", "action"),
    def("posting", "Posting (not yet confirmed)", "in_flight"),
    def("provider_processing", "TikTok processing (not yet published)", "in_flight"),
    def("published", "Published (PUBLISH_COMPLETE)", "confirmed"),
    def("failed", "Failed", "failed"),
    def("cancelled", "Cancelled", "closed"),
  ],
  youtube_publish_queue: [
    def("scheduled", "Scheduled", "waiting"),
    def("waiting_for_media", "Waiting for media", "action"),
    def("needs_declaration", "Needs declaration", "action"),
    def("permission_required", "Permission required", "action"),
    def("uploading", "Uploading (not yet confirmed)", "in_flight"),
    def("provider_processing", "YouTube processing (not yet published)", "in_flight"),
    def("published", "Published", "confirmed"),
    def("failed", "Failed", "failed"),
    def("cancelled", "Cancelled", "closed"),
  ],
  linkedin_publish_queue: [
    def("scheduled", "Scheduled", "waiting"),
    def("permission_required", "Permission required", "action"),
    def("claimed", "Claimed (nothing sent yet)", "in_flight"),
    def("submitting", "Submitting (not yet confirmed)", "in_flight"),
    def("uncertain", "Outcome unknown (never resent automatically)", "in_flight"),
    def("published", "Published", "confirmed"),
    def("failed", "Failed", "failed"),
    def("cancelled", "Cancelled", "closed"),
  ],
  postonce_tiktok_publish_queue: [
    def("scheduled", "Scheduled", "waiting"),
    def("waiting_for_media", "Waiting for media", "action"),
    def("needs_declaration", "Needs declaration", "action"),
    def("reconnect_required", "Reconnect required", "action"),
    def("sending", "Sending (not yet confirmed)", "in_flight"),
    def("send_uncertain", "Send outcome unknown (never resent automatically)", "in_flight"),
    def("unresolved", "Unresolved (needs a person)", "in_flight"),
    def("provider_processing", "TikTok processing (not yet published)", "in_flight"),
    def("published", "Published", "confirmed"),
    def("failed", "Failed", "failed"),
    def("cancelled", "Cancelled", "closed"),
  ],
  voom_email_flow_step_runs: [
    def("scheduled", "Scheduled", "waiting"),
    def("sending", "Sending (not yet accepted)", "in_flight"),
    def("accepted", "Accepted by provider (not confirmed delivered)", "accepted"),
    def("delivered", "Delivered (provider-confirmed)", "confirmed"),
    def("failed", "Failed", "failed"),
    def("skipped", "Skipped", "closed"),
  ],
  campaign_sends: [
    def("queued", "Queued", "waiting"),
    def("sending", "Sending (not yet accepted)", "in_flight"),
    def("accepted", "Accepted by provider (not confirmed delivered)", "accepted"),
    def("delivered", "Delivered (provider-confirmed)", "confirmed"),
    def("failed", "Failed", "failed"),
    def("skipped", "Skipped", "closed"),
  ],
  mara_media_generations: [
    def("pending_confirmation", "Pending confirmation", "action"),
    def("queued", "Queued", "waiting"),
    def("generating", "Generating", "in_flight"),
    def("processing", "Provider processing", "in_flight"),
    def("completed", "Completed", "confirmed"),
    def("failed", "Failed", "failed"),
    def("cancelled", "Cancelled", "closed"),
  ],
  mara_tool_runs: [
    def("started", "Started", "in_flight"),
    def("pending_confirmation", "Pending confirmation", "action"),
    def("succeeded", "Succeeded", "confirmed"),
    def("failed", "Failed", "failed"),
    def("rejected", "Rejected", "closed"),
  ],
  voom_email_flows: [
    def("draft", "Draft", "waiting"),
    def("active", "Active", "confirmed"),
    def("paused", "Paused", "action"),
    def("archived", "Archived", "closed"),
  ],
} as const satisfies Record<string, readonly StatusDef[]>;

export type VocabularyKey = keyof typeof STATUS_VOCABULARY;

export type StatusCount = StatusDef & { count: number };

/**
 * Every known status in vocabulary order (zeros included, so absence is
 * visible), plus any unexpected value flagged as `unrecognized`.
 */
export function statusCounts(vocabulary: VocabularyKey, counts: Record<string, number>): StatusCount[] {
  const known = STATUS_VOCABULARY[vocabulary] as readonly StatusDef[];
  const rows: StatusCount[] = known.map((entry) => ({ ...entry, count: counts[entry.status] ?? 0 }));
  const unknown = Object.entries(counts).filter(([status]) => !known.some((entry) => entry.status === status));
  const unknownTotal = unknown.reduce((sum, [, count]) => sum + count, 0);
  if (unknownTotal > 0) rows.push({ status: "unrecognized", label: "Unrecognized status", group: "failed", count: unknownTotal });
  return rows;
}

export function statusesIn(vocabulary: VocabularyKey, groups: readonly StatusGroup[]): string[] {
  return (STATUS_VOCABULARY[vocabulary] as readonly StatusDef[]).filter((entry) => groups.includes(entry.group)).map((entry) => entry.status);
}

export function labelFor(vocabulary: VocabularyKey, status: unknown): { label: string; group: StatusGroup } {
  const entry = (STATUS_VOCABULARY[vocabulary] as readonly StatusDef[]).find((candidate) => candidate.status === status);
  return entry ? { label: entry.label, group: entry.group } : { label: "Unrecognized status", group: "failed" };
}
