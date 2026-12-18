/**
 * Which TikTok connection message a draft screen shows. Pure and client-safe:
 * no config, credentials or I/O. Server callers read the inputs via
 * `isPostOnceTikTokAvailable`, `readPostOnceTikTokSummary` and
 * `hasPostOnceTikTokRelease` and pass the resulting notice to the page.
 *
 * Direct TikTok readiness is the existing, unchanged signal. PostOnce only
 * ever counts as ready to publish when PostOnce adapter/routing is enabled,
 * the owner's connection row is "connected", AND the workspace holds an active
 * (non-revoked) release row. It never makes direct TikTok, or any other
 * platform, look connected, and distinguishes direct TikTok being unconfigured
 * from configured-but-not-connected.
 */

/** The owner's PostOnce TikTok connection as read for display. */
export type PostOnceNoticeConnection =
  | { state: "connected"; username: string | null }
  /** A connection row exists, but this workspace has no active (non-revoked) release. */
  | { state: "inactive"; username: string | null }
  /** Release is active, but the PostOnce TikTok connection needs reconnection. */
  | { state: "reconnect_required"; username: string | null }
  | { state: "not_connected" }
  /** PostOnce adapter/routing is disabled or unconfigured (or no business row). */
  | { state: "unavailable" }
  /** The connection or business could not be read: never treated as connected. */
  | { state: "unreadable" };

export type TikTokConnectionNotice =
  /** Direct TikTok is connected: no warning (unchanged behaviour). */
  | { kind: "direct" }
  /** Direct TikTok is not connected, and PostOnce is enabled, connected and actively released. */
  | { kind: "postonce"; username: string | null; directConfigured: boolean | null }
  /** Direct TikTok is not connected; PostOnce row exists, but workspace publishing is not active yet (missing/revoked release). */
  | { kind: "postonce_inactive"; username: string | null; directConfigured: boolean | null }
  /** Direct TikTok is not connected; PostOnce release is active, but TikTok needs reconnection. */
  | { kind: "postonce_reconnect"; username: string | null; directConfigured: boolean | null }
  /** Neither is connected/active (disconnected, disabled adapter/routing, or unreadable). */
  | {
      kind: "not_connected";
      directConfigured: boolean | null;
      postOnceState: "not_connected" | "unavailable" | "unreadable";
      postOnceEligible: boolean;
    }
  /** Direct readiness itself was unreadable: no claim either way (unchanged behaviour). */
  | { kind: "unknown" };

export function tikTokConnectionNotice(input: {
  directConnected: boolean | null | undefined;
  directConfigured?: boolean | null | undefined;
  postOnce: PostOnceNoticeConnection | null | undefined;
  /** Result of `hasPostOnceTikTokRelease`. Fails closed unless strictly `true`. */
  postOnceReleased?: boolean | null | undefined;
  /** Result of `isPostOnceTikTokAvailable` (adapter + routing + redirect URL). */
  postOnceAvailable?: boolean | null | undefined;
}): TikTokConnectionNotice {
  if (input.directConnected === true) return { kind: "direct" };
  if (input.directConnected !== false) return { kind: "unknown" };
  const directConfigured = typeof input.directConfigured === "boolean" ? input.directConfigured : null;
  const postOnce = input.postOnce;
  const available = input.postOnceAvailable === false ? false : postOnce != null && postOnce.state !== "unavailable";
  const released = input.postOnceReleased === true;

  if (!available || !postOnce || postOnce.state === "unavailable") {
    return { kind: "not_connected", directConfigured, postOnceState: "unavailable", postOnceEligible: false };
  }
  if (postOnce.state === "unreadable") {
    return { kind: "not_connected", directConfigured, postOnceState: "unreadable", postOnceEligible: false };
  }
  if (postOnce.state === "inactive") {
    return { kind: "postonce_inactive", username: postOnce.username, directConfigured };
  }
  if (postOnce.state === "reconnect_required") {
    return released
      ? { kind: "postonce_reconnect", username: postOnce.username, directConfigured }
      : { kind: "postonce_inactive", username: postOnce.username, directConfigured };
  }
  if (postOnce.state === "connected") {
    return released
      ? { kind: "postonce", username: postOnce.username, directConfigured }
      : { kind: "postonce_inactive", username: postOnce.username, directConfigured };
  }
  return { kind: "not_connected", directConfigured, postOnceState: "not_connected", postOnceEligible: released };
}

