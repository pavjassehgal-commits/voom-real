/**
 * Which TikTok connection message a draft screen shows. Pure and client-safe:
 * no config, credentials or I/O. The server reads the inputs
 * (readPostOnceTikTokConnectionForNotice in ./connect.ts) and passes the
 * resulting notice to the page.
 *
 * Direct TikTok readiness is the existing, unchanged signal. PostOnce only
 * ever replaces the "TikTok isn't connected" warning, and only when the
 * owner's PostOnce connection row was read and says "connected". It never
 * makes direct TikTok, or any other platform, look connected.
 */

/** The owner's PostOnce TikTok connection as read for display. */
export type PostOnceNoticeConnection =
  | { state: "connected"; username: string | null }
  | { state: "not_connected" }
  /** PostOnce is not configured for this deployment. */
  | { state: "unavailable" }
  /** The connection could not be read: never treated as connected. */
  | { state: "unreadable" };

export type TikTokConnectionNotice =
  /** Direct TikTok is connected: no warning (unchanged behaviour). */
  | { kind: "direct" }
  /** Direct TikTok is not connected, but PostOnce is. */
  | { kind: "postonce"; username: string | null }
  /** Neither is (or PostOnce could not be verified): the existing warning. */
  | { kind: "not_connected" }
  /** Direct readiness itself was unreadable: no claim either way (unchanged behaviour). */
  | { kind: "unknown" };

export function tikTokConnectionNotice(input: {
  directConnected: boolean | null | undefined;
  postOnce: PostOnceNoticeConnection | null | undefined;
}): TikTokConnectionNotice {
  if (input.directConnected === true) return { kind: "direct" };
  if (input.directConnected !== false) return { kind: "unknown" };
  const postOnce = input.postOnce;
  if (postOnce?.state === "connected") return { kind: "postonce", username: postOnce.username };
  return { kind: "not_connected" };
}

/** Provider-specific wording; never implies direct TikTok is connected. */
export function postOnceTikTokNoticeText(username: string | null): string {
  const handle = typeof username === "string" ? username.trim().replace(/^@+/, "") : "";
  const who = handle ? ` as @${handle}` : "";
  return `Connected through PostOnce${who}. Voom’s direct TikTok connection is not configured.`;
}
