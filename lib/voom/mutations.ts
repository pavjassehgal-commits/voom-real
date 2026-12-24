"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/utils/supabase/server";
import { createAdminClient } from "@/utils/supabase/admin";
import { getCurrentUser } from "./server-data";
import { normalizeMediaSpendSettings, type MediaSpendSettings } from "@/lib/mara/media-spend";
import { normalizeWebsiteUrl, WEBSITE_NOT_SAVED_NOTICE } from "./website";
import { appendBrandKitVersion, brandKitAnswersFromOnboarding, brandKitAnswersFromProfile } from "@/lib/brand/versions";
import { cleanBrandAssets, cleanBrandColours, isOwnBrandAssetPath } from "@/lib/brand/assets";
import { syncBrandToEmail } from "@/lib/brand/email-sync";
import { removeUnreferencedBrandAssets } from "@/lib/brand/asset-storage";
import { onboardingAutomationMode } from "./automation";
import { businessInputError } from "./business-input";
import { loadStarterCreditState } from "@/lib/billing/starter";
import { canGenerateAutomaticMedia, canUseAutomationMode, normalizePlan } from "@/lib/billing/plans";
import type { BusinessProfileInput, OnboardingInput } from "./types";

/** `notice` is a non-fatal message worth showing (the save itself succeeded). */
export type SaveResult = { ok: true; notice?: string } | { ok: false; error: string };

const GENERIC_ERROR = "We couldn't save that. Please try again.";

function saveError(error: { code?: string }): string {
  if (error.code === "42501") {
    return "Voom's database permissions are not configured yet. Apply the latest Supabase migration, then try again.";
  }
  return GENERIC_ERROR;
}

