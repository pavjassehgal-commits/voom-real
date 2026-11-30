import type { AudienceEligibilityPreview } from "@/lib/contacts/types";
import type { BrandAsset, BrandColours } from "@/lib/brand/assets";

export type { AudienceEligibilityPreview } from "@/lib/contacts/types";

export interface OnboardingAnswers {
  displayName: string;
  desc: string;
  name: string;
  /**
   * Optional website. Persisted through the existing email brand profile
   * (`voom_email_brands.website`, migration 0041) — the only place Voom
   * genuinely uses a website (marketing-email link and default CTA
   * destination). No other consumer exists, so nothing else claims to use it.
   */
  site: string;
  industry: string;
  customer: string[];
  goal: string;
  tone: string[];
  channels: string[];
  freq: string;
  /** A real automation mode (manual | assisted | autopilot) or "" until chosen. */
  auto: string;
  /** Brand Kit v2 answers collected by the new screens (kit-only, not on `businesses`). */
  offerings: string[];
  rules: string[];
  words: string[];
  notes: string;
  facts: string[];
  brief: string;
  /**
   * Slice 4: what MARA read from the description, or null when the read was
   * skipped or failed. `learnedFor` is the description text that was read, so
   * going back and pressing "Send to MARA" on the same text does not call
   * the AI again.
   */
  learned: BrandLearned | null;
  learnedFor: string;
  /** "failed" after an AI read that did not work (the basics screen says so); "" otherwise. */
  learnedNote: "" | "failed";
  /** Kit answer keys whose current value is MARA's guess, accepted unchanged. Editing a field removes its key. */
  fromMara: BrandLearnedKey[];
  /** Facts MARA found that the owner has not ticked. Stored aside, never used in captions. */
  factsUnconfirmed: string[];
  /** Slice 5: images uploaded on "Give MARA your brand" (stored in the private bucket, saved with the kit at Finish). */
  assets: BrandAsset[];
  /** Slice 5: the two brand colours, computed from the logo or picked; null until a logo or a pick. */
  colours: BrandColours | null;
  /** Slice 5: one-hour preview links for the uploads, by path. Screen-only, never saved. */
  assetPreviews: Record<string, string>;
  /** Slice 6: the sample captions the owner sorted on the voice screen ("Sounds like us" / "Not us"). Saved as the kit's voice samples. */
  liked: string[];
  disliked: string[];
  /**
   * Slice 6: the captions MARA wrote for the voice screen (screen-only, not
   * saved), the answers they were written from (`samplesFor`, so going back
   * to the screen does not call the AI again for the same answers) and
   * "failed" / "off" when the write did not work or no text model is set up.
   */
  samples: string[];
  samplesFor: string;
  samplesNote: "" | "failed" | "off";
  /**
   * Slice 7: the website read started when leaving "Give MARA your brand".
   * `text` is the capped block the extraction gets (screen-only, never
   * saved); `look` is what the homepage screenshot told MARA.
   */
  website: OnboardingWebsiteRead;
  /** Which sources MARA's last read used ("" before any read). */
  learnedWith: "" | "description" | "description+website";
  /** True while the description box holds the draft taken from the website's own words; typing clears it. */
  descFromWebsite: boolean;
}

export interface OnboardingWebsiteRead {
  url: string;
  status: "" | "reading" | "ready" | "empty" | "failed";
  /** Plain reason when failed or empty. */
  reason: string;
  text: string;
  pageTitles: string[];
  fetchedAt: string;
  look: { look: string; styleTags: string[]; subject: string } | null;
  lookStatus: "" | "ready" | "off" | "failed";
}

/** The kit answer keys MARA's reading can fill (slice 4). `facts` means the unconfirmed list. */
export type BrandLearnedKey = "name" | "category" | "offerings" | "audience" | "goal" | "personality" | "brief" | "facts";

/** One structured AI read of the description; every value is a guess for the owner to confirm. */
export interface BrandLearned {
  name: string;
  category: string;
  offerings: string[];
  audience: string[];
  goal: string;
  personality: string[];
  brief: string;
  facts: string[];
}

