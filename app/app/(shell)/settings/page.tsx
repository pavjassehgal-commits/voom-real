"use client";

import { discoverableChannels, featureVisible, hasOwnedYouTubeHistory } from "@/lib/voom/feature-visibility";

import Link from "next/link";
import { ConnectGoogle } from "@/components/voom/settings/ConnectGoogle";
import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { useVoomActions, useVoomState } from "@/lib/voom/store";
import { Q_CHANNELS } from "@/lib/voom/onboardingData";
import type { BusinessProfileInput } from "@/lib/voom/types";
import { MANUAL_NEVER_AUTO_SPENDS } from "@/lib/mara/media-spend";
import { effectiveAutomationMode } from "@/lib/voom/effective-automation-mode";
import { AUTOPILOT_POST_APPROVAL, automationModeDisplayLabel } from "@/lib/voom/automation";
import { Icon } from "@/components/voom/icons";
import { ActionGlyph, DisabledReason, ErrorNote, HoldButton, Switch, useFlash } from "@/components/voom/interaction";
import { BTN, ChannelGlyph, PageHeader } from "@/components/voom/redesign/ui";
import { AdSepNote } from "@/components/voom/ui/Notes";
import { getPlanConfig } from "@/lib/billing/plans";
import type { CreditSummary } from "@/lib/billing/ledger";
import { EmailIdentityCard } from "@/components/voom/modals/EmailIdentityCard";
import { BillingModes } from "@/components/voom/settings/BillingModes";
import { cx } from "@/lib/voom/cx";
import { logout as logoutAction } from "@/app/app/actions";
import { navigateAcrossAccountBoundary, signOutAcrossTabs } from "@/lib/voom/account-boundary";
import { workflowCountStore } from "@/lib/voom/workflow-counts";
import { HAPTICS_STORAGE_KEY, MOTION_STORAGE_KEY, applyMotionPreference, beginHapticGesture, haptic, hapticsSupported } from "@/lib/voom/haptics";
import { SOUND_STORAGE_KEY, successChime } from "@/lib/voom/sound";

/**
 * Settings — redesign Batch 4C (Figma "Workspace settings", PDF pages
 * 84–94; their labels are shifted by one section, the drawings were matched
 * by content).
 *
 * One section at a time, chosen from the grouped side navigation (kept in the
 * URL hash so a section can be linked, e.g. /app/settings#email). Every
 * control reads or writes a real saved value. Not shown, because Voom has no
 * backing for them: brand logo, language, week start, notification toggles,
 * automation-rule toggles, Team & permissions, payment method, invoices,
 * billing email, Buy credits, data export, password change, active sessions
 * and self-serve workspace deletion — and the "Ask MARA" helper card (the MARA
 * chat is retired).
 *
 * Brand Kit v2 (Gurnoor's branch, slice 3, 2026-10-24): the brand itself is edited
 * on the Brand page (/app/brand) with a history of every change, so the "Brand
 * profile" section here links there instead of repeating the form. Settings keeps
 * the display name and the planned channels.
 */
type SectionId = "general" | "brand" | "channels" | "email" | "mara" | "billing" | "appearance" | "privacy" | "account" | "danger";

const NAV: { group: string; items: { id: SectionId; label: string }[] }[] = [
  { group: "Workspace", items: [{ id: "general", label: "General" }, { id: "brand", label: "Brand profile" }] },
  { group: "Publishing", items: [{ id: "channels", label: "Channels" }, { id: "email", label: "Email & notifications" }] },
  { group: "Automation", items: [{ id: "mara", label: "MARA & AI" }] },
  { group: "Billing", items: [{ id: "billing", label: "Billing & credits" }] },
  { group: "Preferences", items: [{ id: "appearance", label: "Appearance" }] },
  { group: "Security", items: [{ id: "privacy", label: "Data & privacy" }] },
  { group: "Account", items: [{ id: "account", label: "Account details" }, { id: "danger", label: "Danger zone" }] },
];
const SECTION_IDS = new Set<string>(NAV.flatMap((group) => group.items.map((item) => item.id)));

