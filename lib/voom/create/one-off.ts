import { featureVisible } from "../feature-visibility.ts";

/**
 * Track A8a — "Make one post" (blueprint section 1, "Create a post outside
 * the plan"). Pure, client-safe rules shared by the Create screen, the
 * caption-draft route and the tests.
 *
 * The screen only chooses WHERE and WHAT; every draft is created through the
 * existing routes (`/api/posts` for Instagram/TikTok/YouTube, the LinkedIn
 * drafts route for LinkedIn) and edited in the existing UnifiedEditor, so
 * scheduling, approval, version and queue rules are not duplicated here.
 */

export type OneOffChannel = "instagram" | "linkedin" | "tiktok" | "youtube";
export type OneOffKind = "instagram_post" | "reel" | "story" | "linkedin_text" | "tiktok_video" | "youtube_short" | "youtube_video";
export type OneOffMode = "mara" | "manual";

export interface OneOffFormat { kind: OneOffKind; label: string; detail: string }
export interface OneOffChannelOption { channel: OneOffChannel; label: string; formats: OneOffFormat[]; note: string }

/** The working title and the LinkedIn starter text come from this; /api/posts caps a concept at 160. */
export const ONE_OFF_TOPIC_MAX = 160;

const CHANNELS: OneOffChannelOption[] = [
  {
    channel: "instagram", label: "Instagram",
    formats: [
      { kind: "instagram_post", label: "Post", detail: "A picture or text post for the feed." },
      { kind: "reel", label: "Reel", detail: "A short vertical video." },
      { kind: "story", label: "Story", detail: "A quick update that disappears after 24 hours." },
    ],
    note: "Add or make the picture in the editor. Nothing is posted until you approve and schedule it.",
  },
  {
    channel: "linkedin", label: "LinkedIn",
    formats: [{ kind: "linkedin_text", label: "Text post", detail: "Words only." }],
    note: "LinkedIn posts are words only. Nothing is posted until you approve and schedule it.",
  },
  {
    channel: "tiktok", label: "TikTok",
    formats: [{ kind: "tiktok_video", label: "Video", detail: "TikTok is video only." }],
    note: "TikTok needs a video. Add your own video in the editor; Voom does not make one here.",
  },
  {
    channel: "youtube", label: "YouTube",
    formats: [
      { kind: "youtube_short", label: "Short", detail: "A short vertical video." },
      { kind: "youtube_video", label: "Video", detail: "A longer horizontal video." },
    ],
    note: "YouTube needs a video. Add it in the editor.",
  },
];

/**
 * Channels offered on Create. Email is never offered. YouTube is shown only to
 * an owner who already has a YouTube connection (the accepted Wave 2.2 rule:
 * visibility only — it is not an entitlement or a publishing check).
 */
export function oneOffChannels(options: { youtube: boolean }): OneOffChannelOption[] {
  return CHANNELS.filter((entry) => entry.channel !== "youtube" || featureVisible("youtube", options.youtube));
}

export function oneOffChannel(channel: unknown, options: { youtube: boolean }): OneOffChannelOption | null {
  return oneOffChannels(options).find((entry) => entry.channel === channel) ?? null;
}

/** The kind is valid only on its own channel (TikTok is video only, LinkedIn text only). */
export function oneOffKindAllowed(channel: unknown, kind: unknown, options: { youtube: boolean }): kind is OneOffKind {
  return Boolean(oneOffChannel(channel, options)?.formats.some((format) => format.kind === kind));
}

export function channelOfKind(kind: OneOffKind): OneOffChannel {
  if (kind === "linkedin_text") return "linkedin";
  if (kind === "tiktok_video") return "tiktok";
  if (kind === "youtube_short" || kind === "youtube_video") return "youtube";
  return "instagram";
}

/** Caption limits the existing editors enforce (Plan words use the same numbers). */
export function oneOffCaptionMax(kind: OneOffKind): number {
  if (kind === "linkedin_text") return 3000;
  if (kind === "youtube_short" || kind === "youtube_video") return 4000;
  return 2200;
}

export function cleanTopic(value: unknown): string {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, ONE_OFF_TOPIC_MAX) : "";
}

export interface OneOffWords { title: string; caption: string }

export interface OneOffCreateRequest { url: string; body: Record<string, unknown> }

/**
 * The exact request for the existing create route. `id` is chosen by the
 * browser once per attempt and reused on retry, so a repeated click or a
 * retried network call returns the same draft instead of making another.
 * Without MARA's words the draft starts from the owner's topic, as today.
 */
export function oneOffCreateRequest(input: { id: string; kind: OneOffKind; topic: string; words?: OneOffWords | null }): OneOffCreateRequest {
  const topic = cleanTopic(input.topic);
  const title = cleanTopic(input.words?.title) || topic;
  const caption = (input.words?.caption ?? "").trim().slice(0, oneOffCaptionMax(input.kind));
  if (input.kind === "linkedin_text") {
    return { url: "/api/integrations/linkedin/drafts", body: { id: input.id, text: caption || topic } };
  }
  const body: Record<string, unknown> = { id: input.id, kind: input.kind, origin: input.words ? "mara" : "own_asset", concept: title };
  if (caption) {
    // YouTube keeps its words in the description; every other channel in the caption.
    if (input.kind === "youtube_short" || input.kind === "youtube_video") body.description = caption;
    else body.caption = caption;
  }
  return { url: "/api/posts", body };
}

/** One attempt = one browser-chosen draft id (and MARA's words once drafted). */
export interface OneOffAttempt { key: string; id: string; words: OneOffWords | null }

/**
 * Retrying the SAME request (same button, format and topic) keeps the same id
 * and MARA's already-drafted words, so the server returns the draft it already
 * made and MARA is not asked twice. Any change starts a fresh attempt.
 */
export function oneOffAttempt(current: OneOffAttempt | null, input: { mode: OneOffMode; kind: OneOffKind; topic: string }, makeId: () => string): OneOffAttempt {
  const key = `${input.mode}|${input.kind}|${cleanTopic(input.topic)}`;
  return current?.key === key ? current : { key, id: makeId(), words: null };
}

/** Every ordinary "Create" button leads here; there is no second create flow. */
export const ONE_OFF_CREATE_PATH = "/app/studio";

/** A Create link, optionally starting on a format (Home's quick create). */
export function oneOffCreateHref(kind?: OneOffKind): string {
  return kind ? `${ONE_OFF_CREATE_PATH}?kind=${encodeURIComponent(kind)}` : ONE_OFF_CREATE_PATH;
}

/**
 * The format the screen starts on. A requested format is honoured only when
 * this owner may use it (YouTube needs a connection); anything else starts on
 * an Instagram post, so a link can never reveal a hidden channel.
 */
/**
 * The hidden channel a requested format belongs to (today only YouTube, which
 * Create offers once a YouTube channel is connected — the accepted Wave 2.2
 * rule). Create shows a notice instead of switching formats silently; null
 * when the request is offered, absent or unknown.
 */
export function unavailableOneOffChannel(requested: unknown, options: { youtube: boolean }): OneOffChannel | null {
  if (oneOffChannels(options).some((entry) => entry.formats.some((format) => format.kind === requested))) return null;
  return CHANNELS.find((entry) => entry.formats.some((format) => format.kind === requested))?.channel ?? null;
}

export function initialOneOffKind(requested: unknown, options: { youtube: boolean }): OneOffKind {
  for (const entry of oneOffChannels(options)) {
    if (entry.formats.some((format) => format.kind === requested)) return requested as OneOffKind;
  }
  return "instagram_post";
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (value: unknown): value is string => typeof value === "string" && UUID_PATTERN.test(value);