export async function saveOnboarding(input: OnboardingInput): Promise<SaveResult> {
  const user = await getCurrentUser();
  if (!user) return { ok: false, error: "Your session has expired. Please log in again." };

  const invalid = businessInputError(input);
  if (invalid) return { ok: false, error: invalid };
  if (input.setupFlow === "three_screen" && (!input.displayName.trim() || !input.brandName.trim()
    || input.brandDescription.trim().split(/\s+/).filter(Boolean).length < 5 || !input.industry || !input.mainGoal
    || !input.preferredChannels.some(channel => ["Instagram", "TikTok", "LinkedIn", "YouTube"].includes(channel)))) {
    return {ok: false, error: "Confirm your business details and choose a channel before building the week."};
  }
  const supabase = await createClient();

  const { error: profileError } = await supabase
    .from("profiles")
    .upsert({ user_id: user.id, display_name: input.displayName.trim() || null }, { onConflict: "user_id" });
  if (profileError) return { ok: false, error: saveError(profileError) };

  // The answer saves only a mode the account's plan includes (a new account is
  // Free, so only Manual). Anything else — or an unreadable plan — saves no
  // mode at all: the owner then chooses one in Automations, where the plan is
  // checked again. Migration 0071 enforces the same rule in the database.
  const requestedMode = onboardingAutomationMode(input.automationLevel);
  const { data: currentPlan, error: planError } = await supabase.from("businesses")
    .select("plan,onboarding_completed").eq("owner_user_id", user.id).maybeSingle();
  // Do not guess whether to insert when the owner-scoped read is unavailable.
  if (planError) return { ok: false, error: saveError(planError) };
  if (input.setupFlow && currentPlan?.onboarding_completed) return {ok: false, error: "Setup is already complete. Open your Plan."};
  let starterEligible=false;
  if(requestedMode==='assisted' && normalizePlan(currentPlan?.plan)==='free') {
    try {starterEligible=(await loadStarterCreditState(createAdminClient(),user.id)).eligible;}
    catch {return {ok:false,error:'Your account eligibility could not be verified. Retry safely.'};}
  }
  const onboardingMode = requestedMode && !planError
    && canUseAutomationMode(normalizePlan((currentPlan as { plan?: string | null } | null)?.plan), requestedMode, starterEligible)
    ? requestedMode : null;
  const businessValues = {
      owner_user_id: user.id,
      brand_name: input.brandName.trim() || null,
      brand_description: input.brandDescription.trim() || null,
      industry: input.industry || null,
      target_customer: input.targetCustomer,
      main_goal: input.mainGoal || null,
      brand_personality: input.brandPersonality,
      preferred_channels: input.preferredChannels,
      ...(!input.setupFlow ? {monthly_ad_budget: input.monthlyAdBudget || null} : {}),
      content_frequency: input.contentFrequency || null,
      // Onboarding saves the canonical mode its answer describes (Manual or
      // Assisted — never Autopilot). An unknown or skipped answer leaves the
      // stored mode untouched rather than inventing one.
      ...(onboardingMode ? { automation_level: onboardingMode } : {}),
      ...(input.publishingPermission ? { publishing_permission: input.publishingPermission } : {}),
    };
  // INSERT guards run before ON CONFLICT. An upsert of an existing Pro
  // business without a plan would therefore validate Assisted against the
  // candidate row's default Free plan. Never send or trust a client plan:
  // update the existing owner row under RLS; only genuinely new rows insert.
  const insertValues={...businessValues};
  // Initialization is INSERT-only. Resume and a concurrent INSERT-conflict
  // recovery must never reapply a default over a subsequently chosen mode.
  if(input.setupFlow) delete businessValues.automation_level;
  let saved = currentPlan
    ? await supabase.from("businesses").update(businessValues)
        .eq("owner_user_id", user.id).select("id").maybeSingle()
    : await supabase.from("businesses").insert(insertValues).select("id").single();
  // The unique owner key prevents two tabs from inserting two businesses.
  // An ambiguous/retried INSERT reuses the owner row, without sending a client plan.
  if (input.setupFlow && saved.error?.code === "23505") {
    const latest = await supabase.from("businesses").select("id,onboarding_completed").eq("owner_user_id", user.id).maybeSingle();
    if (latest.error || !latest.data || latest.data.onboarding_completed) return {ok: false, error: GENERIC_ERROR};
    saved = await supabase.from("businesses").update(businessValues).eq("owner_user_id", user.id).select("id").maybeSingle();
  }
  const businessError = saved.error;
  if (businessError) return { ok: false, error: saveError(businessError) };
  if (!saved.data) return { ok: false, error: GENERIC_ERROR };

  // Slice 5: uploads are references the server re-checks: well-formed,
  // capped, and inside this user's own folder. Anything else is dropped.
  const assets = (cleanBrandAssets(input.kit?.assets ?? []) ?? []).filter((asset) => isOwnBrandAssetPath(user.id, asset.path, asset.kind));
  const colours = cleanBrandColours(input.kit?.colours);
  const checked: OnboardingInput = input.kit ? { ...input, kit: { ...input.kit, assets, colours: colours ?? undefined } } : input;

  // Brand Kit v2 dual write (migration 0075): the answers, including the
  // kit-only screens (rules, banned words, notes, facts, offerings, brief),
  // become brand kit version 1 (or the next version after a restart).
  // Required persistence: completion is recorded only after the kit is saved.
  // A run with no uploads carries the previous images over.
  const answers = brandKitAnswersFromOnboarding(checked);
  if (input.setupFlow) {
    // These former wizard questions now live on Brand; setup never clears them.
    for (const key of ["avoid", "notes", "facts_confirmed", "voice_samples"]) delete answers[key];
    // Progress may have started before an existing kit was edited elsewhere.
    // Confirmed assets are retained; new uploads are added within the existing caps.
    const previous = await supabase.from("brand_kits").select("assets").eq("owner_user_id", user.id).order("version", {ascending: false}).limit(1).maybeSingle();
    const existingAssets = cleanBrandAssets(previous.data?.assets ?? []);
    if (previous.error || !existingAssets) return {ok: false, error: "Your saved brand images could not be confirmed. Retry safely."};
    const hasIncomingLogo = assets.some(item => item.kind === "logo");
    for (const asset of existingAssets) {
      if (hasIncomingLogo && asset.kind === "logo") continue;
      if (!assets.some(item => item.path === asset.path)) assets.push(asset);
    }
    if (!cleanBrandAssets(assets)) return {ok: false, error: "Your saved and new images exceed the Brand Kit limits. Manage images on Brand before retrying."};
  }
  const appended = await appendBrandKitVersion(supabase, user.id, {
    source: "onboarding",
    answers,
    ...(input.kit ? { brief: input.kit.brief } : {}),
    ...(assets.length ? { assets } : {}),
    changeSummary: input.setupFlow ? "Setup business details confirmed" : "Onboarding completed",
    skipUnchanged: true,
  });
  if (!appended) return { ok: false, error: "Your basic business details were saved, but your complete Brand Kit was not confirmed. Keep this setup open and retry; your answers are still here." };
  // Keep existing businesses' completion state intact; a new business remains
  // incomplete until BOTH required records have been confirmed.
  const completed = input.setupFlow ? {error: null, data: {id: saved.data.id}} : await supabase.from("businesses").update({ onboarding_completed: true })
    .eq("owner_user_id", user.id).select("id").maybeSingle();
  if (completed.error || !completed.data) return { ok: false, error: "Your business details and Brand Kit were saved, but setup completion could not be confirmed. Retry to finish; the saved Brand Kit will be reused." };

  // Reference verification is tied to the saved/reused version, never a pre-read.
  await sweepOnboardingBrandAssets(user.id, appended.version);

  const websiteSaved = await saveOnboardingWebsite(user.id, input.website);
  // After the website: both go through upsert_email_brand, which keeps what it is not sent.
  if (assets.length || colours) await syncOnboardingBrandToEmail(user.id, { assets, colours, brandName: input.brandName });

  revalidatePath("/app", "layout");
  return websiteSaved ? { ok: true } : { ok: true, notice: WEBSITE_NOT_SAVED_NOTICE };
}

