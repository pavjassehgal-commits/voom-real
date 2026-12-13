import "server-only";

import { isTikTokPrivacy, type TikTokPrivacy } from "../tiktok/publishing.ts";
import { createPostOnceClient, type PostOnceAccount, type PostOnceClient } from "./client.ts";
import { readPostOnceConfig, type PostOnceConfig } from "./config.ts";
import { postOnceDraftIdempotencyKey, postOnceExternalUserId, type ApprovedContentVersion } from "./tenant.ts";

/**
 * PostOnce TikTok adapter FOUNDATION — server-only, disabled by default and
 * NOT wired into VOOM's publishing boundary (lib/social/publisher.ts), the
 * direct TikTok queue/worker, any route, cron, server action or UI.
 *
 * What it can do:
 *   - start TikTok OAuth at PostOnce for one business and list its accounts,
 *   - prove that a PostOnce TikTok account belongs to a given VOOM business,
 *   - read that creator's live posting options (creator-info),
 *   - create a PostOnce INTERNAL draft (caption only; never delivered to
 *     TikTok, never scheduled, never published).
 *
 * Tenant isolation: every account operation first lists the accounts tagged
 * with THIS business's opaque external_user_id and requires the requested
 * account to be among them. A foreign account id, an account tagged for a
 * different external id, an inactive account, or a creator-info username that
 * differs from the verified account is refused before any further call.
 *
 * Draft identity: the idempotency key is derived from the business id, the
 * immutable VOOM draft id and its exact approved_content_version, never from
 * a caller-chosen string, so two drafts can never collide.
 *
 * Idempotency (verified live in the POC): an identical retry under the same
 * key returns HTTP 201 WITH THE SAME draft id — the status code alone cannot
 * distinguish a replay, so callers compare ids. Changed content under the
 * same key returns 409 `idempotency_key_reused`, surfaced as a non-retryable
 * `idempotency_conflict`. An interrupted or truncated success response is a
 * retryable `response_interrupted`: retrying the same identity reuses the
 * same key, so it can only replay, never duplicate.
 */

export const POSTONCE_INTERNAL_DRAFT_MAX_CHARS = 2200;

export type PostOnceOwnershipErrorCode =
  | "foreign_account_returned"
  | "account_not_owned"
  | "not_a_tiktok_account"
  | "account_inactive"
  | "creator_mismatch"
  | "draft_content_invalid"
  | "draft_replay_mismatch";

export class PostOnceAdapterError extends Error {
  readonly code: PostOnceOwnershipErrorCode;
  readonly retryable = false;
  constructor(code: PostOnceOwnershipErrorCode) {
    super(`postonce_${code}`);
    this.name = "PostOnceAdapterError";
    this.code = code;
  }
}

export interface VerifiedPostOnceTikTokAccount {
  accountId: string;
  username: string | null;
}

export interface PostOnceTikTokCreatorCapabilities {
  accountId: string;
  creatorNickname: string | null;
  creatorUsername: string | null;
  /** Only values VOOM recognises; TikTok has NO default — the UI must not preselect. */
  privacyOptions: TikTokPrivacy[];
  /** Values PostOnce returned that VOOM does not recognise (never offered to users). */
  unrecognisedPrivacyOptions: string[];
  /** False for private creator accounts and unaudited apps: no public option may be shown. */
  publicPostingOffered: boolean;
  commentDisabled: boolean | null;
  duetDisabled: boolean | null;
  stitchDisabled: boolean | null;
  maxVideoPostDurationSec: number | null;
}

export interface PostOnceInternalDraftResult {
  draftId: string;
  idempotencyKey: string;
}

export interface PostOnceTikTokAdapter {
  /** Starts TikTok OAuth at PostOnce for THIS business's opaque external id. */
  startTikTokConnect(input: { businessId: string; redirectUrl: string }): Promise<{ authorizationUrl: string }>;
  /** This business's ACTIVE TikTok accounts at PostOnce (refuses if any foreign account is returned). */
  listTikTokAccounts(input: { businessId: string }): Promise<VerifiedPostOnceTikTokAccount[]>;
  verifyTikTokOwnership(input: { businessId: string; accountId: string }): Promise<VerifiedPostOnceTikTokAccount>;
  /**
   * The account's CURRENT status at PostOnce if it is tagged for THIS business
   * (any status, e.g. needing reconnection), or null if PostOnce does not list
   * it for this business. Refuses if any foreign account is returned.
   */
  getTikTokAccountStatus(input: { businessId: string; accountId: string }): Promise<{ accountId: string; status: string } | null>;
  getTikTokCreatorCapabilities(input: { businessId: string; accountId: string }): Promise<PostOnceTikTokCreatorCapabilities>;
  createInternalDraft(input: {
    businessId: string;
    /** `mara_drafts.id` (immutable uuid). */
    draftId: string;
    /** `mara_drafts.approved_content_version` (bigint >= 1) of the exact approved content. */
    approvedContentVersion: ApprovedContentVersion;
    content: string;
    /** The draft id recorded for this version earlier, if any: a replay must return the same id. */
    knownDraftId?: string | null;
  }): Promise<PostOnceInternalDraftResult>;
}

