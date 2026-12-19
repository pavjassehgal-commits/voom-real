import "server-only";

import { parseTikTokPostConsent, tiktokConsentFingerprint } from "../tiktok/post-consent.ts";
import { createPostOnceClient, PostOnceApiError, type PostOnceClient } from "./client.ts";
import { isPostOnceRealSendingEnabled, readPostOnceConfig, readPostOnceRoutingConfig } from "./config.ts";
import { postOnceSignedMediaUrlMatches, type PostOnceBoundMedia } from "./media-binding.ts";
import { postOnceExternalUserId } from "./tenant.ts";
import { PostOnceAdapterError, type PostOnceTikTokAdapter } from "./tiktok-adapter.ts";

/**
 * The provider boundary the PostOnce TikTok worker and reconciler use.
 *
 * `createPostOnceTikTokSender` is the real sender. Only the pilot runner
 * (lib/postonce/pilot.ts, behind its fail-closed gates) constructs it;
 * `createPostOnceTikTokSenderFromEnv` still refuses. It must be given the
 * provider-confirmed options contract it was written against.
 * Media is the ONE signed URL the worker bound to the row (migration 0097);
 * without a valid binding nothing is sent.
 */

export interface PostOnceTikTokPostRequest {
  /** The ONE account begin_postonce_tiktok_send returned for this row. */
  accountId: string;
  /** The row's idempotency key; identical on every attempt for this version. */
  idempotencyKey: string;
  caption: string;
  privacyLevel: string;
  disableComment: boolean | null;
  disableDuet: boolean | null;
  disableStitch: boolean | null;
  brandContentToggle: boolean | null;
  brandOrganicToggle: boolean | null;
  isAigc: boolean | null;
  /**
   * VOOM storage reference. `url` is present only in authorize()'s answer: the
   * ONE signed URL bound to the row for this attempt (a bearer credential:
   * never logged or returned to a browser).
   */
  media: { storagePath: string; mimeType: string; byteSize: number | null; url?: string };
}

export interface PostOnceTikTokPostAccepted {
  postId: string;
  rawStatus: string | null;
  /** PostOnce's `Idempotency-Replayed` response header (diagnostics only; never proof). */
  replayed: boolean | null;
}

/**
 * What the worker hands the sender. The sender gets the account, idempotency
 * key and body ONLY from `authorize()`, which runs the database send gate
 * (lease, approval version, consent, account, Pause all, cancellation, the
 * 20-hour cutoff) and refuses if the worker stalled. The sender MUST call it
 * exactly once, immediately before the create-post HTTP request, with no other
 * await in between, and MUST NOT send if it throws. Media preparation that does
 * not create a post may happen before it.
 */
export interface PostOnceTikTokSendInput {
  media: PostOnceTikTokPostRequest["media"];
  /**
   * The row's ONE media reference for this attempt (bound once before the
   * gate; a retry returns the stored URL and never signs). Throws a refusal.
   */
  bindMedia(): Promise<PostOnceBoundMedia>;
  authorize(): Promise<PostOnceTikTokPostRequest>;
  /** What the worker read BEFORE the gate; the sender verifies consent from it. */
  context: PostOnceTikTokSendContext;
  /** The worker's monotonic clock (milliseconds). */
  clock: () => number;
  /** The absolute dispatch deadline on `clock`, fixed by a passed authorize(); -Infinity before. */
  deadline: () => number;
}

export interface PostOnceTikTokSendContext {
  businessId: string;
  draftId: string;
  /** The row's approved version, and the draft's current content/approved versions. */
  approvedContentVersion: string;
  draftContentVersion: string | null;
  draftApprovedContentVersion: string | null;
  /** `mara_drafts.content_meta.tiktokPost` exactly as stored. */
  consent: unknown;
  /** The request the row describes (the gate must return exactly this). */
  planned: PostOnceTikTokPostRequest;
}

/** Statuses a never-sent row may be handed back to (return_postonce_tiktok_claim). */
export type PostOnceSendRefusalStatus = "scheduled" | "waiting_for_media" | "needs_declaration" | "reconnect_required" | "failed";

/**
 * The sender declined to send. Before the gate the worker hands the row back
 * with `status`; after a passed gate nothing was sent, so the worker records
 * the row as uncertain and a retry reuses the same key and body.
 */
