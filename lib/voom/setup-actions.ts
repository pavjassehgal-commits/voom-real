'use server';

import { logout } from '@/app/app/actions';
import { revalidatePath } from 'next/cache';
import { createClient } from '@/utils/supabase/server';
import { createAdminClient } from '@/utils/supabase/admin';
import { getCurrentUser } from './server-data';
import { appendBrandKitVersion } from '@/lib/brand/versions';
import { brandHubValues } from '@/lib/brand/sections';
import { signBrandAssetUrls } from '@/lib/brand/asset-storage';
import { normalizeCadence } from './cadence';
import { Q_INDUSTRY, Q_GOAL } from './onboardingData';
import { saveOnboarding, type SaveResult } from './mutations';
import { marketingPlanSnapshot } from './workflow/marketing-plan';
import { loadWorkflowSnapshot } from './workflow/read';
import { emptySetupDraft, SETUP_DRAFT_KEY, setupBlocker, type SetupDraft } from './setup';
import { parseSetupDraft } from './setup-schema';
import type { BusinessRecord } from './types';

async function ownerContext(expectedOwner?: string) {
  const user = await getCurrentUser();
  if (!user || (expectedOwner !== undefined && user.id !== expectedOwner)) throw new Error('Your account changed. Sign in again and reload setup.');
  const db = await createClient();
  const result = await db.from('businesses').select('*').eq('owner_user_id', user.id).maybeSingle();
  if (result.error) throw new Error('Your saved business could not be read. Reload setup to retry.');
  return {user, db, business: result.data as BusinessRecord | null};
}

export async function loadSetupState() {
  const {user, db, business} = await ownerContext();
  if (business?.onboarding_completed) return {ownerId: user.id, completed: true, draft: emptySetupDraft(), previews: {}};
  const [kitResult, profileResult, youtubeResult] = await Promise.all([
    db.from('brand_kits').select('answers,brief,assets').eq('owner_user_id', user.id).order('version', {ascending: false}).limit(1).maybeSingle(),
    db.from('profiles').select('display_name').eq('user_id', user.id).maybeSingle(),
    // Identity only, under the owner's RLS client: never read tokens or refresh OAuth.
    db.from('youtube_connections').select('owner_user_id').eq('owner_user_id', user.id).maybeSingle(),
  ]);
  if (kitResult.error || profileResult.error || youtubeResult.error) throw new Error('Your saved setup could not be read. Reload to retry; nothing has been replaced.');
  const kit = kitResult.data;
  const values = brandHubValues(business, kit);
  const saved = parseSetupDraft(kit?.answers?.[SETUP_DRAFT_KEY], user.id);
  const base: SetupDraft = {...emptySetupDraft(profileResult.data?.display_name ?? ''),
    name: values.basics.name, description: values.basics.description, industry: Q_INDUSTRY.some(([, label]) => label === values.basics.category) ? values.basics.category : '',
    offerings: values.offerings.offerings, audience: values.audience.audience, goal: Q_GOAL.some(([, label]) => label === values.audience.goal) ? values.audience.goal : '',
    tone: values.voice.personality, brief: values.brief.brief, channels: values.operate.channels,
    cadence: normalizeCadence(values.operate.pace) === '5x_week' ? '3x_week' : normalizeCadence(values.operate.pace),
    assets: values.assets.assets, colours: values.assets.colours ?? null, unconfirmedFacts: values.facts.unconfirmed,
    site: typeof kit?.answers?.sources?.website?.url === 'string' ? kit.answers.sources.website.url : '',
  };
  const draft = saved ?? base;
  // Fresh signed previews are screen-only and never stored in the progress record.
  const previews = draft.assets.length ? await signBrandAssetUrls(createAdminClient(), user.id, draft.assets.map(asset => asset.path)) : {};
  const hasYouTubeHistory = Boolean(youtubeResult.data) || [business?.preferred_channels, values.operate.channels, saved?.channels]
    .some(channels => channels?.includes('YouTube'));
  return {ownerId: user.id, completed: false, draft, previews, hasYouTubeHistory};
}

