/** Customer discovery only. Never use this switch as authorization or filter saved data.
 * NEXT_PUBLIC values are fixed at build time; rebuild to change all surfaces together.
 */
export type DeferredFeature = "email" | "campaigns" | "contacts" | "youtube";
export const DEFERRED_FEATURES_VISIBLE = process.env.NEXT_PUBLIC_VOOM_DEFERRED_FEATURES === "1";

export function featureVisible(feature: DeferredFeature, ownedHistory = false, enabled = DEFERRED_FEATURES_VISIBLE): boolean {
  // Existing users keep what they already use: a selected/connected channel
  // (including disconnected history) or their own campaign/contact records.
  // Only features an account has never used are hidden.
  return enabled || ownedHistory;
}

/** Whether this owner already uses Campaigns/Contacts (booleans only; see discovery-usage.ts). */
export interface DiscoveryUsage { campaigns: boolean; contacts: boolean }
export const NO_DISCOVERY_USAGE: DiscoveryUsage = Object.freeze({ campaigns: false, contacts: false });

/** Contacts stay discoverable for owners with contacts, audiences or any campaign history. */
export function discoveryUsageFrom(records: { campaigns: boolean; contacts: boolean; audiences: boolean }): DiscoveryUsage {
  return { campaigns: records.campaigns, contacts: records.contacts || records.audiences || records.campaigns };
}

export function discoveryHrefVisible(href: string, enabled = DEFERRED_FEATURES_VISIBLE, usage: DiscoveryUsage = NO_DISCOVERY_USAGE): boolean {
  if (/^\/app\/campaigns(?:[/?#]|$)/.test(href)) return featureVisible("campaigns", usage.campaigns, enabled);
  if (/^\/app\/contacts(?:[/?#]|$)/.test(href)) return featureVisible("contacts", usage.contacts, enabled);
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