export class PostOnceSendRefusal extends Error {
  readonly code: string;
  readonly status: PostOnceSendRefusalStatus;
  constructor(code: string, status: PostOnceSendRefusalStatus) {
    super(`postonce_send_refused_${code}`);
    this.name = "PostOnceSendRefusal";
    this.code = code;
    this.status = status;
  }
}

/** One delivery target of a PostOnce post (PostOnce reports one per account). */
export interface PostOnceTikTokPostTarget {
  /** The PostOnce account this target delivers to (null when PostOnce omits it: never matched). */
  accountId: string | null;
  /** PostOnce's raw target status; its meaning is decided only by the database (0096). */
  status: string | null;
  /** TikTok post id, if any. Private (SELF_ONLY) posts never get one. Never invented. */
  platformPostId: string | null;
  /** TikTok post URL, if any (may arrive up to ~24h after publication). Never invented. */
  platformPostUrl: string | null;
}

export interface PostOnceTikTokPostStatus {
  postId: string;
  /** The OVERALL post status: stored for diagnostics only, never proof of anything. */
  rawStatus: string | null;
  /** Every target PostOnce returned; reconciliation uses only the one for the row's consented account. */
  targets: PostOnceTikTokPostTarget[];
}

export interface PostOnceTikTokSender {
  /** Throws PostOnceAdapterError when the account is not this business's active TikTok account. */
  verifyAccount(input: { businessId: string; accountId: string }): Promise<void>;
  /** Throws PostOnceApiError (client.ts) on any non-success. */
  createPost(input: PostOnceTikTokSendInput): Promise<PostOnceTikTokPostAccepted>;
  getPost(input: { accountId: string; postId: string }): Promise<PostOnceTikTokPostStatus>;
}

// ---------------------------------------------------------------------------
// Mocked-HTTP sender foundation
// ---------------------------------------------------------------------------

/**
 * TikTok `targets[].platform_options`, as documented by PostOnce's Partner API
 * (docs.postonce.to/guides/partner-integration and the Create Post reference)
 * and confirmed in writing by PostOnce (2026-12-14): PostOnce's TikTok app is
 * audited for public Direct Post and forwards privacy, comments, duet, stitch,
 * ai_generated, commercialContent, yourBrand, brandedContent and publish_mode.
 *
 * PostOnce DEFAULTS: an omitted `privacy` posts PUBLICLY and omitted
 * interactions stay ON. VOOM therefore never omits a key: every option is sent
 * explicitly from the consented row, and anything missing is refused.
 * PostOnce does not check settings against creator-info, so the sender does.
 */
export const POSTONCE_TIKTOK_OPTIONS_CONTRACT = "partner_api_confirmed_2026_12_14" as const;
const PRIVACY_TO_POSTONCE: Readonly<Record<string, string>> = {
  SELF_ONLY: "private",
  MUTUAL_FOLLOW_FRIENDS: "friends",
  FOLLOWER_OF_CREATOR: "followers",
  PUBLIC_TO_EVERYONE: "public",
};
/** TikTok/PostOnce caption limit; PostOnce truncates silently beyond it, so VOOM refuses. */
export const POSTONCE_TIKTOK_CAPTION_MAX = 2200;
/** PostOnce removes hashtags beyond 5 on TikTok silently, so VOOM refuses. */
export const POSTONCE_TIKTOK_MAX_HASHTAGS = 5;
/** Create-post request timeout; an elapsed timeout is an UNCERTAIN outcome. */
export const POSTONCE_CREATE_POST_TIMEOUT_MS = 30_000;
const HASHTAG = /#[\p{L}\p{N}_]+/gu;
const VIDEO_TYPES = new Set(["video/mp4", "video/quicktime", "video/webm"]);


type TikTokOptions = Record<string, string | boolean>;

/**
 * Maps the consented settings to PostOnce's documented keys, or refuses. EVERY
 * key is explicit (PostOnce's defaults are public / interactions on), in a fixed
 * order so a retry's body is byte-identical. Never omits or substitutes anything.
 */
