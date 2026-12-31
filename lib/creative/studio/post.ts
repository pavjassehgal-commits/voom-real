import "server-only";
/** The post a film is made for: what was planned, and what the owner already gave Voom for it. */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { PostBrief } from "./briefs.ts";
import { publicationTime } from "@/lib/voom/publication";
import { accountTimezone } from "@/lib/voom/timezone";
import { rows, StudioFailure } from "./runner.ts";

const KINDS = ["reel", "story", "tiktok_video", "youtube_short"] as const;
const GOALS: Record<string, string> = { promote_product: "Promote a product", drive_sales: "Bring in sales", announce: "Announce something", re_engage: "Win people back", awareness: "Make the business known" };
export const POST_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export interface PostState { open: boolean; approved: boolean; asset: string | null }
/** Asked of the database, which decides the same way again when the film starts, is approved and arrives. */
export async function postState(admin: SupabaseClient, owner: string, post: string): Promise<PostState> {
  const { data, error } = await admin.rpc("creative_studio_post_state", { p_owner: owner, p_post: post }), state = data as PostState | null;
  if (error || typeof state?.open !== "boolean") throw new StudioFailure("unavailable"); return state;
}

/** The day and hour people will see it, in the business's own time. */
const goesOut = (publishAt: string, timeZone?: string | null) => { const at = publicationTime(publishAt, timeZone); return `${at.weekday} ${at.date}, ${at.localTime} (${at.timezone})`; };

/** Pictures the owner attached to this post, and videos that can't be used from there. */
export interface PostFiles { pictures: { path: string; shows: string }[]; videos: string[] }
export async function readPost(admin: SupabaseClient, owner: string, id: string): Promise<{ brief: PostBrief; files: PostFiles }> {
  if (!POST_ID.test(id)) throw new StudioFailure("invalid");
  const found = await Promise.all([
    admin.from("mara_drafts").select("id,kind,title,content,content_meta,media_brief,proposed_publish_at").eq("owner_user_id", owner).eq("id", id).limit(1),
    admin.from("mara_pending_actions").select("new_value").eq("owner_user_id", owner).eq("tool_name", "choose_reel_production").eq("new_value->>draftId", id).order("created_at", { ascending: false }).limit(1),
    admin.from("voom_campaign_actions").select("campaign_id,purpose").eq("owner_user_id", owner).eq("draft_id", id).limit(1),
    admin.from("reel_draft_assets").select("storage_path,mime_type,display_name").eq("owner_user_id", owner).eq("draft_id", id).order("created_at", { ascending: true }).limit(6),
    admin.from("businesses").select("timezone").eq("owner_user_id", owner).limit(1),
  ]);
  const draft = rows<{ kind: string; title: string; content: string; content_meta: Record<string, unknown> | null; media_brief: string | null; proposed_publish_at: string | null }>(found[0])[0];
  if (!draft || !KINDS.includes(draft.kind as never)) throw new StudioFailure("post_closed");
  const meta = draft.content_meta ?? {}, chosen = rows<{ new_value: Record<string, unknown> | null }>(found[1])[0]?.new_value ?? {}, action = rows<{ campaign_id: string; purpose: string }>(found[2])[0], given = rows<{ storage_path: string; mime_type: string; display_name: string }>(found[3]);
  const words = (value: unknown, most = 800) => (Array.isArray(value) ? value.filter((line) => typeof line === "string").join("\n") : typeof value === "string" ? value : "").trim().slice(0, most);
  const campaign = action ? rows<{ name: string; goal: string | null; offer_details: string | null; campaign_notes: string | null }>(await admin.from("voom_campaigns").select("name,goal,offer_details,campaign_notes").eq("owner_user_id", owner).eq("id", action.campaign_id).limit(1))[0] : undefined;
  return {
    brief: {
      kind: draft.kind as PostBrief["kind"], title: words(draft.title, 200), concept: words(meta.concept) || words(chosen.concept), caption: words(draft.content, 2200), script: words(meta.script, 1500) || words(chosen.script, 1500),
      guidance: [words(draft.media_brief), words(meta.productionGuidance), words(meta.visualDirection), words(chosen.shotInstructions)].filter(Boolean).join("\n").slice(0, 1500), callToAction: words(meta.cta, 200), goesOut: draft.proposed_publish_at ? goesOut(draft.proposed_publish_at, rows<{ timezone: string | null }>(found[4])[0]?.timezone) : null,
      ...(draft.proposed_publish_at ? { publishAt: new Date(draft.proposed_publish_at).toISOString(), timeZone: accountTimezone(rows<{ timezone: string | null }>(found[4])[0]?.timezone) } : {}),
      ...(campaign ? { campaign: { name: words(campaign.name, 160), goal: GOALS[campaign.goal ?? ""] ?? "", purpose: words(action!.purpose), offer: words(campaign.offer_details, 1000), notes: words(campaign.campaign_notes, 1000) } } : {}),
    },
    files: { pictures: given.filter((file) => file.mime_type.startsWith("image/")).map((file) => ({ path: file.storage_path, shows: "A real picture the client gave for this post" })), videos: given.filter((file) => file.mime_type.startsWith("video/")).map((file) => file.display_name) },
  };
}