export default function SettingsPage() {
  const { brand, mediaSpend, theme, displayName, email, settingsSaving, settingsError, plan, automationMode, ownerId } = useVoomState();
  const { setTheme, toast, restartOnboarding, saveBrandSettings, saveMediaSpend } = useVoomActions();

  const [section, setSection] = useState<SectionId>("general");
  const [nameInput, setNameInput] = useState(displayName);
  const [channels, setChannels] = useState(brand.channels);
  const [channelSettings, setChannelSettings] = useState<{ ownerId: string; optOuts: string[] | null; expected: { preferred: string[]; optOuts: string[] } | null; error: boolean } | null>(null);
  const channelOptOuts = channelSettings?.ownerId === ownerId ? channelSettings.optOuts : null;
  const channelLoadError = channelSettings?.ownerId === ownerId && channelSettings.error;
  useEffect(() => {
    let active = true;
    void fetch("/api/plan/channels", { cache: "no-store", headers: { "X-VOOM-Owner": ownerId ?? "" } })
      .then(async response => {
        if (!response.ok) throw new Error("channel_settings_unavailable");
        return response.json() as Promise<{ channels: string[]; preferred: string[]; optOuts: string[] }>;
      })
      .then(result => {
        if (!active) return;
        const labels: Record<string, string> = { instagram: "Instagram", tiktok: "TikTok", youtube: "YouTube", linkedin: "LinkedIn" };
        setChannels(previous => [...new Set([...previous.filter(c => !Object.values(labels).includes(c)), ...result.channels.map(c => labels[c]).filter(Boolean)])]);
        setChannelSettings({ ownerId: ownerId ?? "", optOuts: result.optOuts, expected: { preferred: result.preferred, optOuts: result.optOuts }, error: false });
      })
      .catch(() => { if (active) setChannelSettings({ ownerId: ownerId ?? "", optOuts: null, expected: null, error: true }); });
    return () => { active = false; };
  }, [ownerId]); // Owner-bound fetch: never use a prior account's preferences.
  const [youTubeHistory, setYouTubeHistory] = useState<{ ownerId: string; exists: boolean } | null>(null);
  useEffect(() => {
    let active = true;
    void fetch("/api/integrations/youtube/status", { cache: "no-store" })
      .then(response => response.ok ? response.json() : null)
      .then(body => { if (active) setYouTubeHistory({ ownerId: ownerId ?? "", exists: hasOwnedYouTubeHistory(body?.connection) }); })
      .catch(() => { /* Preserve saved selections; unavailable history grants no new discovery. */ });
    return () => { active = false; };
  }, [ownerId]);
  const [done, flashDone] = useFlash<"settings" | "spending">();
  const [restarting, setRestarting] = useState(false);
  const [confirmRestart, setConfirmRestart] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [allowAutomaticMedia, setAllowAutomaticMedia] = useState(mediaSpend.allowAutomaticPaidMedia);
  const [mediaBudgetInput] = useState(String(mediaSpend.monthlyMediaBudgetUsd));
  const [savingSpend, setSavingSpend] = useState(false);
  const [creditSummary, setCreditSummary] = useState<CreditSummary | null>(null);
  const [creditLoading, setCreditLoading] = useState(true);

  useEffect(() => {
    let active = true;
    void fetch("/api/billing/summary", { cache: "no-store" })
      .then((r) => r.json())
      .then((body: { summary?: CreditSummary }) => {
        if (active && body.summary) setCreditSummary(body.summary);
      })
      .catch(() => null)
      .finally(() => {
        if (active) setCreditLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  // The section lives in the URL hash so /app/settings#email opens Email.
  useEffect(() => {
    function fromHash() {
      const id = window.location.hash.replace("#", "");
      if (SECTION_IDS.has(id)) setSection(id as SectionId);
    }
    fromHash();
    window.addEventListener("hashchange", fromHash);
    return () => window.removeEventListener("hashchange", fromHash);
  }, []);

  function open(id: SectionId) {
    setSection(id);
    window.history.replaceState(null, "", `#${id}`);
  }

  const visibleNav = NAV.map(group => ({ ...group, items: group.items.filter(item => item.id !== "email" || featureVisible("email", brand.channels.includes("Email"))) }));
  const planConfig = getPlanConfig(plan);
  const autopilotEnabled = effectiveAutomationMode(automationMode, plan) === "autopilot";

  async function handleSave() {
    const gesture = beginHapticGesture(); // synchronous: the Save click
    const payload: BusinessProfileInput = {
      displayName: nameInput,
      // Brand fields are edited on the Brand page; this save sends the stored
      // values unchanged so the kit's carry-forward rule records no change.
      brandName: brand.name,
      brandDescription: brand.desc,
      industry: brand.industry,
      targetCustomer: brand.audience,
      mainGoal: brand.goals[0] ?? "",
      brandPersonality: brand.tone,
      preferredChannels: section === "channels" ? channels : brand.channels,
      ...(section === "channels" && channelOptOuts !== null && channelSettings?.expected
        ? { planChannelOptOuts: channelOptOuts, planChannelExpected: channelSettings.expected } : {}),
      monthlyAdBudget: brand.budget,
      contentFrequency: brand.freq,
      automationLevel: brand.auto,
      publishingPermission: brand.permission,
    };
    const ok = await saveBrandSettings(payload);
    haptic(ok ? "success" : "error", gesture);
    if (ok && section === "channels") {
      // Re-read the database's canonical order after its preference trigger.
      try {
        const response = await fetch("/api/plan/channels", { cache: "no-store", headers: { "X-VOOM-Owner": ownerId ?? "" } });
        if (!response.ok) throw new Error("channel_settings_unavailable");
        const result = await response.json() as { preferred: string[]; optOuts: string[] };
        setChannelSettings({ ownerId: ownerId ?? "", optOuts: result.optOuts, expected: { preferred: result.preferred, optOuts: result.optOuts }, error: false });
      } catch {
        setChannelSettings({ ownerId: ownerId ?? "", optOuts: null, expected: null, error: true });
      }
    }
    if (ok) { flashDone("settings"); toast("Settings saved"); }
  }

  async function handleSaveSpending() {
    const gesture = beginHapticGesture(); // synchronous: the Save click
    setSavingSpend(true);
    const ok = await saveMediaSpend({
      allowAutomaticPaidMedia: allowAutomaticMedia,
      monthlyMediaBudgetUsd: Number(mediaBudgetInput.trim() || 0),
    });
    haptic(ok ? "success" : "error", gesture);
    if (ok) flashDone("spending");
    setSavingSpend(false);
  }

  async function handleRestart() {
    setRestarting(true);
    setConfirmRestart(false);
    await restartOnboarding();
    setRestarting(false);
  }

  async function handleSignOut() {
    if (signingOut) return;
    setSigningOut(true);
    try {
      await signOutAcrossTabs(logoutAction, ownerId ?? "", (href) => {
        workflowCountStore.setOwner(null);
        navigateAcrossAccountBoundary(href);
      });
    } catch {
      setSigningOut(false);
      toast("Couldn't sign out right now. Please try again.");
    }
  }

  const saveBar = (
    <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line px-5 py-4 sm:px-6">
      <span className="text-[13px] text-text-3">Changes apply to MARA&apos;s next plan and drafts.</span>
      <button type="button" onClick={handleSave} disabled={settingsSaving || (section === "channels" && channelOptOuts === null)} className={BTN.primary}><ActionGlyph phase={settingsSaving ? "busy" : done === "settings" ? "done" : "idle"} />{settingsSaving ? "Saving…" : done === "settings" ? "Saved" : "Save changes"}</button>
      {section === "channels" && channelOptOuts === null && !channelLoadError && <DisabledReason className="basis-full">Loading your saved channels before they can be changed.</DisabledReason>}
    </div>
  );

  const total = creditSummary ? creditSummary.allowance + creditSummary.additional : 0;

  return (
    <div className="min-w-0">
      <PageHeader title="Workspace settings" subtitle="Manage your brand, channels, automation preferences and account details." />

      {settingsError && (
        <ErrorNote className="mb-5">{settingsError}</ErrorNote>
      )}

      <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-[220px_minmax(0,1fr)]">
        <label className="block lg:hidden">
          <span className="mb-1.5 block text-[13px] font-semibold text-text">Settings section</span>
          <select className={cx(BTN.field, "w-full")} value={section} onChange={(e) => open(e.target.value as SectionId)}>
            {visibleNav.map((group) => (
              <optgroup key={group.group} label={group.group}>
                {group.items.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
              </optgroup>
            ))}
          </select>
        </label>
        <nav aria-label="Settings sections" className="hidden min-w-0 lg:block">
          <div>
            {visibleNav.map((group) => (
              <div key={group.group} className="mb-4">
                <div className="px-3 pb-1.5 text-[11px] font-semibold uppercase tracking-[0.14em] text-text-3">{group.group}</div>
                {group.items.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => open(item.id)}
                    aria-current={section === item.id ? "page" : undefined}
                    className={cx(
                      "flex w-full items-center justify-between gap-2 whitespace-nowrap rounded-[12px] px-3 py-2 text-left text-[14px] transition",
                      section === item.id
                        ? "border border-line border-l-[3px] border-l-[var(--brand)] bg-surface font-semibold text-text shadow-[var(--shadow-sm)]"
                        : "border border-transparent text-text-2 hover:bg-surface-2 hover:text-text",
                    )}
                  >
                    {item.label}
                    {item.id === "billing" && <span className="rounded-full bg-surface-3 px-2 py-0.5 text-[11px] font-semibold text-text-2">{planConfig.name}</span>}
                  </button>
                ))}
              </div>
            ))}
          </div>
        </nav>

        <div className="min-w-0 space-y-5">
          {section === "general" && (
            <Panel title="General" hint="Workspace basics.">
              <div className="grid gap-4 p-5 sm:grid-cols-2 sm:p-6">
                <Field label="Your name" hint="Shown in your greeting and account menu.">
                  <input className={cx(BTN.field, "w-full")} value={nameInput} onChange={(e) => setNameInput(e.target.value)} placeholder="Your name" />
                </Field>
                <Field label="Workspace name" hint="Your brand name — edit it on the Brand page.">
                  <input className={cx(BTN.field, "w-full bg-surface-2 text-text-2")} value={brand.name || "Not set"} readOnly aria-readonly="true" />
                </Field>
              </div>
              {saveBar}
            </Panel>
          )}

          {section === "brand" && (
            <Panel title="Brand profile" hint="Keeps your brand consistent across content, campaigns and MARA's recommendations.">
              <div className="p-5 sm:p-6">
                <p className="max-w-xl text-[13.5px] leading-relaxed text-text-2">
                  Everything MARA knows about {brand.name || "your business"} — description, audience, voice, rules, facts, pace and channels — lives on
                  the Brand page, with a history of every change. The automation level is set on the Automations page.
                </p>
                <div className="mt-4 flex flex-wrap gap-2">
                  <Link href="/app/brand" className={BTN.primary}>Open Brand page <Icon name="arrow" size={14} /></Link>
                  <Link href="/app/automations" className={BTN.outline}>Automation level</Link>
                </div>
              </div>
            </Panel>
          )}

          {section === "channels" && (
            <Panel title="Channels" hint="Connected channels are included by default. Turn a channel off to exclude it from future plans.">
              <div className="p-5 sm:p-6">
                {channelLoadError && <p role="alert" className="mb-3 text-red">Channel settings could not be loaded. Reload Settings before making changes.</p>}
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  {discoverableChannels(Q_CHANNELS, channels, undefined, youTubeHistory?.ownerId === ownerId && youTubeHistory?.exists).map((c) => {
                    const on = channels.includes(c);
                    return (
                      <label key={c} className={cx("voom-switch-row rounded-[14px] border px-4 py-3 text-left transition", channelOptOuts === null && "voom-switch-row--off", on ? "border-[var(--brand-line)] bg-[var(--brand-soft-2)]" : "border-line bg-surface hover:border-[var(--line-2)]")}>
                        <ChannelGlyph channelLabel={c} size={26} />
                        <span className="min-w-0 flex-1"><span className="block text-[14px] font-semibold text-text">{c}</span><span className={cx("block text-[12.5px]", on ? "text-[var(--brand-ink)]" : "text-text-2")}>{on ? "In plan" : "Not planned"}</span></span>
                        <input type="checkbox" role="switch" className="voom-switch" checked={on} disabled={channelOptOuts === null} aria-label={`${c} in plan`} onChange={() => {
                        setChannels((prev) => on ? prev.filter((x) => x !== c) : [...prev, c]);
                        const channel = c.toLowerCase();
                        if (["instagram", "tiktok", "youtube", "linkedin"].includes(channel)) {
                          setChannelSettings((previous) => !previous || previous.ownerId !== ownerId || previous.optOuts === null ? previous : {
                            ...previous, optOuts: on ? [...new Set([...previous.optOuts, channel])] : previous.optOuts.filter((entry) => entry !== channel),
                          });
                        }
                      }} />
                      </label>
                    );
                  })}
                </div>
                <Link href="/app/connections" className={cx(BTN.outline, "mt-5")}>Manage connections <Icon name="arrow" size={14} /></Link>
              </div>
              {saveBar}
            </Panel>
          )}

          {section === "email" && (
            <div id="email" className="min-w-0">
              <EmailIdentityCard />
            </div>
          )}

          {section === "mara" && <>
            <Panel title="Voom automation" hint="What MARA can prepare or do without asking you. Change the mode on the Automations page." icon="sparkles">
              <ul className="divide-y divide-line">
                <Row label="Automation level" hint="How proactive MARA is overall." value={automationModeDisplayLabel(automationMode)} tone="brand" />
                <Row label="Draft content" hint="Write captions, ideas and post drafts." value="Always" tone="green" />
                <Row label="Publish to social channels" hint={autopilotEnabled ? AUTOPILOT_POST_APPROVAL : "You approve new posts before they can be scheduled for publishing."} value={autopilotEnabled ? "Eligible Instagram posts can be auto-approved" : "Your approval required"} tone="amber" />
                {featureVisible("email", brand.channels.includes("Email")) && <Row label="Send email campaigns" hint="Only through an explicit send action." value="Ask first" tone="amber" />}
                <Row label="Spend ad budget" hint="Always needs your approval." value="Always ask" tone="coral" />
                <Row label="Posting frequency" hint="MARA plans around this." value={brand.freq || "Not set yet"} tone="brand" />
                <Row label="Monthly ad budget" hint="Upper limit MARA can propose." value={brand.budget || "Not set yet"} tone="brand" />
              </ul>
              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line px-5 py-4 sm:px-6">
                <AdSepNote />
                <Link href="/app/automations" className={BTN.outline}>Open Automations <Icon name="arrow" size={14} /></Link>
              </div>
            </Panel>
            <Panel title="AI media spending" hint="Whether MARA can use your Voom credits to generate images and videos.">
              <div className="flex flex-wrap items-center justify-between gap-4 px-5 py-5 sm:px-6">
                <div className="min-w-0 max-w-xl">
                  <b className="text-[14px] font-semibold text-text">Allow MARA to generate paid media automatically</b>
                  <p className="mt-0.5 text-[12.5px] leading-relaxed text-text-2">
                    {allowAutomaticMedia ? "On" : "Off"} — used by Autopilot runs only, within your credit limits. Only the Max plan in Autopilot mode can use it. Assisted never auto-generates paid media.
                  </p>
                </div>
                <Switch hideLabel label="Allow MARA to generate paid media automatically" checked={allowAutomaticMedia} onChange={setAllowAutomaticMedia} />
              </div>
              <p className="px-5 pb-4 text-[12.5px] text-text-3 sm:px-6">{MANUAL_NEVER_AUTO_SPENDS}</p>
              <div className="flex justify-end border-t border-line px-5 py-4 sm:px-6">
                <button type="button" onClick={handleSaveSpending} disabled={savingSpend || settingsSaving} className={BTN.primary}><ActionGlyph phase={savingSpend ? "busy" : done === "spending" ? "done" : "idle"} />{savingSpend ? "Saving…" : done === "spending" ? "Saved" : "Save spending settings"}</button>
              </div>
            </Panel>
          </>}

          {section === "billing" && <>
            <Panel title="Billing & credits" hint="Your plan and what you've used this month.">
              <div className="grid gap-4 p-5 sm:p-6 md:grid-cols-2">
                <div className="rounded-[16px] border border-line p-5">
                  <div className="text-[11.5px] font-semibold uppercase tracking-[0.12em] text-text-3">Current plan</div>
                  <div className="mt-2 flex items-baseline gap-2">
                    <span className="text-[26px] font-bold tracking-[-0.03em] text-text">{planConfig.name}</span>
                    <span className="text-[14px] text-text-2">${planConfig.priceUsd} / month</span>
                  </div>
                  <BillingModes plan={plan} summary={creditSummary} />
                  <Link href="/app/pricing" className={cx(BTN.primary, "mt-4")}>View plans</Link>
                </div>
                <div className="rounded-[16px] border border-line p-5">
                  <div className="text-[11.5px] font-semibold uppercase tracking-[0.12em] text-text-3">AI credits{creditSummary ? ` · ${creditSummary.label}` : ""}</div>
                  {creditLoading ? <p className="mt-3 text-[13.5px] text-text-3">Loading credits…</p>
                    : creditSummary ? <>
                      <div className="mt-2 flex items-baseline gap-2"><span className="text-[26px] font-bold tracking-[-0.03em] text-text">{creditSummary.remaining}</span><span className="text-[14px] text-text-2">remaining</span></div>
                      <div className="mt-3 h-2 overflow-hidden rounded-full bg-surface-3" role="progressbar" aria-valuemin={0} aria-valuemax={total} aria-valuenow={creditSummary.used} aria-label="Credits used">
                        <div className="h-full rounded-full bg-[linear-gradient(90deg,#8645fa,#b438ce)]" style={{ width: `${Math.min(100, (creditSummary.used / Math.max(1, total)) * 100)}%` }} />
                      </div>
                      <div className="mt-2 flex justify-between text-[12.5px] text-text-2"><span>{creditSummary.used} used</span><span>{total} monthly total</span></div>
                      {creditSummary.adminCreditEligible && <p className="mt-2 text-[12px] text-text-3">{creditSummary.bonusRemaining} gifted credits remaining of {creditSummary.bonusGranted} · no expiry · explicitly requested images/videos only. Your automation mode and publishing approvals stay unchanged.</p>}
                      {creditSummary.starterEligible && <p className="mt-2 text-[12px] text-text-3">{creditSummary.starterRemaining} starter image credits · no expiry · five per picture. Final approval is always separate.</p>}
                      <p className="mt-2 text-[12px] text-text-3">Monthly allowance resets {new Date(creditSummary.resetAt).toLocaleDateString("en-GB", { timeZone: "UTC", day: "numeric", month: "long" })} · period from {new Date(creditSummary.periodStart).toLocaleDateString("en-GB", { timeZone: "UTC", day: "numeric", month: "short", year: "numeric" })}</p>
                    </> : <p className="mt-3 text-[13.5px] text-text-3">Credits are unavailable right now. Refresh to try again.</p>}
                </div>
              </div>
              <p className="border-t border-line px-5 py-4 text-[12.5px] leading-relaxed text-text-2 sm:px-6">
                Credits are used only when Voom generates AI images or videos. An image costs 5 credits, a short video costs 40 credits. Polling, planning, copy and scheduling use zero credits. No provider call happens when you are blocked for insufficient credits.
              </p>
            </Panel>
            <Panel title="Payment & invoices" hint="Voom does not take payments inside the app yet.">
              <p className="px-5 py-5 text-[13.5px] leading-relaxed text-text-2 sm:px-6">
                Billing is offline. You can compare plans on the plans page. No payment is taken today.
              </p>
            </Panel>
          </>}

          {section === "appearance" && (
            <Panel title="Appearance" hint="Applies to this browser.">
              <div className="flex flex-wrap items-center justify-between gap-4 px-5 py-5 sm:px-6">
                <div><b className="text-[14px] font-semibold text-text">Theme</b><p className="text-[12.5px] text-text-2">Light or dark interface.</p></div>
                <Segmented value={theme} options={[["light", "Light"], ["dark", "Dark"]]} onChange={(value) => setTheme(value as "light" | "dark")} />
              </div>
              <MotionPreferences />
            </Panel>
          )}

          {section === "privacy" && (
            <Panel title="Data & privacy" hint="How Voom handles your workspace data.">
              <ul className="divide-y divide-line">
                <LinkRow href="/privacy" label="Privacy Policy" hint="What Voom collects and why." />
                <LinkRow href="/terms" label="Terms of Service" hint="The terms your workspace runs under." />
                <LinkRow href="/data-deletion" label="Data deletion" hint="How to have your data and connected-account data deleted." />
              </ul>
              <p className="border-t border-line px-5 py-4 text-[12.5px] leading-relaxed text-text-3 sm:px-6">
                Provider access tokens are stored encrypted on the server and never sent to your browser. Disconnect a channel from its own page to revoke Voom&apos;s access.
              </p>
            </Panel>
          )}

          {section === "account" && (
            <Panel title="Account details" hint="Your personal details in this workspace.">
              <ConnectGoogle />
              <div className="grid gap-4 p-5 sm:grid-cols-2 sm:p-6">
                <Field label="Name"><input className={cx(BTN.field, "w-full")} value={nameInput} onChange={(e) => setNameInput(e.target.value)} placeholder="Your name" /></Field>
                <Field label="Email" hint="The address you sign in with."><input className={cx(BTN.field, "w-full bg-surface-2 text-text-2")} value={email ?? ""} readOnly aria-readonly="true" /></Field>
              </div>
              <ul className="divide-y divide-line border-t border-line">
                <li className="px-5 py-4 sm:px-6">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div><b className="text-[14px] font-semibold text-text">Onboarding</b><p className="text-[12.5px] text-text-2">Re-run the brand setup questions on this account.</p></div>
                    {!confirmRestart && (
                      <button type="button" onClick={() => setConfirmRestart(true)} disabled={restarting} className={BTN.quiet}>{restarting ? "Restarting…" : "Restart onboarding"}</button>
                    )}
                  </div>
                  {confirmRestart && (
                    <div role="alert" className="mt-3 flex flex-col gap-3 rounded-[12px] border border-[var(--amber)]/35 bg-[var(--amber-soft)] p-3.5 text-[13px] text-text sm:flex-row sm:items-center sm:justify-between">
                      <p className="min-w-0 leading-relaxed">
                        <b className="font-semibold">Restart onboarding?</b> Your Brand Kit stays saved, but restarting onboarding permanently revokes automatic onboarding TikTok (PostOnce) activation on this workspace — it won&apos;t automatically re-activate after finishing setup again.
                      </p>
                      <div className="flex shrink-0 gap-2">
                        <button type="button" onClick={() => setConfirmRestart(false)} disabled={restarting} className={BTN.quiet}>Cancel</button>
                        <HoldButton tone="danger" hint="Hold to restart" busy={restarting} busyLabel="Restarting…" onConfirm={handleRestart}>Yes, restart</HoldButton>
                      </div>
                    </div>
                  )}
                </li>
                <li className="flex flex-wrap items-center justify-between gap-3 px-5 py-4 sm:px-6">
                  <div><b className="text-[14px] font-semibold text-text">Sign out</b><p className="text-[12.5px] text-text-2">End this session across all open tabs on this device.</p></div>
                  <button type="button" onClick={() => void handleSignOut()} disabled={signingOut} className={BTN.quiet}><Icon name="logout" size={15} /> {signingOut ? "Signing out…" : "Sign out"}</button>
                </li>
              </ul>
              {saveBar}
            </Panel>
          )}

          {section === "danger" && (
            <Panel title="Danger zone" hint="Permanent actions.">
              <div className="flex flex-wrap items-center justify-between gap-4 px-5 py-5 sm:px-6">
                <div className="min-w-0 max-w-xl">
                  <b className="text-[14px] font-semibold text-[var(--red)]">Delete workspace</b>
                  <p className="mt-0.5 text-[12.5px] leading-relaxed text-text-2">
                    Removes {brand.name || "your business"} and all of its content. Deletion is handled on request rather than from a button here, so nothing can be removed by accident.
                  </p>
                </div>
                <Link href="/data-deletion" className="inline-flex h-11 items-center gap-2 rounded-[14px] border border-[var(--red)]/30 px-4 text-[14px] font-semibold text-[var(--red)] transition hover:bg-[var(--red-soft)]">How to delete your data</Link>
              </div>
            </Panel>
          )}
        </div>
      </div>
    </div>
  );
}

function Panel({ title, hint, icon, children }: { title: string; hint?: string; icon?: string; children: ReactNode }) {
  return (
    <section className="voom-card min-w-0 overflow-hidden" aria-label={title}>
      <header className="flex items-start gap-3 border-b border-line px-5 py-4 sm:px-6">
        {icon && <span className="voom-create-btn grid h-9 w-9 shrink-0 place-items-center rounded-[11px] text-white"><Icon name={icon} size={17} /></span>}
        <div className="min-w-0">
          <h2 className="text-[17px] font-semibold tracking-[-0.01em] text-text">{title}</h2>
          {hint && <p className="mt-0.5 text-[13px] text-text-2">{hint}</p>}
        </div>
      </header>
      {children}
    </section>
  );
}

function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="block min-w-0">
      <span className="mb-1.5 block text-[13px] font-semibold text-text">{label}</span>
      {children}
      {hint && <span className="mt-1.5 block text-[12px] text-text-3">{hint}</span>}
    </label>
  );
}

