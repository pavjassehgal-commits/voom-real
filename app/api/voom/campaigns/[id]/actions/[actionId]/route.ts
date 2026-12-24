import { z } from "zod";
import { approvalConflictMessage } from "@/lib/post/approval-safety";
import { getCurrentUser } from "@/lib/voom/server-data";
import { getPostDraft } from "@/lib/post/server-data";
import { postApprovalMessage } from "@/lib/post/approval-message";
import { createAdminClient } from "@/utils/supabase/admin";
import { createClient } from "@/utils/supabase/server";
import {
  chooseCampaignReelProduction,
  decideCampaignAction,
  editCampaignActionContent,
  readAutomatedCampaign,
} from "@/lib/campaign/server";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

// Approving/rejecting a timeline action changes approval STATE only. It never
// sends an email and never publishes to Instagram.
const decisionSchema = z.object({ action: z.enum(["approve", "reject"]), contentVersion: z.number().int().positive().optional() }).strict();
const productionSchema = z.object({
  action: z.literal("production"),
  method: z.enum(["create_with_mara", "upload_asset", "film_yourself"]),
}).strict();

/**
 * Editing ONE action's draft content before approval. The limits mirror the
 * existing campaign/draft validation (subject 300, preview 500, body 12000,
 * caption 2200). Editing never sends, never publishes and never rebuilds the
 * campaign — the guarded RPC refuses an action that is already sent/published.
 */
const editSchema = z.object({
  purpose: z.string().trim().max(1000).optional(),
  subject: z.string().trim().max(300).optional(),
  previewText: z.string().trim().max(500).optional(),
  body: z.string().trim().max(12000).optional(),
  caption: z.string().trim().max(2200).optional(),
  concept: z.string().trim().max(160).optional(),
  hook: z.string().trim().max(300).optional(),
  visualDirection: z.string().trim().max(1200).optional(),
  // Instagram Reel shot script (≤8×300) and the Multi-Social beat list
  // (≤40×400) share one field; the server validates per channel.
  script: z.array(z.string().trim().max(400)).max(40).optional(),
  format: z.enum(["post", "reel", "story"]).optional(),
  // Multi-Social Core: the YouTube deliverable description.
  description: z.string().trim().max(5000).optional(),
  cta: z.string().trim().max(160).optional(),
  ctaUrl: z.string().trim().max(500).nullable().optional(),
  audienceNote: z.string().trim().max(500).optional(),
  sendTimeNote: z.string().trim().max(300).optional(),
  scheduledFor: z.string().trim().max(40).nullable().optional(),
}).strict();

export const runtime = "nodejs";

export async function POST(request: Request, { params }: { params: Promise<{ id: string; actionId: string }> }) {
  const user = await getCurrentUser();
  if (!user) return Response.json({ error: "Please log in again." }, { status: 401 });
  const { id, actionId } = await params;
  if (!UUID_RE.test(id) || !UUID_RE.test(actionId)) {
    return Response.json({ error: "That campaign action was not found." }, { status: 404 });
  }

  let body: unknown;
  try { body = await request.json(); } catch {
    return Response.json({ error: "Choose approve or reject." }, { status: 400 });
  }
  const parsed = decisionSchema.safeParse(body);
  const productionParsed = productionSchema.safeParse(body);
  if (!parsed.success && !productionParsed.success) return Response.json({ error: "Choose approve, reject, or a Reel production method." }, { status: 400 });

  try {
    const db = await createClient();
    let admin;
    try {
      admin = createAdminClient();
    } catch {
      return Response.json({ error: "Campaign approvals are not fully configured on the server yet." }, { status: 503 });
    }

    if (productionParsed.success) {
      const result = await chooseCampaignReelProduction(admin, user.id, id, actionId, productionParsed.data.method);
      if (!result.ok) {
        return Response.json({ error: (result.blockers ?? []).join(" ") || "That production method could not be recorded." }, { status: 409 });
      }
      const automated = await readAutomatedCampaign(db, user.id, id);
      return Response.json({
        message: "Production choice saved in this campaign. Nothing has been generated, uploaded, sent, or published.",
        pendingActionId: result.pendingActionId,
        automated,
      });
    }
    if (!parsed.success) return Response.json({ error: "Choose approve or reject." }, { status: 400 });

    const result = await decideCampaignAction(admin, user.id, id, actionId, parsed.data.action, parsed.data.contentVersion);
    if (!result.ok) {
      // e.g. an Instagram action with no visual yet — the existing Post
      // Studio approval gate, surfaced truthfully.
      return Response.json({ error: (result.blockers ?? []).join(" ") || "That action could not be approved." }, { status: 409 });
    }

    const automated = await readAutomatedCampaign(db, user.id, id);
    const action = automated?.actions.find((item) => item.id === actionId);
    // The same words as the post editor, which also say when Instagram isn't connected.
    const post = parsed.data.action === "approve" && action?.instagram && action.draft_id
      ? await getPostDraft(admin, user.id, action.draft_id).catch(() => null) : null;
    const message = parsed.data.action === "reject" ? "Action rejected. Nothing was sent or published."
      : action?.email ? "Email approved. Nothing is sent until you press send."
      : post ? await postApprovalMessage(admin, user.id, post)
      : `Approved. Current status: ${action?.executionLabel ?? "check the timeline"}.`;
    return Response.json({ message, automated });
  } catch (reason) {
    const conflict = reason instanceof Error ? approvalConflictMessage(reason.message) : null;
    if (conflict) return Response.json({ error: conflict }, { status: 409 });
    const queueError = campaignQueueSyncFailure(reason);
    return Response.json({ error: queueError ?? "Voom couldn't update that campaign action. Please retry." }, { status: 503 });
  }
}