function formatHandle(username: string | null): string {
  const handle = typeof username === "string" ? username.trim().replace(/^@+/, "") : "";
  return handle ? ` as @${handle}` : "";
}

/** Distinguishes unconfigured direct TikTok from configured-but-not-connected. */
export function directTikTokStatusSentence(directConfigured: boolean | null | undefined): string {
  if (directConfigured === true) return "Voom’s direct TikTok connection is configured, but not connected.";
  if (directConfigured === false) return "Voom’s direct TikTok connection is not configured.";
  return "Voom’s direct TikTok account is not connected.";
}

/** Provider-specific wording; never implies direct TikTok is connected. */
export function postOnceTikTokNoticeText(username: string | null, directConfigured: boolean | null | undefined = null): string {
  return `Connected through PostOnce${formatHandle(username)}. ${directTikTokStatusSentence(directConfigured)}`;
}

/** Wording when a PostOnce connection exists, but publishing is not active (missing or revoked release). */
export function postOnceInactiveNoticeText(username: string | null, directConfigured: boolean | null | undefined = null): string {
  return `Connected through PostOnce${formatHandle(username)}, but TikTok publishing through PostOnce is not active for this workspace yet. ${directTikTokStatusSentence(directConfigured)}`;
}

/** Wording when PostOnce is active for the workspace, but the TikTok connection needs reconnection. */
export function postOnceReconnectNoticeText(username: string | null, directConfigured: boolean | null | undefined = null): string {
  return `Your PostOnce TikTok connection${formatHandle(username)} needs to be reconnected before Voom can publish. ${directTikTokStatusSentence(directConfigured)}`;
}

/** Wording when neither direct TikTok nor an active PostOnce connection is available. */
export function tikTokNotConnectedNoticeText(
  notice: Extract<TikTokConnectionNotice, { kind: "not_connected" }>,
): string {
  if (notice.directConfigured === true) {
    if (notice.postOnceEligible) {
      return "Voom’s direct TikTok connection is configured, but not connected. Connect your TikTok account directly or through PostOnce to publish.";
    }
    return "Voom’s direct TikTok connection is configured, but not connected. Connect your TikTok account to publish.";
  }
  if (notice.directConfigured === false) {
    if (notice.postOnceEligible) {
      return "Voom’s direct TikTok connection is not configured. Connect TikTok through PostOnce to publish.";
    }
    if (notice.postOnceState === "unavailable") {
      return "Voom’s direct TikTok connection is not configured, and PostOnce publishing is not enabled on this server yet.";
    }
    if (notice.postOnceState === "unreadable") {
      return "Voom’s direct TikTok connection is not configured, and your PostOnce connection status could not be verified.";
    }
    return "Voom’s direct TikTok connection is not configured, and TikTok publishing through PostOnce is not active for this workspace yet.";
  }
  return "You can still prepare and approve this post, but Voom can’t publish it until the account is connected.";
}

/** Whether connecting or reconnecting TikTok is actually offered from /app/tiktok. */
export function canConnectTikTok(notice: TikTokConnectionNotice | null | undefined): boolean {
  if (!notice || notice.kind === "direct" || notice.kind === "postonce" || notice.kind === "unknown") return false;
  if (notice.kind === "postonce_reconnect") return true;
  if (notice.kind === "postonce_inactive") return notice.directConfigured === true;
  return notice.directConfigured !== false || notice.postOnceEligible;
}
