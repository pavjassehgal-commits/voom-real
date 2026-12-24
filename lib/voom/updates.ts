import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * What happened recently that the attention model does not cover: pictures and
 * videos MARA finished or could not finish, posts that went out or stopped, a
 * channel to reconnect, and campaigns waiting for review.
 *
 * Read from stored records only. Each post appears once, under its most recent
 * event. Every query names the owner. Captions, prompts and provider messages
 * are never read.
 */
export interface VoomUpdate {
  key: string;
  tone: "action" | "good" | "problem";
  draftId: string | null;
  title: string;
  detail: string;
  href: string;
  at: string | null;
}

export interface CampaignReview { id: string; name: string; waiting: number }

const DAY = 86_400_000;
const NEWS_DAYS = 3;
const PROBLEM_DAYS = 7;
const CHANNELS = [
  ["instagram_publish_queue", "Instagram"], ["youtube_publish_queue", "YouTube"], ["tiktok_publish_queue", "TikTok"],
  ["postonce_tiktok_publish_queue", "TikTok"], ["linkedin_publish_queue", "LinkedIn"],
] as const;
const CONNECTIONS = [
  ["instagram_connections", "Instagram", "/app/instagram"], ["youtube_connections", "YouTube", "/app/youtube"],
  ["linkedin_connections", "LinkedIn", "/app/linkedin"], ["tiktok_connections", "TikTok", "/app/tiktok"],
  ["postonce_tiktok_connections", "TikTok", "/app/tiktok"],
] as const;
/** Statuses where only the owner can move the post on. Work in flight is never reported as failed. */
const STOPPED: Record<string, string> = {
  failed: "did not go out. Open it to see why and try again.",
  permission_required: "is waiting: the channel needs your permission again.",
  reconnect_required: "is waiting: reconnect the channel to continue.",
  uncertain: "may or may not have gone out. Check the channel before posting again.",
  send_uncertain: "may or may not have gone out. Check the channel before posting again.",
  unresolved: "may or may not have gone out. Check the channel before posting again.",
};
const NEEDS_RECONNECT = new Set(["expired", "revoked", "error", "permission_required", "reconnect_required"]);

type Row = Record<string, unknown>;

/** Campaigns still running whose posts or emails wait for the owner, with the number the campaign itself shows. */
export async function loadCampaignReviews(
  admin: SupabaseClient, ownerId: string,
  readCampaign: (id: string) => Promise<{ counts: { needingApproval: number } } | null>, now = new Date(),
): Promise<CampaignReview[]> {
  const { data, error } = await admin.from("voom_campaigns").select("id,name,end_at").eq("owner_user_id", ownerId)
    .eq("kind", "multi").order("created_at", { ascending: false }).limit(10);
  if (error) throw new Error("updates_read_failed");
  const live = (data ?? []).filter((row) => !row.end_at || Date.parse(String(row.end_at)) > now.getTime());
  const views = await Promise.all(live.map(async (row) => ({ row, view: await readCampaign(String(row.id)) })));
  return views.flatMap(({ row, view }) => view && view.counts.needingApproval > 0
    ? [{ id: String(row.id), name: String(row.name ?? "Campaign").slice(0, 160), waiting: view.counts.needingApproval }] : []);
}

export function campaignReviewText(waiting: number): string {
  return `${waiting} ${waiting === 1 ? "item is" : "items are"} waiting for your review in this campaign.`;
}