export function postOnceTikTokPlatformOptions(r: PostOnceTikTokPostRequest): { options: TikTokOptions } | { refusal: string } {
  const privacy = typeof r.privacyLevel === "string" ? PRIVACY_TO_POSTONCE[r.privacyLevel] : undefined;
  if (!privacy) return { refusal: "privacy_unmappable" };
  const flags = [r.disableComment, r.disableDuet, r.disableStitch, r.brandContentToggle, r.brandOrganicToggle, r.isAigc];
  if (flags.some((flag) => typeof flag !== "boolean")) return { refusal: "post_setting_missing" };
  const brandedContent = r.brandContentToggle === true;
  const yourBrand = r.brandOrganicToggle === true;
  // TikTok: branded content (paid partnership) can never be private.
  if (brandedContent && r.privacyLevel === "SELF_ONLY") return { refusal: "branded_content_private" };
  return {
    options: {
      privacy,
      comments: r.disableComment === false,
      duet: r.disableDuet === false,
      stitch: r.disableStitch === false,
      ai_generated: r.isAigc === true,
      commercialContent: brandedContent || yourBrand,
      yourBrand,
      brandedContent,
      publish_mode: "direct",
    },
  };
}

/** The canonical create-post body: fixed field order, built only from stable inputs. */
export function canonicalPostOnceTikTokPostBody(input: {
  request: PostOnceTikTokPostRequest; externalUserId: string; mediaUrl: string; options: TikTokOptions;
}): string {
  const { request, externalUserId, mediaUrl, options } = input;
  return JSON.stringify({
    content: request.caption,
    external_id: request.idempotencyKey,
    external_user_id: externalUserId,
    media: [{ type: "video", url: mediaUrl }],
    targets: [{ account_id: request.accountId, platform_options: options }],
  });
}

const sameRequest = (a: PostOnceTikTokPostRequest, b: PostOnceTikTokPostRequest) =>
  a.accountId === b.accountId && a.idempotencyKey === b.idempotencyKey && a.caption === b.caption
  && a.privacyLevel === b.privacyLevel && a.disableComment === b.disableComment && a.disableDuet === b.disableDuet
  && a.disableStitch === b.disableStitch && a.brandContentToggle === b.brandContentToggle
  && a.brandOrganicToggle === b.brandOrganicToggle && a.isAigc === b.isAigc
  && a.media.storagePath === b.media.storagePath && a.media.mimeType === b.media.mimeType && a.media.byteSize === b.media.byteSize;

/**
 * Before the gate (no post-creating request): approval versions, consent
 * recomputed from the row and the ACTUAL asset, caption/hashtag limits, the
 * option mapping, media format, a durable media URL, and the creator's
 * CURRENT privacy options. Then authorize() (the database gate), a synchronous
 * equality check against the gate's answer, the synchronous dispatch-deadline
 * check, and exactly one POST of the pre-built bytes.
 */
type PostOnceTikTokSenderAdapter = Pick<PostOnceTikTokAdapter, "verifyTikTokOwnership" | "getTikTokCreatorCapabilities">;

