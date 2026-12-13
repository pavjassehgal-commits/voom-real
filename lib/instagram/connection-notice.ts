import { instagramPublishReadiness } from "./publish-readiness.ts";

export type InstagramNoticeKind = "not_connected" | "expired" | "revoked" | "permission_required" | "reconnect";

export interface InstagramConnectionNotice {
  kind: InstagramNoticeKind;
  message: string;
}

const DAY = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

function expiryDay(value: string | null | undefined): string | null {
  if (!value) return null;
  const time = Date.parse(value);
  return Number.isFinite(time) ? DAY.format(new Date(time)) : null;
}

/**
 * One cause-specific sentence for an Instagram connection that cannot publish.
 *
 * Display only: the decision itself is `instagramPublishReadiness()`, which this calls and never
 * overrides. An expired sign-in is never described as a permission problem, and only a connection
 * whose stored scopes lack publishing is told to allow publishing. Returns null when ready.
 */
export function instagramConnectionNotice(connection: {
  status: string;
  scopes: readonly string[];
  tokenExpiresAt?: string | null;
} | null, now: Date = new Date()): InstagramConnectionNotice | null {
  const readiness = instagramPublishReadiness(connection, now);
  switch (readiness) {
    case "ready":
      return null;
    case "missing":
      return { kind: "not_connected", message: "Instagram isn't connected. Connect Instagram to publish." };
    case "expired": {
      const day = expiryDay(connection?.tokenExpiresAt);
      return { kind: "expired", message: `Instagram sign-in expired${day ? ` on ${day}` : ""}. Reconnect Instagram to resume scheduled publishing.` };
    }
    case "permission_required":
      return { kind: "permission_required", message: "Instagram hasn't granted Voom permission to publish. Reconnect Instagram and allow publishing content." };
    case "disconnected":
      if (connection?.status === "revoked") return { kind: "revoked", message: "Voom's access was removed in Instagram. Reconnect Instagram to resume scheduled publishing." };
      if (connection?.status === "disconnected") return { kind: "not_connected", message: "Instagram is disconnected. Connect Instagram to publish." };
      return { kind: "reconnect", message: "The Instagram connection stopped working. Reconnect Instagram to resume scheduled publishing." };
  }
}