export async function loadUpdates(admin: SupabaseClient, ownerId: string, now = new Date()): Promise<VoomUpdate[]> {
  const since = (days: number) => new Date(now.getTime() - days * DAY).toISOString();
  const rows = async (query: PromiseLike<{ data: unknown; error: unknown }>): Promise<Row[]> => {
    const { data, error } = await query;
    if (error) throw new Error("updates_read_failed");
    return (data ?? []) as Row[];
  };
  const [media, queues, connections] = await Promise.all([
    rows(admin.from("mara_media_generations").select("id,draft_id,media_type,status,completed_at,updated_at").eq("owner_user_id", ownerId)
      .gte("updated_at", since(NEWS_DAYS)).order("updated_at", { ascending: false }).limit(30)),
    Promise.all(CHANNELS.map(([table]) => rows(admin.from(table).select("id,draft_id,status,published_at,updated_at").eq("owner_user_id", ownerId)
      .gte("updated_at", since(PROBLEM_DAYS)).order("updated_at", { ascending: false }).limit(20)))),
    Promise.all(CONNECTIONS.map(([table]) => rows(admin.from(table).select("status").eq("owner_user_id", ownerId).limit(5)))),
  ]);

  type Event = Omit<VoomUpdate, "title" | "key" | "href"> & { key: string; fallback: string };
  const events: Event[] = [];
  queues.forEach((list, index) => {
    const channel = CHANNELS[index][1];
    for (const row of list) {
      const status = String(row.status), published = status === "published" && typeof row.published_at === "string";
      const event = { key: row.draft_id ? `draft:${row.draft_id}` : `event:${row.id}`, draftId: row.draft_id ? String(row.draft_id) : null, fallback: `${channel} post` };
      if (published) {
        // Publication time decides whether it is news; a later stats sync does not.
        if (Date.parse(String(row.published_at)) >= now.getTime() - NEWS_DAYS * DAY) events.push({ ...event, tone: "good", at: String(row.published_at), detail: `Published on ${channel}.` });
      } else if (STOPPED[status]) events.push({ ...event, tone: "problem", at: String(row.updated_at), detail: `This ${channel} post ${STOPPED[status]}` });
    }
  });
  for (const row of media) {
    const what = row.media_type === "video" ? "video" : "picture";
    const event = { key: row.draft_id ? `draft:${row.draft_id}` : `event:${row.id}`, draftId: row.draft_id ? String(row.draft_id) : null, fallback: `MARA ${what}` };
    if (row.status === "completed") events.push({ ...event, tone: "good", at: String(row.completed_at ?? row.updated_at), detail: `MARA finished the ${what}. It is in your post, ready to look at.` });
    if (row.status === "failed") events.push({ ...event, tone: "problem", at: String(row.updated_at), detail: `MARA couldn't finish the ${what}. Nothing was published. Open the post to try again.` });
  }

  events.sort((a, b) => String(b.at).localeCompare(String(a.at)));
  const latest = new Map<string, Event>();
  for (const event of events) {
    if (!latest.has(event.key)) latest.set(event.key, event);
  }
  const shown = [...latest.values()].slice(0, 12);
  const ids = shown.flatMap((event) => event.draftId ?? []);
  const drafts = ids.length ? await rows(admin.from("mara_drafts").select("id,title").eq("owner_user_id", ownerId).in("id", ids)) : [];
  const titles = new Map(drafts.map((row) => [String(row.id), String(row.title ?? "").trim().slice(0, 160)]));

  const updates: VoomUpdate[] = shown.flatMap(({ fallback, ...event }) => {
    // A post the owner deleted has nowhere to go and nothing left to do.
    if (event.draftId && !titles.has(event.draftId)) return [];
    return [{ ...event, title: (event.draftId && titles.get(event.draftId)) || fallback, href: event.draftId ? `/app/content/${event.draftId}` : "/app/mara" }];
  });
  // TikTok has two connection records; a working one means nothing needs reconnecting.
  const working = new Set(connections.flatMap((list, i) => list.some((row) => row.status === "connected") ? [CONNECTIONS[i][1]] : []));
  const reconnect = new Map<string, string>();
  connections.forEach((list, i) => {
    const [, channel, href] = CONNECTIONS[i];
    if (!working.has(channel) && list.some((row) => NEEDS_RECONNECT.has(String(row.status)))) reconnect.set(channel, href);
  });
  return [
    ...[...reconnect].map(([channel, href]): VoomUpdate => ({ key: `connection:${channel}`, tone: "problem", draftId: null, title: `Reconnect ${channel}`, detail: `Voom can't publish to ${channel} until you reconnect it. Your posts are safe.`, href, at: null })),
    ...updates,
  ];
}