export function createPostOnceTikTokSender(deps: {
  client: Pick<PostOnceClient, "createPost" | "getPost">;
  adapter: PostOnceTikTokSenderAdapter;
  externalIdSecret: string;
  /** Must be POSTONCE_TIKTOK_OPTIONS_CONTRACT: the provider-confirmed option contract this sender implements. */
  tiktokOptionsContract: typeof POSTONCE_TIKTOK_OPTIONS_CONTRACT;
}): PostOnceTikTokSender {
  if (deps.tiktokOptionsContract !== POSTONCE_TIKTOK_OPTIONS_CONTRACT) throw new Error("postonce_tiktok_options_unconfirmed");
  const reader = createPostOnceTikTokPostReader({ client: deps.client });
  return {
    async verifyAccount({ businessId, accountId }) {
      await deps.adapter.verifyTikTokOwnership({ businessId, accountId });
    },

    getPost: reader.getPost,

    async createPost(input) {
      const { context: ctx, media } = input;
      const refuse = (code: string, status: PostOnceSendRefusalStatus): never => { throw new PostOnceSendRefusal(code, status); };
      if (!ctx?.planned || typeof input.authorize !== "function" || typeof input.bindMedia !== "function"
        || typeof input.clock !== "function" || typeof input.deadline !== "function") {
        refuse("sender_context_missing", "scheduled");
      }
      const planned = ctx.planned;
      if (ctx.draftContentVersion !== ctx.approvedContentVersion || ctx.draftApprovedContentVersion !== ctx.approvedContentVersion) {
        refuse("approval_changed", "failed");
      }
      if (planned.media.storagePath !== media.storagePath || planned.media.byteSize !== media.byteSize || planned.media.mimeType !== media.mimeType) {
        refuse("media_identity_changed", "waiting_for_media");
      }
      if (typeof media.byteSize !== "number" || !Number.isSafeInteger(media.byteSize) || media.byteSize <= 0) refuse("media_identity_unknown", "waiting_for_media");
      const consent = parseTikTokPostConsent(ctx.consent);
      if (!consent) return refuse("consent_missing", "needs_declaration");
      if (consent.creatorOpenId !== `postonce:${planned.accountId}`) refuse("consent_account_mismatch", "needs_declaration");
      const fingerprint = tiktokConsentFingerprint({
        draftId: ctx.draftId, creatorOpenId: consent.creatorOpenId, title: planned.caption,
        privacyLevel: planned.privacyLevel, disableComment: planned.disableComment, disableDuet: planned.disableDuet,
        disableStitch: planned.disableStitch, brandContentToggle: planned.brandContentToggle,
        brandOrganicToggle: planned.brandOrganicToggle, isAigc: planned.isAigc,
        assetStoragePath: media.storagePath, assetByteSize: media.byteSize as number,
        // Recorded at consent time from the stored bytes; path, size and version bind the file.
        videoDurationSec: consent.videoDurationSec,
      });
      if (fingerprint !== consent.fingerprint) refuse("consent_stale", "needs_declaration");

      const captionLength = [...planned.caption].length;
      if (captionLength === 0 || captionLength > POSTONCE_TIKTOK_CAPTION_MAX) refuse("caption_over_limit", "needs_declaration");
      if ((planned.caption.match(HASHTAG) ?? []).length > POSTONCE_TIKTOK_MAX_HASHTAGS) refuse("hashtags_over_limit", "needs_declaration");
      const mapped = postOnceTikTokPlatformOptions(planned);
      if ("refusal" in mapped) return refuse(mapped.refusal, "needs_declaration");
      if (!VIDEO_TYPES.has(media.mimeType)) refuse("media_format_unsupported", "waiting_for_media");

      let externalUserId: string;
      try { externalUserId = postOnceExternalUserId(ctx.businessId, deps.externalIdSecret); } catch { return refuse("business_invalid", "scheduled"); }

      // The creator's CURRENT options must still offer every consented setting:
      // PostOnce does not check them, and nothing ever falls back to a default.
      let caps: Awaited<ReturnType<PostOnceTikTokSenderAdapter["getTikTokCreatorCapabilities"]>>;
      try {
        caps = await deps.adapter.getTikTokCreatorCapabilities({ businessId: ctx.businessId, accountId: planned.accountId });
      } catch (err) {
        return refuse(err instanceof PostOnceAdapterError ? "account_not_verified" : "creator_info_unavailable",
          err instanceof PostOnceAdapterError ? "reconnect_required" : "scheduled");
      }
      if (!caps || !Array.isArray(caps.privacyOptions)) return refuse("creator_info_unavailable", "scheduled");
      if (!(caps.privacyOptions as readonly string[]).includes(planned.privacyLevel)) refuse("privacy_not_offered", "needs_declaration");
      // An interaction turned ON needs creator-info to say it is NOT disabled; unknown counts as disabled.
      if (planned.disableComment === false && caps.commentDisabled !== false) refuse("comment_not_offered", "needs_declaration");
      if (planned.disableDuet === false && caps.duetDisabled !== false) refuse("duet_not_offered", "needs_declaration");
      if (planned.disableStitch === false && caps.stitchDisabled !== false) refuse("stitch_not_offered", "needs_declaration");

      // Last before the gate (only a send that passed every check gets a URL):
      // the row's ONE reference for this attempt, for exactly this asset.
      const bound = await input.bindMedia();
      if (!bound || bound.storagePath !== media.storagePath || bound.byteSize !== media.byteSize
        || !postOnceSignedMediaUrlMatches(bound.url, bound.storagePath)) {
        refuse("media_reference_unavailable", "waiting_for_media");
      }

      // Built once, before the gate, from stable inputs only: identical on every retry.
      const body = canonicalPostOnceTikTokPostBody({ request: planned, externalUserId, mediaUrl: bound.url, options: mapped.options });

      const authorized = await input.authorize();
      // Synchronous from here to the request: no await may separate the gate from dispatch.
      if (!sameRequest(authorized, planned)) refuse("send_request_mismatch", "scheduled");
      if (authorized.media.url !== bound.url) refuse("media_reference_mismatch", "scheduled");
      const created = await deps.client.createPost({
        body,
        idempotencyKey: authorized.idempotencyKey,
        beforeDispatch: () => { if (!(input.clock() <= input.deadline())) refuse("dispatch_deadline_missed", "scheduled"); },
      });
      return { postId: created.id, rawStatus: created.status, replayed: created.replayed };
    },
  };
}

