/**
 * Wave 2.3 — one editor contract for every channel.
 *
 * The blueprint asks for "the same editor for every channel" while each
 * channel keeps its own publishing rules. This table is the single,
 * browser-safe statement of those rules. It never grants anything: the
 * server routes (/api/posts, /api/social-drafts, LinkedIn) still enforce
 * ownership, content versions, approval and scheduling.
 */

export type EditorChannel = "instagram" | "tiktok" | "youtube" | "linkedin";

export type EditorKind =
  | "instagram_post" | "reel" | "story"
  | "tiktok_video" | "youtube_short" | "youtube_video"
  | "linkedin_post";

/** How a reviewed version becomes approved for this channel. */
export type ApprovalPath =
  /** Save (if needed) then approve the exact saved content version. */
  | "approve_saved_version"
  /** Saved fields and the decision travel in one version-checked request. */
  | "save_with_decision"
  /** TikTok requires the owner to confirm each post in its own sheet. */
  | "tiktok_post_sheet"
  /** LinkedIn consent and scheduling live in the LinkedIn workspace. */
  | "linkedin_workspace";

export interface EditorChannelRules {
  kind: EditorKind;
  channel: EditorChannel;
  label: string;
  /** Maximum caption characters accepted by the editor (and the route). 0 = no caption. */
  captionMax: number;
  /** Whether the schedule is edited in this editor. */
  schedulesInEditor: boolean;
  approval: ApprovalPath;
  /** The picture can be revised through versions / the change box. */
  pictureVersions: boolean;
}

const RULES: Record<EditorKind, EditorChannelRules> = {
  instagram_post: { kind: "instagram_post", channel: "instagram", label: "Instagram Post", captionMax: 2200, schedulesInEditor: true, approval: "approve_saved_version", pictureVersions: true },
  reel: { kind: "reel", channel: "instagram", label: "Instagram Reel", captionMax: 2200, schedulesInEditor: true, approval: "approve_saved_version", pictureVersions: false },
  // Instagram does not accept captions on Stories.
  story: { kind: "story", channel: "instagram", label: "Instagram Story", captionMax: 0, schedulesInEditor: true, approval: "approve_saved_version", pictureVersions: false },
  // TikTok: the schedule and consent are confirmed in the TikTok post sheet.
  tiktok_video: { kind: "tiktok_video", channel: "tiktok", label: "TikTok Video", captionMax: 4000, schedulesInEditor: false, approval: "tiktok_post_sheet", pictureVersions: false },
  youtube_short: { kind: "youtube_short", channel: "youtube", label: "YouTube Short", captionMax: 4000, schedulesInEditor: true, approval: "save_with_decision", pictureVersions: false },
  youtube_video: { kind: "youtube_video", channel: "youtube", label: "YouTube Video", captionMax: 4000, schedulesInEditor: true, approval: "save_with_decision", pictureVersions: false },
  linkedin_post: { kind: "linkedin_post", channel: "linkedin", label: "LinkedIn Post", captionMax: 3000, schedulesInEditor: true, approval: "linkedin_workspace", pictureVersions: false },
};

export function isEditorKind(value: unknown): value is EditorKind {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(RULES, value);
}

/** Unknown kinds fail closed: no approval path, no versions, no schedule. */
export function editorRulesFor(kind: unknown): EditorChannelRules | null {
  return isEditorKind(kind) ? RULES[kind] : null;
}

/** The one editor every surface opens for a draft of this kind. */
export function editorSurfaceFor(kind: unknown): "post" | "social" | "linkedin" | null {
  const rules = editorRulesFor(kind);
  if (!rules) return null;
  if (rules.channel === "instagram") return "post";
  if (rules.channel === "linkedin") return "linkedin";
  return "social";
}

/**
 * Label for the primary editor action. "Approve saves first": when the owner
 * has unsaved edits the button says so, and the click saves those exact edits
 * before approving the newly saved version — never an older one.
 */
export function primaryApproveLabel(input: { dirty: boolean; busy?: boolean }): string {
  if (input.busy) return input.dirty ? "Saving and approving…" : "Approving…";
  return input.dirty ? "Save and approve" : "Approve";
}