/** The kit-only answers onboarding saves as brand kit version 1. */
export interface OnboardingKitInput {
  brief: string;
  offerings: string[];
  rules: string[];
  words: string[];
  notes: string;
  facts: string[];
  /** The mode the user wanted when their plan did not allow it (for the upgrade prompt). */
  wantedAutomation?: string;
  /** Slice 4: answer keys whose saved value is MARA's reading of the description, accepted unchanged. */
  fromDescription?: string[];
  /** Slice 4: facts MARA found that the owner did not confirm. Never read by generation. */
  factsUnconfirmed?: string[];
  /** Slice 5: the uploaded logo, product photos and past posts (references only). Omitted when none. */
  assets?: BrandAsset[];
  /** Slice 5: the two brand colours (computed from the logo, or picked). Omitted when none. */
  colours?: BrandColours;
  /** Slice 6: the sample captions sorted on the voice screen. Omitted when none were sorted. */
  voiceSamples?: { liked: string[]; disliked: string[] };
  /** Slice 7: a small record of the website read (never the text or the image). Omitted when no site was read. */
  website?: { url: string; status: "ready" | "empty"; fetchedAt: string; pageTitles: string[]; look?: { look: string; styleTags: string[] } };
  /** Slice 7: what MARA's accepted guesses were read from; "description" when absent. */
  readSource?: "description" | "website";
}

export interface Toast {
  id: number;
  msg: string;
  kind: "ok" | "err" | "warn" | "info";
  /** How many times this exact message has been raised while on screen. */
  count: number;
  /** Changes on every repeat, so the host restarts its expiry and re-announces it. */
  seq: number;
}

export interface ProfileRecord {
  user_id: string;
  display_name: string | null;
  created_at: string;
  updated_at: string;
}

export interface BusinessRecord {
  id: string;
  owner_user_id: string;
  brand_name: string | null;
  brand_description: string | null;
  industry: string | null;
  target_customer: string[];
  main_goal: string | null;
  brand_personality: string[];
  preferred_channels: string[];
  monthly_ad_budget: string | null;
  content_frequency: string | null;
  automation_level: string | null;
  publishing_permission: string | null;
  /** AI Media Spending (migration 0031). Absent = shipped default. */
  allow_automatic_paid_media?: boolean | null;
  monthly_media_budget_usd?: number | string | null;
  /** Plan (migration 0035). free | pro | max */
  plan?: string | null;
  onboarding_completed: boolean;
  created_at: string;
  updated_at: string;
}

export interface BusinessProfileInput {
  displayName: string;
  brandName: string;
  brandDescription: string;
  industry: string;
  targetCustomer: string[];
  mainGoal: string;
  brandPersonality: string[];
  preferredChannels: string[];
  monthlyAdBudget: string;
  contentFrequency: string;
  automationLevel: string;
  publishingPermission: string;
}

/**
 * What the onboarding wizard saves. Everything in `BusinessProfileInput`
 * lands on `businesses`; the optional website goes through the existing
 * `upsert_email_brand` path into `voom_email_brands.website` (its only real
 * consumer is the Branded Email Engine). Saving the website is best-effort:
 * it can never fail the onboarding itself.
 */
export interface OnboardingInput extends BusinessProfileInput {
  website?: string;
  /** Brand Kit v2 (slice 3): written into brand kit version 1 alongside the core answers. */
  kit?: OnboardingKitInput;
}

export type CampaignStatus = "draft" | "approved" | "rejected";

/**
 * 'multi' is the Automated Campaigns container (migration 0033); 'sms' remains
 * readable for historical campaigns but can no longer be created.
 */
export type CampaignKind = "email" | "sms" | "multi";

export interface CampaignRecord {
  id: string;
  /** Present on owner-scoped rows; the delivery route is the authoritative source. */
  owner_user_id?: string;
  kind: CampaignKind;
  name: string;
  objective: string;
  /** Free-text audience description; display-only, never a recipient source. */
  audience: string;
  /** Linked audience id (migration 0020). When set, sends target the audience
   *  resolved server-side at send time — never a client-supplied list. */
  audience_id: string | null;
  subject: string | null;
  preview_text: string | null;
  content: string;
  /** Explicit campaign destination for the CTA button (migration 0041). */
  cta_url?: string | null;
  proposed_send_at: string | null;
  status: CampaignStatus;
  approved_at?: string | null;
  /** E1: database-managed email content version. */
  content_version?: number;
  /** E1: whether the approval names an exact reviewed version. */
  approval_provenance?: "owner_versioned" | "legacy_unversioned" | null;
  /** E1: the exact approval a Send must name (refused if it is no longer current). */
  approval_id?: string | null;
  // Automated Campaigns (migration 0033) — null/absent for legacy campaigns.
  is_automated?: boolean | null;
  goal?: import("@/lib/campaign/types").CampaignGoal | null;
  start_at?: string | null;
  end_at?: string | null;
  offer_details?: string | null;
  campaign_notes?: string | null;
  generated_summary?: string | null;
  parent_campaign_id?: string | null;
  /** Campaigns v3 (migration 0045): the campaign's authoritative channels.
   *  NULL only on historical rows that predate v3 and were never backfilled. */
  channels?: import("@/lib/campaign/types").CampaignChannel[] | null;
  /** Campaigns v3 (migration 0045): how the campaign was created. Separate
   *  from the workspace automation mode (Manual/Assisted/Autopilot). */
  creation_method?: import("@/lib/campaign/types").CampaignCreationMethod;
  created_at: string;
  updated_at: string;
}