/**
 * The only environment entry point. Returns null (sending off) unless
 * POSTONCE_TIKTOK_REAL_SENDING_ENABLED is exactly "true" with routing and the
 * adapter configured — and even then refuses. The real sender
 * (createPostOnceTikTokSender) exists and published one owner-authorized
 * private test post from isolated staging, but general multi-customer sending
 * is not authorized: it needs per-business enablement, a scheduled worker and
 * a general claim replacing 0098's single-authorization claim first.
 */
export function createPostOnceTikTokSenderFromEnv(env: Record<string, string | undefined> = process.env): PostOnceTikTokSender | null {
  if (!isPostOnceRealSendingEnabled(env)) return null;
  throw new Error("postonce_real_sending_unavailable_pending_provider_review");
}

/**
 * Strict per-request timeout for post reads: well inside PostOnce's 10-second
 * webhook response budget, leaving room for the claim, reconcile and finish.
 */
export const POSTONCE_POST_READ_TIMEOUT_MS = 5_000;
const POST_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type PostOnceTikTokPostReader = Pick<PostOnceTikTokSender, "getPost">;

/**
 * READ-ONLY post reader (OpenAPI `GET /v1/posts/{id}`, body `{ data: Post }`).
 * It can only read: the client it holds exposes no create-post operation and
 * this object exposes only getPost.
 *
 *   - the id must be a UUID (the documented path format) or no request is made;
 *   - the returned post must be the one asked for;
 *   - every target is mapped field-for-field; a missing account id stays null
 *     (it can never match), missing ids/URLs stay null (private posts never
 *     get one), unknown statuses pass through raw for the database to judge;
 *   - a target for the requested account that names a platform other than
 *     TikTok is a malformed answer, never applied;
 *   - the overall status is carried for diagnostics only.
 * Failures are PostOnceApiError (auth, rate_limited, provider_unavailable,
 * timeout, network, response_interrupted, invalid_response, ...): callers
 * treat every one as "no answer", never as published or failed.
 */
export function createPostOnceTikTokPostReader({ client }: { client: Pick<PostOnceClient, "getPost"> }): PostOnceTikTokPostReader {
  return {
    async getPost({ accountId, postId }) {
      if (typeof postId !== "string" || !POST_UUID.test(postId)) {
        throw new PostOnceApiError("get_post", "validation", null, "post_id_invalid");
      }
      const post = await client.getPost(postId);
      const malformed = () => new PostOnceApiError("get_post", "invalid_response", 200, null);
      if (post.id.toLowerCase() !== postId.toLowerCase()) throw malformed();
      for (const t of post.targets) {
        if (t.accountId === accountId && t.platform !== null && t.platform.toLowerCase() !== "tiktok") throw malformed();
      }
      return {
        postId,
        rawStatus: post.status,
        targets: post.targets.map((t) => ({
          accountId: t.accountId,
          status: t.status,
          platformPostId: t.platformPostId,
          platformPostUrl: t.platformPostUrl,
        })),
      };
    },
  };
}

/**
 * The post reader for approved server paths (today only the unregistered
 * signed webhook route). Null — and so inert — unless the PostOnce adapter
 * (enable flag, partner key, external-id secret) AND TikTok routing are
 * configured; none of these is set in any VOOM environment. Reading never
 * sends: this does not depend on, or enable, POSTONCE_TIKTOK_REAL_SENDING_ENABLED.
 */
export function createPostOnceTikTokPostReaderFromEnv(
  env: Record<string, string | undefined> = process.env,
  fetchImpl?: typeof fetch,
): PostOnceTikTokPostReader | null {
  const config = readPostOnceConfig(env);
  if (!config || !readPostOnceRoutingConfig(env)) return null;
  return createPostOnceTikTokPostReader({
    client: createPostOnceClient({ apiKey: config.apiKey, fetchImpl, timeoutMs: POSTONCE_POST_READ_TIMEOUT_MS }),
  });
}