/**
 * Edits ONE action's generated draft. Only that action changes; the campaign is
 * never rebuilt. Nothing is sent or published by this route.
 */
export async function PATCH(request: Request, { params }: { params: Promise<{ id: string; actionId: string }> }) {
  const user = await getCurrentUser();
  if (!user) return Response.json({ error: "Please log in again." }, { status: 401 });
  const { id, actionId } = await params;
  if (!UUID_RE.test(id) || !UUID_RE.test(actionId)) {
    return Response.json({ error: "That campaign action was not found." }, { status: 404 });
  }

  let body: unknown;
  try { body = await request.json(); } catch {
    return Response.json({ error: "That edit is not valid." }, { status: 400 });
  }
  const parsed = editSchema.safeParse(body);
  if (!parsed.success || Object.keys(parsed.data).length === 0) {
    return Response.json({ error: "Check the content before saving." }, { status: 400 });
  }

  try {
    const db = await createClient();
    let admin;
    try {
      admin = createAdminClient();
    } catch {
      return Response.json({ error: "Campaign editing is not fully configured on the server yet." }, { status: 503 });
    }

    const result = await editCampaignActionContent(admin, user.id, id, actionId, parsed.data);
    if (!result.ok) {
      return Response.json({ error: (result.blockers ?? []).join(" ") || "That draft couldn't be saved." }, { status: 409 });
    }

    const automated = await readAutomatedCampaign(db, user.id, id);
    // Editing an approved post withdraws its approval: say so, or it silently never publishes.
    const saved = automated?.actions.find((item) => item.id === actionId);
    const review = saved && saved.channel !== "email" && ["proposed", "needs_approval"].includes(saved.executionState);
    return Response.json({ message: `Draft saved. Nothing has been sent or published.${review ? " Approve it before it can publish." : ""}`, automated });
  } catch (reason) {
    const conflict = reason instanceof Error ? approvalConflictMessage(reason.message) : null;
    if (conflict) return Response.json({ error: conflict }, { status: 409 });
    const queueError = campaignQueueSyncFailure(reason);
    return Response.json({ error: queueError ?? "Voom couldn't save that draft. Please retry." }, { status: 503 });
  }
}

function campaignQueueSyncFailure(reason: unknown): string | null {
  const code = reason instanceof Error ? reason.message : "";
  if (code.includes("publish_enqueue_failed")) {
    const channel = code.startsWith("youtube_") ? "YouTube" : "TikTok";
    return `The campaign change was saved, but Voom couldn't confirm the durable ${channel} queue sync. Nothing was published. Retry the approval or save to safely sync it.`;
  }
  if (code.includes("publish_cancel_failed")) {
    return "The campaign change was saved, but Voom couldn't confirm the durable queue cancellation. Nothing was published. Retry to safely sync it.";
  }
  if (code === "campaign_queue_state_read_failed" || code === "campaign_content_lock_read_failed" || code.endsWith("publish_queue_read_failed")) {
    return "Voom couldn't confirm the durable provider queue state. No published status or queued success is being assumed. Refresh and retry.";
  }
  return null;
}