const normaliseUsername = (value: string | null | undefined) => String(value ?? "").trim().replace(/^@/, "").toLowerCase();

export function createPostOnceTikTokAdapter({ config, client }: { config: PostOnceConfig; client: PostOnceClient }): PostOnceTikTokAdapter {
  async function verify(businessId: string, accountId: string): Promise<PostOnceAccount> {
    const accounts = await tenantAccounts(businessId);
    const account = accounts.find((candidate) => candidate.id === accountId);
    if (!account) throw new PostOnceAdapterError("account_not_owned");
    if (account.platform !== "tiktok") throw new PostOnceAdapterError("not_a_tiktok_account");
    if (account.status !== "active") throw new PostOnceAdapterError("account_inactive");
    return account;
  }

  async function tenantAccounts(businessId: string): Promise<PostOnceAccount[]> {
    const externalUserId = postOnceExternalUserId(businessId, config.externalIdSecret);
    const accounts = await client.listAccounts(externalUserId);
    if (accounts.some((account) => account.externalUserId !== externalUserId)) {
      throw new PostOnceAdapterError("foreign_account_returned");
    }
    return accounts;
  }

  return {
    async startTikTokConnect({ businessId, redirectUrl }) {
      return client.connectTikTok({ externalUserId: postOnceExternalUserId(businessId, config.externalIdSecret), redirectUrl });
    },

    async listTikTokAccounts({ businessId }) {
      return (await tenantAccounts(businessId))
        .filter((account) => account.platform === "tiktok" && account.status === "active")
        .map((account) => ({ accountId: account.id, username: account.username }));
    },

    async verifyTikTokOwnership({ businessId, accountId }) {
      const account = await verify(businessId, accountId);
      return { accountId: account.id, username: account.username };
    },

    async getTikTokAccountStatus({ businessId, accountId }) {
      const account = (await tenantAccounts(businessId)).find((candidate) => candidate.id === accountId && candidate.platform === "tiktok");
      return account ? { accountId: account.id, status: String(account.status) } : null;
    },

    async getTikTokCreatorCapabilities({ businessId, accountId }) {
      const account = await verify(businessId, accountId);
      const info = await client.getTikTokCreatorInfo(account.id);
      if (!info.creatorUsername || normaliseUsername(info.creatorUsername) !== normaliseUsername(account.username)) {
        throw new PostOnceAdapterError("creator_mismatch");
      }
      const privacyOptions = [...new Set(info.privacyLevelOptions.filter(isTikTokPrivacy))];
      return {
        accountId: account.id,
        creatorNickname: info.creatorNickname,
        creatorUsername: info.creatorUsername,
        privacyOptions,
        unrecognisedPrivacyOptions: info.privacyLevelOptions.filter((value) => !isTikTokPrivacy(value)),
        publicPostingOffered: privacyOptions.includes("PUBLIC_TO_EVERYONE"),
        commentDisabled: info.commentDisabled,
        duetDisabled: info.duetDisabled,
        stitchDisabled: info.stitchDisabled,
        maxVideoPostDurationSec: info.maxVideoPostDurationSec,
      };
    },

    async createInternalDraft({ businessId, draftId, approvedContentVersion, content, knownDraftId = null }) {
      // Identity first: a missing or invalid business, draft or approved version is refused before anything else.
      const idempotencyKey = postOnceDraftIdempotencyKey({ businessId, draftId, approvedContentVersion }, config.externalIdSecret);
      const trimmed = typeof content === "string" ? content.trim() : "";
      if (!trimmed || trimmed.length > POSTONCE_INTERNAL_DRAFT_MAX_CHARS) throw new PostOnceAdapterError("draft_content_invalid");
      const draft = await client.createInternalDraft({ content: trimmed, idempotencyKey });
      if (knownDraftId && draft.id !== knownDraftId) throw new PostOnceAdapterError("draft_replay_mismatch");
      return { draftId: draft.id, idempotencyKey };
    },
  };
}

/**
 * The only environment entry point. Returns null unless the owner has
 * explicitly enabled and provisioned PostOnce. Nothing in VOOM calls it yet.
 */
export function createPostOnceTikTokAdapterFromEnv(
  env: Record<string, string | undefined> = process.env,
  fetchImpl: typeof fetch = globalThis.fetch,
): PostOnceTikTokAdapter | null {
  const config = readPostOnceConfig(env);
  if (!config) return null;
  return createPostOnceTikTokAdapter({ config, client: createPostOnceClient({ apiKey: config.apiKey, fetchImpl }) });
}