const ROW_TONES = {
  brand: "bg-[var(--brand-soft)] text-[var(--brand-ink)]",
  green: "bg-[var(--green-soft)] text-[var(--green)]",
  amber: "bg-[var(--amber-soft)] text-[var(--amber)]",
  coral: "bg-[var(--coral-soft)] text-[var(--coral)]",
} as const;

function Row({ label, hint, value, tone }: { label: string; hint: string; value: string; tone: keyof typeof ROW_TONES }) {
  return (
    <li className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5 sm:px-6">
      <div className="min-w-0"><b className="text-[14px] font-semibold text-text">{label}</b><p className="text-[12.5px] text-text-2">{hint}</p></div>
      <span className={cx("rounded-[8px] px-2.5 py-1 text-[12.5px] font-semibold", ROW_TONES[tone])}>{value}</span>
    </li>
  );
}

function LinkRow({ href, label, hint }: { href: string; label: string; hint: string }) {
  return (
    <li>
      <Link href={href} className="flex items-center justify-between gap-3 px-5 py-4 transition hover:bg-surface-2 sm:px-6">
        <span><b className="block text-[14px] font-semibold text-text">{label}</b><span className="text-[12.5px] text-text-2">{hint}</span></span>
        <Icon name="chevR" size={16} className="text-text-3" />
      </Link>
    </li>
  );
}

