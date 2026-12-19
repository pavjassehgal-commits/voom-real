import type { BrandAsset, BrandColours } from '@/lib/brand/assets-client';
import { checkWebsiteUrl } from '@/lib/brand/website';

/** Customer-language wording shared by the blocker and the inline field error. */
const SITE_INVALID_MESSAGE = 'Enter a full website address, like https://yourbusiness.ae.';
/** Optional means empty is fine; a typed address must actually be a public web address. */
function siteIsInvalid(site: string | null | undefined): boolean {
  const typed = (site ?? '').trim();
  return Boolean(typed) && !checkWebsiteUrl(typed).ok;
}

export const SETUP_STEPS = ['Show MARA your business', 'Did MARA get it right?', 'Where and how often?'] as const;
export const SETUP_DRAFT_KEY = 'onboarding_setup_v1';
export type SetupDraft = {
  step: number; updatedAt: number; displayName: string; site: string; description: string;
  name: string; industry: string; offerings: string[]; audience: string[]; goal: string;
  tone: string[]; brief: string; channels: string[]; cadence: string; weekNote: string;
  assets: BrandAsset[]; colours: BrandColours | null; unconfirmedFacts: string[];
};
export function emptySetupDraft(displayName = ''): SetupDraft {
  return {step: 0, updatedAt: 0, displayName, site: '', description: '', name: '', industry: '',
    offerings: [], audience: [], goal: '', tone: [], brief: '', channels: [], cadence: '3x_week',
    weekNote: '', assets: [], colours: null, unconfirmedFacts: []};
}
export function setupBlocker(draft: SetupDraft, step = draft.step): string | null {
  // A typed website must be valid even when the description already satisfies
  // this step — an invalid address is shown beside the field, never accepted
  // silently. Empty stays valid (the field is optional).
  if (step === 0 && siteIsInvalid(draft.site)) return SITE_INVALID_MESSAGE;
  if (step === 0 && !draft.site.trim() && draft.description.trim().split(/\s+/).filter(Boolean).length < 5) return 'Add a website or describe your business in a sentence or two.';
  if (step >= 1) {
    if (!draft.name.trim()) return 'Enter your business name.';
    if (draft.description.trim().split(/\s+/).filter(Boolean).length < 5) return 'Tell MARA a little more — a sentence or two.';
    if (!draft.industry) return 'Pick the kind of business.';
    if (!draft.goal) return 'Choose your main marketing goal.';
  }
  if (step === 2 && !draft.channels.some(channel => ['Instagram', 'TikTok', 'LinkedIn', 'YouTube'].includes(channel))) return 'Choose at least one channel for your first week.';
  return null;
}
/**
 * Per-field validation for the live setup screens (B2). Same rules and the
 * same wording as `setupBlocker`, split by field so each message can render
 * beside the input the moment it applies — never a silent or top-only error.
 */
export type SetupFieldKey = 'site' | 'description' | 'name' | 'industry' | 'goal' | 'channels';
export function setupFieldErrors(draft: SetupDraft, step = draft.step): Partial<Record<SetupFieldKey, string>> {
  // Render-safe: fixtures and restored drafts may predate newer fields, so every
  // read falls back the way `localSetupDraft` merges onto a full default.
  const errors: Partial<Record<SetupFieldKey, string>> = {};
  const description = draft.description ?? '';
  const words = description.trim().split(/\s+/).filter(Boolean).length;
  if (step === 0 && siteIsInvalid(draft.site)) errors.site = SITE_INVALID_MESSAGE;
  if (step === 0 && !(draft.site ?? '').trim() && words < 5) errors.description = 'Add a website or describe your business in a sentence or two.';
  if (step >= 1) {
    if (!(draft.name ?? '').trim()) errors.name = 'Enter your business name.';
    if (words < 5) errors.description = 'Tell MARA a little more — a sentence or two.';
    if (!draft.industry) errors.industry = 'Pick the kind of business.';
    if (!draft.goal) errors.goal = 'Choose your main marketing goal.';
  }
  if (step === 2 && !(draft.channels ?? []).some(channel => ['Instagram', 'TikTok', 'LinkedIn', 'YouTube'].includes(channel))) {
    errors.channels = 'Choose at least one channel for your first week.';
  }
  return errors;
}

export function setupCacheKey(ownerId: string): string { return `voom:setup:v1:${ownerId}`; }
/** Local cache is an owner-bound recovery copy, never authority for permissions or completion. */
export function localSetupDraft(raw: string | null, ownerId: string, saved: SetupDraft): SetupDraft {
  try {
    const value = JSON.parse(raw ?? 'null');
    const draft = value?.draft;
    if (value?.ownerId === ownerId && draft && Number.isSafeInteger(draft.updatedAt) && draft.updatedAt > saved.updatedAt
      && [0, 1, 2].includes(draft.step) && typeof draft.description === 'string' && typeof draft.name === 'string'
      && Object.entries(emptySetupDraft()).every(([key, fallback]) => Array.isArray(fallback) ? Array.isArray(draft[key]) : fallback === null ? draft[key] === null || typeof draft[key] === 'object' : typeof draft[key] === typeof fallback)) return {...saved, ...draft};
  } catch { /* Use the confirmed server snapshot. */ }
  return saved;
}
export function firstWeekRequest(ownerId: string, draft: SetupDraft): RequestInit {
  return {method: 'POST', headers: {'Content-Type': 'application/json', 'X-VOOM-Owner': ownerId},
    body: JSON.stringify({stage: 'planning_only', cadence: draft.cadence, weeklyNote: draft.weekNote})};
}
export function firstWeekReady(body: {snapshot?: {items?: unknown[]}; outcome?: {state?: string}}): boolean {
  return ['added', 'already_up_to_date'].includes(body.outcome?.state ?? '') && Boolean(body.snapshot?.items?.length);
}

/** Called only after prepareSetupWeek has confirmed the owner's setup was saved. */
export function firstWeekFailureMessage(body: {error?: string; outcome?: {state?: string}}, status: number): string {
  if (status === 429) return 'Your setup progress is saved. Please wait a few minutes and retry building your first week.';
  if (status >= 500 && body.outcome?.state === 'failed') return 'Content generation is temporarily unavailable. Your setup progress is saved. Retry building your first week; any posts already saved will be reused.';
  return body.error ?? 'Your setup progress is saved, but the first week is not ready yet. Retry to fill only the missing posts.';
}