/** Verifies saved references; physical cleanup is deferred to protect concurrent saves. */
async function sweepOnboardingBrandAssets(ownerId: string, savedVersion: number): Promise<void> {
  try {
    await removeUnreferencedBrandAssets(createAdminClient(), ownerId, savedVersion);
  } catch {
    console.error("[brand-assets] sweep skipped: service role not configured");
  }
}

/** Logo and colours fill the email brand where it is still empty (best-effort; never fails onboarding). */
async function syncOnboardingBrandToEmail(ownerId: string, input: Parameters<typeof syncBrandToEmail>[2]): Promise<void> {
  try {
    await syncBrandToEmail(createAdminClient(), ownerId, input);
  } catch {
    console.error("[brand-assets] email sync skipped: service role not configured");
  }
}

/**
 * Persists the wizard's optional website through the EXISTING authoritative
 * path: the `upsert_email_brand` RPC (migration 0042) that Settings → Email
 * identity uses, writing `voom_email_brands.website` — the only column Voom
 * reads a website from (Branded Email Engine: email link + default CTA
 * destination). No new schema, no second copy on `businesses`.
 *
 * Only the website key is sent: the RPC coalesces missing values, so an
 * existing logo, colours or footer line are never touched, and an empty or
 * implausible website sends nothing at all. Best-effort by design — the
 * business row is already saved, so a failure here (RPC missing, service
 * role not configured, provider-side validation) surfaces as a notice and
 * never as a failed onboarding.
 */
async function saveOnboardingWebsite(ownerId: string, raw: string | undefined): Promise<boolean> {
  const website = normalizeWebsiteUrl(raw);
  if (!website) return true;
  try {
    const admin = createAdminClient();
    const { error } = await admin.rpc("upsert_email_brand", {
      p_owner_user_id: ownerId,
      p_payload: { website },
    });
    return !error;
  } catch {
    return false;
  }
}