export async function saveSetupProgress(expectedOwner: string, raw: unknown): Promise<SaveResult> {
  try {
    const {user, db, business} = await ownerContext(expectedOwner);
    if (business?.onboarding_completed) return {ok: false, error: 'Setup is already complete. Open your Plan.'};
    const draft = parseSetupDraft(raw, user.id);
    if (!draft) return {ok: false, error: 'Some setup answers are invalid. Shorten them and retry.'};
    // This owns only the progress key. Confirmed kit fields and assets carry forward unchanged.
    const result = await appendBrandKitVersion(db, user.id, {source: 'onboarding',
      answers: {[SETUP_DRAFT_KEY]: draft}, changeSummary: 'Setup progress saved', skipUnchanged: true});
    return result ? {ok: true} : {ok: false, error: 'Progress could not be saved. Your answers are still on this device; retry before leaving.'};
  } catch (reason) { return {ok: false, error: reason instanceof Error ? reason.message : 'Progress could not be saved.'}; }
}

export async function prepareSetupWeek(expectedOwner: string, raw: unknown): Promise<SaveResult> {
  try {
    const {user, business} = await ownerContext(expectedOwner);
    if (business?.onboarding_completed) return {ok: false, error: 'Setup is already complete. Open your Plan.'};
    const draft = parseSetupDraft(raw, user.id);
    if (!draft) return {ok: false, error: 'Some setup answers are invalid.'};
    const blocker = setupBlocker(draft, 2);
    if (blocker) return {ok: false, error: blocker};
    const progress = await saveSetupProgress(expectedOwner, draft);
    if (!progress.ok) return progress;
    // The database receipt scopes the new-account Assisted default; no grant occurs during setup.
    return await saveOnboarding({setupFlow: 'three_screen', displayName: draft.displayName.trim() || draft.name.trim(),
      brandName: draft.name, brandDescription: draft.description, industry: draft.industry,
      targetCustomer: draft.audience, mainGoal: draft.goal, brandPersonality: draft.tone,
      preferredChannels: draft.channels, monthlyAdBudget: '', contentFrequency: draft.cadence,
      automationLevel: business ? '' : 'assisted', publishingPermission: '', website: draft.site,
      kit: {brief: draft.brief, offerings: draft.offerings, rules: [], words: [], notes: '', facts: [],
        factsUnconfirmed: draft.unconfirmedFacts, ...(draft.assets.length ? {assets: draft.assets} : {}),
        ...(draft.colours ? {colours: draft.colours} : {})}});
  } catch (reason) { return {ok: false, error: reason instanceof Error ? reason.message : 'Setup could not be saved.'}; }
}

export async function completeSetupWeek(expectedOwner: string): Promise<SaveResult> {
  try {
    const {user, db, business} = await ownerContext(expectedOwner);
    if (business?.onboarding_completed) return {ok: true};
    if (!business || !business.brand_name?.trim() || (business.brand_description ?? '').trim().split(/\s+/).filter(Boolean).length < 5
      || !business.industry || !business.main_goal || !business.preferred_channels?.some(channel => ['Instagram', 'TikTok', 'LinkedIn', 'YouTube'].includes(channel))) {
      return {ok: false, error: 'Confirm your business details and channels before finishing setup.'};
    }
    const snapshot = marketingPlanSnapshot(await loadWorkflowSnapshot(createAdminClient(), user.id));
    if (!snapshot.items.some(item => item.failedStage !== 'rejected' && item.status !== 'failed')) return {ok: false, error: 'Your first week is not saved yet. Retry building it.'};
    const saved = await db.from('businesses').update({onboarding_completed: true}).eq('owner_user_id', user.id).select('id').maybeSingle();
    if (saved.error || !saved.data) return {ok: false, error: 'Your week is saved, but setup completion could not be confirmed. Retry safely.'};
    revalidatePath('/app', 'layout');
    return {ok: true};
  } catch { return {ok: false, error: 'Your first week could not be confirmed. Retry; existing drafts will be reused.'}; }
}

/** Refuse an old onboarding tab signing out a different account after a switch. */
export async function signOutSetup(expectedOwner: string): Promise<void> {
  const user = await getCurrentUser();
  if (!user || user.id !== expectedOwner) throw new Error('Your account changed. Reload before signing out.');
  await logout();
}