export interface CampaignRecipientRecord {
  id: string;
  /** Present on the RPC `returning *` rows the delivery route consumes. */
  owner_user_id?: string;
  contact: string;
  contact_name: string | null;
  consent_at: string;
  consent_source: string;
  opt_out_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface CampaignSendRecord {
  id: string;
  recipient_id: string;
  channel: "email" | "sms";
  /**
   * Provider literal as persisted by migration 0018 (`claim_campaign_send`
   * writes 'twilio' for SMS sends). The runtime SMS provider is ClickSend; the
   * stored literal is a known architecture limitation and is not changed here.
   */
  provider: "resend" | "twilio";
  provider_message_id: string | null;
  provider_status: string | null;
  internal_status: "queued" | "sending" | "accepted" | "delivered" | "failed" | "skipped";
  attempts: number;
  last_error_code: string | null;
  last_error_message: string | null;
  claimed_at: string | null;
  accepted_at: string | null;
  delivered_at: string | null;
  created_at: string;
  updated_at: string;
}

/** `unknown` (E1): the provider outcome is not known — never shown as sent. */
export type CampaignDeliveryState = "ready" | "sending" | "unknown" | "accepted" | "delivered" | "failed";

export interface CampaignProviderAvailability {
  provider: "resend" | "retired";
  label: string;
  configured: boolean;
  deliveryTrackingConfigured: boolean;
  missingEnv: string[];
}

/** Aggregate of campaign_sends rows by internal status — truthful counts only. */
export interface CampaignSendSummary {
  total: number;
  queued: number;
  sending: number;
  accepted: number;
  delivered: number;
  failed: number;
  skipped: number;
}

/** Truthful outcome for one audience send attempt. Destination is masked. */
export interface AudienceSendResultEntry {
  destination: string;
  /** `unknown` is never counted or shown as accepted (E1). */
  status: "accepted" | "unknown" | "failed" | "skipped";
  detail?: string;
}

/** Summary of an explicit audience send. Counts are always truthful: accepted
 *  means the provider accepted the message, never that it was delivered. */
export interface AudienceSendResults {
  attempted: number;
  accepted: number;
  /** Provider outcome unknown: kept for review, never retried automatically. */
  unknown: number;
  failed: number;
  /** Already sent/in flight (never resent), opted out, or not claimable. */
  skipped: number;
  /** Eligible destinations beyond the per-send cap — left unsent. */
  overLimit: number;
  cap: number;
  recipients: AudienceSendResultEntry[];
}

export interface CampaignDeliveryView {
  recipient: CampaignRecipientRecord | null;
  send: CampaignSendRecord | null;
  /** Present when the campaign targets an audience (eligibility re-resolved
   *  on the server; destinations masked). */
  audience: AudienceEligibilityPreview | null;
  /** All recorded sends for this campaign, by internal status. */
  sendsSummary: CampaignSendSummary;
  state: CampaignDeliveryState | null;
  provider: CampaignProviderAvailability;
  canSend: boolean;
  note: string;
  schemaReady: boolean;
  /** E1 send truth (eligibility, bound approval, per-envelope states). */
  e1?: CampaignE1DeliveryView | null;
}

export interface CampaignE1DeliveryView {
  eligibility: string;
  approvalId: string | null;
  contentVersion: number;
  provenance: "owner_versioned" | "legacy_unversioned" | null;
  eligibilityMessage: string | null;
  counts: { created: number; dispatching: number; accepted: number; delivered: number; unknown: number; provider_refused: number; blocked: number };
  legacyUnresolved: number;
  unresolved: Array<{ envelopeId: string; destination: string; state: "unknown" | "provider_refused" | "dispatching"; replayOpen: boolean; replayDeadline: string | null }>;
}
