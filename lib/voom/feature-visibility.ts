/** Customer discovery only. Never use this switch as authorization or filter saved data.
 * NEXT_PUBLIC values are fixed at build time; rebuild to change all surfaces together.
 */
export type DeferredFeature = "email" | "campaigns" | "contacts" | "youtube";
export const DEFERRED_FEATURES_VISIBLE = process.env.NEXT_PUBLIC_VOOM_DEFERRED_FEATURES === "1";

export function featureVisible(feature: DeferredFeature, ownedHistory = false, enabled = DEFERRED_FEATURES_VISIBLE): boolean {
  // Existing channel owners retain management/selection access, including disconnected history.
  return enabled || ((feature === "youtube" || feature === "email") && ownedHistory);
}

export function discoveryHrefVisible(href: string, enabled = DEFERRED_FEATURES_VISIBLE): boolean {
  if (/^\/app\/(campaigns|contacts)(?:[/?#]|$)/.test(href)) return enabled;
  return true; // Legacy routes still resolve; this only filters discovery links.
}

/** Keep already selected channels editable; never mutate/filter the saved selection. */
export function discoverableChannels(options: readonly string[], selected: readonly string[], enabled = DEFERRED_FEATURES_VISIBLE, hasYouTubeHistory = false): string[] {
  return options.filter(label => {
    const channel = label.toLowerCase();
    return channel !== "email" && channel !== "youtube"
      || featureVisible(channel, selected.some(value => value.toLowerCase() === channel) || channel === "youtube" && hasYouTubeHistory, enabled);
  });
}

/** Sanitized connection views distinguish no row from disconnected/expired owned history. */
export function hasOwnedYouTubeHistory(connection: { status?: string; channelId?: string | null; connectedAt?: string | null } | null | undefined): boolean {
  return Boolean(connection && (connection.channelId || connection.connectedAt || connection.status && connection.status !== "not_connected"));
}