function Segmented({ value, options, onChange }: { value: string; options: [string, string][]; onChange: (value: string) => void }) {
  return (
    <div className="inline-flex shrink-0 gap-1 rounded-[12px] border border-line bg-surface-2 p-1" role="group">
      {options.map(([key, label]) => (
        <button key={key} type="button" aria-pressed={value === key} data-haptic="light" onClick={() => onChange(key)}
          className={cx("rounded-[9px] px-4 py-1.5 text-[13.5px] font-semibold transition", value === key ? "bg-surface text-text shadow-[var(--shadow-sm)]" : "text-text-2 hover:text-text")}>
          {label}
        </button>
      ))}
    </div>
  );
}

/**
 * Motion and haptic preferences — stored in this browser only, like Theme.
 * "Reduce motion" applies on top of the system setting (which is always
 * honoured); haptics only exist where the browser supports vibration.
 */
const PREFS_EVENT = "voom:motion-prefs";
function subscribePrefs(listener: () => void) {
  window.addEventListener(PREFS_EVENT, listener);
  window.addEventListener("storage", listener);
  return () => { window.removeEventListener(PREFS_EVENT, listener); window.removeEventListener("storage", listener); };
}
function prefsSnapshot() {
  let motion = "full";
  let haptics = "on";
  let sound = "off";
  try {
    if (window.localStorage.getItem(MOTION_STORAGE_KEY) === "reduce") motion = "reduce";
    if (window.localStorage.getItem(HAPTICS_STORAGE_KEY) === "off") haptics = "off";
    if (window.localStorage.getItem(SOUND_STORAGE_KEY) === "on") sound = "on";
  } catch { /* storage unavailable: defaults */ }
  return `${motion}|${haptics}|${sound}|${hapticsSupported() ? "1" : "0"}`;
}