export async function saveBrandSettings(input: BusinessProfileInput): Promise<SaveResult> {
  if (input?.planChannelOptOuts !== undefined && (!Array.isArray(input.planChannelOptOuts)
    || !input.planChannelExpected || !Array.isArray(input.planChannelExpected.preferred) || !Array.isArray(input.planChannelExpected.optOuts)
    || input.planChannelOptOuts.some((channel) => !["instagram", "tiktok", "youtube", "linkedin"].includes(channel)))) {
    return { ok: false, error: "Those channel preferences are not valid." };
  }
  const user = await getCurrentUser();
  if (!user) return { ok: false, error: "Your session has expired. Please log in again." };
  const invalid = businessInputError(input);
  if (invalid) return { ok: false, error: invalid };

  const supabase = await createClient();

  const { error: profileError } = await supabase
    .from("profiles")
    .upsert({ user_id: user.id, display_name: input.displayName.trim() || null }, { onConflict: "user_id" });
  if (profileError) return { ok: false, error: saveError(profileError) };

  const { error: businessError } = await supabase.from("businesses").upsert(
    {
      owner_user_id: user.id,
      brand_name: input.brandName.trim() || null,
      brand_description: input.brandDescription.trim() || null,
      industry: input.industry || null,
      target_customer: input.targetCustomer,
      main_goal: input.mainGoal || null,
      brand_personality: input.brandPersonality,
      // Channel choices are written only by the compare-and-swap below;
      // unrelated Settings saves must not restore stale preferences.
      monthly_ad_budget: input.monthlyAdBudget || null,
      content_frequency: input.contentFrequency || null,
      // The automation mode is deliberately NOT written here. It changes only
      // through the Automations control (/api/automation-mode), which checks
      // the plan entitlement; re-saving the brand profile must never replace
      // it with a stale or client-supplied value.
      publishing_permission: input.publishingPermission || null,
    },
    { onConflict: "owner_user_id" },
  );
  if (businessError) return { ok: false, error: saveError(businessError) };

  if (input.planChannelOptOuts !== undefined && input.planChannelExpected) {
    const { data, error } = await supabase.rpc("save_plan_channel_preferences", {
      p_expected_preferred: input.planChannelExpected.preferred,
      p_expected_opt_outs: input.planChannelExpected.optOuts,
      p_preferred: input.preferredChannels,
      p_opt_outs: [...new Set(input.planChannelOptOuts)],
    });
    if (error || data !== true) return { ok: false, error: "Other settings were saved, but channel choices changed or could not be verified. Reload Settings before saving them." };
  }

  // Brand Kit v2 dual write: every Settings save appends a version (history).
  await appendBrandKitVersion(supabase, user.id, {
    source: "brand_hub",
    answers: brandKitAnswersFromProfile(input),
    changeSummary: "Brand profile saved in Settings",
  });

  revalidatePath("/app", "layout");
  return { ok: true };
}

/**
 * Saves the AI Media Spending settings (migration 0031).
 *
 * This is the ONLY switch that lets MARA spend provider credits without an
 * explicit request. It is owner-scoped through the existing `businesses` RLS
 * policy, and the values are normalized through the SAME pure helper the gate
 * uses, so what the owner saves is exactly what the server enforces. Manual
 * mode never spends automatically whatever this toggle says.
 */
export async function saveMediaSpendSettings(input: MediaSpendSettings): Promise<SaveResult> {
  const user = await getCurrentUser();
  if (!user) return { ok: false, error: "Your session has expired. Please log in again." };

  const supabase = await createClient();
  const settings = normalizeMediaSpendSettings({
    allow_automatic_paid_media: input.allowAutomaticPaidMedia,
    monthly_media_budget_usd: input.monthlyMediaBudgetUsd,
  });
  // Turning automatic paid media ON is consent that only a plan with automatic
  // media can use; it is refused elsewhere rather than stored dormant (where a
  // later upgrade would activate it without a fresh choice). Turning it off is
  // always allowed. Migration 0071 enforces the same rule in the database.
  if (settings.allowAutomaticPaidMedia) {
    const { data: current, error: planError } = await supabase.from("businesses").select("plan").eq("owner_user_id", user.id).maybeSingle();
    if (planError || !canGenerateAutomaticMedia(normalizePlan((current as { plan?: string | null } | null)?.plan))) {
      return { ok: false, error: "Automatic paid media is only available on the Max plan." };
    }
  }
  const { error } = await supabase
    .from("businesses")
    .update({
      allow_automatic_paid_media: settings.allowAutomaticPaidMedia,
      monthly_media_budget_usd: settings.monthlyMediaBudgetUsd,
    })
    .eq("owner_user_id", user.id);
  if (error) return { ok: false, error: saveError(error) };

  revalidatePath("/app", "layout");
  return { ok: true };
}

export async function restartOnboarding(): Promise<SaveResult> {
  const user = await getCurrentUser();
  if (!user) return { ok: false, error: "Your session has expired. Please log in again." };

  const supabase = await createClient();
  const { error } = await supabase
    .from("businesses")
    .update({ onboarding_completed: false })
    .eq("owner_user_id", user.id);
  if (error) return { ok: false, error: saveError(error) };

  revalidatePath("/app", "layout");
  return { ok: true };
}
