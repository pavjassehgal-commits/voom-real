import type { BrandAsset, BrandColours } from '@/lib/brand/assets-client';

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
