import "server-only";
import type { AdminClient } from "@/lib/post/server-data";
import { localToUtcIso } from "./timezone";
import {
  STANDALONE_KINDS,
  savedCalendarEntryView,
  standaloneItemView,
  type SavedCalendarEntry,
  type StandaloneCalendarItem,
} from "./calendar-standalone-view";

const PAGE = 250;
const CHUNK = 100;
/** Hard ceiling per source per window, so one read can never grow without bound. */
export const CALENDAR_STANDALONE_MAX_ROWS = 2000;

export interface StandaloneCalendarRead {
  standaloneItems: StandaloneCalendarItem[];
  savedEntries: SavedCalendarEntry[];
  /** True when a source hit the row ceiling inside the window. */
  truncated: boolean;
}

type Row = Record<string, unknown> & { id: string };

/**
 * Read-only Calendar projection of dated content outside the active plan.
 *
 * - Standalone drafts: Instagram Post/Reel/Story drafts with no source plan and
 *   a proposed time inside the window (rejected drafts excluded). Drafts from
 *   older plans keep their existing "never resurfaced" behaviour.
 * - Saved entries: `content_calendar_items` with no source draft inside the window.
 *
 * Every read is owner-filtered, paginated by id, bounded to the local-date
 * window and fails closed. Nothing is written, signed or published.
 */
export async function loadStandaloneCalendarItems(
  admin: AdminClient,
  ownerId: string,
  timeZone: string,
  window: { from: string; until: string },
  now: Date = new Date(),
): Promise<StandaloneCalendarRead> {
  const start = localToUtcIso(window.from, 0, timeZone);
  const end = localToUtcIso(window.until, 0, timeZone);

  const [drafts, saved] = await Promise.all([
    readPages((after) => {
      let query = admin.from("mara_drafts")
        .select("id,kind,title,status,proposed_publish_at")
        .eq("owner_user_id", ownerId)
        .is("source_plan_id", null)
        .in("kind", STANDALONE_KINDS)
        // The draft status domain is draft | approved | rejected; rejected never shows.
        .in("status", ["draft", "approved"])
        .gte("proposed_publish_at", start).lt("proposed_publish_at", end)
        .order("id").limit(PAGE);
      if (after) query = query.gt("id", after);
      return query;
    }),
    readPages((after) => {
      let query = admin.from("content_calendar_items")
        .select("id,title,channel,status,publish_at")
        .eq("owner_user_id", ownerId)
        .is("source_draft_id", null)
        .gte("publish_at", start).lt("publish_at", end)
        .order("id").limit(PAGE);
      if (after) query = query.gt("id", after);
      return query;
    }),
  ]);

  const ids = drafts.rows.map((row) => String(row.id));
  const chunks = Array.from({ length: Math.ceil(ids.length / CHUNK) }, (_, index) => ids.slice(index * CHUNK, (index + 1) * CHUNK));
  const [queues, assets] = await Promise.all([
    Promise.all(chunks.map((chunk) => admin.from("instagram_publish_queue")
      .select("draft_id,status,instagram_media_id,failure_message,scheduled_at")
      .eq("owner_user_id", ownerId).in("draft_id", chunk))),
    Promise.all(chunks.map((chunk) => admin.from("post_draft_assets")
      .select("draft_id,status,storage_path,display_name,mime_type")
      .eq("owner_user_id", ownerId).in("draft_id", chunk))),
  ]);
  if ([...queues, ...assets].some((read) => read.error)) throw new Error("calendar_standalone_read_failed");
  const queueByDraft = new Map(queues.flatMap((read) => (read.data ?? []) as Array<Record<string, unknown>>).map((row) => [String(row.draft_id), row]));
  const assetByDraft = new Map(assets.flatMap((read) => (read.data ?? []) as Array<Record<string, unknown>>).map((row) => [String(row.draft_id), row]));

  const standaloneItems = drafts.rows.flatMap((row) => {
    const view = standaloneItemView(
      row as never,
      (queueByDraft.get(String(row.id)) ?? null) as never,
      (assetByDraft.get(String(row.id)) ?? null) as never,
      ownerId, timeZone, now,
    );
    return view ? [view] : [];
  });
  const savedEntries = saved.rows.map((row) => savedCalendarEntryView(row as never, timeZone, now));
  const byTime = (a: { publishAt: string }, b: { publishAt: string }) => a.publishAt.localeCompare(b.publishAt);
  return {
    standaloneItems: standaloneItems.sort(byTime),
    savedEntries: savedEntries.sort(byTime),
    truncated: drafts.truncated || saved.truncated,
  };
}

async function readPages(page: (after?: string) => PromiseLike<{ data: unknown; error: unknown }>) {
  const rows: Row[] = [];
  let after: string | undefined;
  do {
    const { data, error } = await page(after);
    if (error) throw new Error("calendar_standalone_read_failed");
    const batch = (data ?? []) as Row[];
    rows.push(...batch);
    after = batch.length === PAGE ? String(batch[batch.length - 1].id) : undefined;
  } while (after && rows.length < CALENDAR_STANDALONE_MAX_ROWS);
  return { rows: rows.slice(0, CALENDAR_STANDALONE_MAX_ROWS), truncated: Boolean(after) };
}