function MotionPreferences() {
  // Browser-only facts: the server snapshot is the default, so hydration matches.
  const [motion, haptics, sound, supportedFlag] = useSyncExternalStore(subscribePrefs, prefsSnapshot, () => "full|on|off|0").split("|");
  const supported = supportedFlag === "1";
  function save(key: string, value: string | null) {
    try {
      if (value === null) window.localStorage.removeItem(key);
      else window.localStorage.setItem(key, value);
    } catch { /* storage unavailable: the choice lasts for this page only */ }
    window.dispatchEvent(new Event(PREFS_EVENT));
  }
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-4 border-t border-line px-5 py-5 sm:px-6">
        <div className="min-w-0 max-w-md"><b className="text-[14px] font-semibold text-text">Motion</b><p className="text-[12.5px] text-text-2">Page transitions and interface animation. Your device&apos;s reduced-motion setting is always respected.</p></div>
        <Switch hideLabel label="Motion" checked={motion !== "reduce"} onChange={(on) => {
          const next = on ? "full" : "reduce";
          save(MOTION_STORAGE_KEY, next === "reduce" ? "reduce" : null);
          applyMotionPreference();
        }} />
      </div>
      <div className="flex flex-wrap items-center justify-between gap-4 border-t border-line px-5 py-5 sm:px-6">
        <div className="min-w-0 max-w-md">
          <b className="text-[14px] font-semibold text-text">Haptic feedback</b>
          <p className="text-[12.5px] text-text-2">
            {supported
              ? "A short vibration when you select, save or hit an error on this device."
              : "This browser doesn't support vibration (for example Safari on iPhone), so there is nothing to feel here."}
          </p>
        </div>
        <Switch hideLabel label="Haptic feedback" checked={haptics !== "off"} onChange={(on) => {
          const next = on ? "on" : "off";
          save(HAPTICS_STORAGE_KEY, next === "off" ? "off" : null);
        }} />
      </div>
      <div className="flex flex-wrap items-center justify-between gap-4 border-t border-line px-5 py-5 sm:px-6">
        <div className="min-w-0 max-w-md">
          <b className="text-[14px] font-semibold text-text">Confirmation chime</b>
          <p className="text-[12.5px] text-text-2">A short original tone when a save, approval or schedule succeeds. Off by default; nothing plays unless you turn it on.</p>
        </div>
        <Switch hideLabel label="Confirmation chime" checked={sound === "on"} onChange={(on) => {
          const next = on ? "on" : "off";
          save(SOUND_STORAGE_KEY, next === "on" ? "on" : null);
          // Preview the cue with the new preference already stored.
          if (next === "on") successChime();
        }} />
      </div>
    </>
  );
}
