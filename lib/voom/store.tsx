"use client";

/**
 * The client store holds only real, user-owned state: the signed-in profile,
 * the business/brand record, the Instagram connection flag, UI state (theme,
 * sidebar, toasts) and the onboarding wizard. It seeds nothing from sample
 * data — every screen that shows content reads it from the server APIs, so
 * the UI can only ever show work that actually exists.
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { useRouter } from "next/navigation";
import type {
  BrandLearned,
  BrandLearnedKey,
  BusinessProfileInput,
  BusinessRecord,
  OnboardingAnswers,
  OnboardingWebsiteRead,
  OnboardingInput,
  Toast,
} from "./types";
import { saveOnboarding as saveOnboardingAction, saveBrandSettings as saveBrandSettingsAction, saveMediaSpendSettings as saveMediaSpendAction, restartOnboarding as restartOnboardingAction } from "./mutations";
import { normalizeMediaSpendSettings, type MediaSpendSettings } from "@/lib/mara/media-spend";
import { brandFromBusiness, deriveHandle, type Brand } from "./brand-state";
import { AUTOMATION_MODE_EVENT, storedAutomationMode } from "./automation";
import { canUseAutomationMode } from "@/lib/billing/plans";
import { coloursAfterLogo, coloursAfterLogoRemoved, coloursAfterWebsite, withAddedAsset, withAssetText, withoutAsset, type BrandAsset, type BrandAssetText, type BrandPalette } from "@/lib/brand/assets-client";
import { accountTimezone } from "./timezone";
import { failureText } from "./failure-text";
import { LIBRARY_CALENDAR_HREF } from "./library-view";
import { DEFAULT_FREQ } from "./onboardingData";
import { applyThemeToDocument, initialTheme, persistTheme, readStoredTheme, subscribeToTheme, themeSnapshot, type ThemeValue } from "./theme";

const NAV_PATHS: Record<string, string> = {
  home: "/app/home",
  library: "/app/library",
  results: "/app/results",
  dash: "/app/today",
  today: "/app/today",
  approvals: "/app/approvals",
  plan: "/app/plan",
  // Voom 2.0 primary aliases
  "marketing-plan": "/app/plan",
  marketing_plan: "/app/plan",
  brand: "/app/brand",
  create: "/app/studio",
  studio: "/app/studio",
  calendar: LIBRARY_CALENDAR_HREF,
  content: "/app/content",
  campaigns: "/app/campaigns",
  ads: "/app/ads",
  automations: "/app/automations",
  performance: "/app/performance",
  connections: "/app/connections",
  contacts: "/app/contacts",
  linkedin: "/app/linkedin",
  instagram: "/app/instagram",
  tiktok: "/app/tiktok",
  youtube: "/app/youtube",
  reels: "/app/studio",
  mara: "/app/mara",
  pricing: "/app/pricing",
  settings: "/app/settings",
};

/** Canonical route for a navigation id (nav entries, aliases and account menu). */
export function navPath(id: string): string {
  return NAV_PATHS[id] ?? "/app";
}

function emptyOnboard(): OnboardingAnswers {
  return {
    displayName: "",
    desc: "",
    name: "",
    site: "",
    industry: "",
    customer: [],
    goal: "",
    tone: [],
    channels: [],
    freq: DEFAULT_FREQ,
    auto: "",
    offerings: [],
    rules: [],
    words: [],
    notes: "",
    facts: [],
    brief: "",
    learned: null,
    learnedFor: "",
    learnedNote: "",
    fromMara: [],
    factsUnconfirmed: [],
    assets: [],
    colours: null,
    assetPreviews: {},
    liked: [],
    disliked: [],
    samples: [],
    samplesFor: "",
    samplesNote: "",
    website: emptyWebsiteRead(),
    learnedWith: "",
    descFromWebsite: false,
  };
}

export function emptyWebsiteRead(): OnboardingWebsiteRead {
  return { url: "", status: "", reason: "", text: "", pageTitles: [], fetchedAt: "", look: null, lookStatus: "" };
}

/**
 * Which kit answer key each prefillable onboarding field is. Editing one of
 * these fields removes MARA's claim on it (`fromMara`), so the saved
 * provenance only ever says "description" for values the owner left as read.
 */
const LEARNED_KEY_FOR_FIELD: Partial<Record<keyof OnboardingAnswers, BrandLearnedKey>> = {
  name: "name",
  industry: "category",
  offerings: "offerings",
  customer: "audience",
  goal: "goal",
  tone: "personality",
  brief: "brief",
};

function withoutMaraClaim(onboard: OnboardingAnswers, field: keyof OnboardingAnswers): OnboardingAnswers {
  const key = LEARNED_KEY_FOR_FIELD[field];
  if (!key || !onboard.fromMara.includes(key)) return onboard;
  return { ...onboard, fromMara: onboard.fromMara.filter((k) => k !== key) };
}

export function getInitials(name: string, email: string | null | undefined): string {
  const source = name.trim() || (email ?? "").split("@")[0] || "V";
  const parts = source.split(/[\s._-]+/).filter(Boolean);
  return (parts.length >= 2 ? parts[0][0] + parts[1][0] : source.slice(0, 2)).toUpperCase();
}

interface VoomState {
  ownerId: string | null;
  timeZone: string;
  displayName: string;
  email: string;
  sideOpen: boolean;
  menuOpen: boolean;
  igConnected: boolean;
  plan: "free" | "pro" | "max";
  /**
   * The account's stored automation value (`businesses.automation_level`)
   * exactly as saved — a canonical mode, an unconfirmed onboarding answer, or
   * null. Read it through `automationModeState`. Deliberately not derived from
   * `plan`: billing tier and automation state are two different facts.
   */
  automationMode: string | null;
  brand: Brand;
  /** AI Media Spending settings — the live value the settings screen edits. */
  mediaSpend: MediaSpendSettings;
  onboard: OnboardingAnswers;
  onboardStep: number;
  onboardSaving: boolean;
  onboardError: string | null;
  settingsSaving: boolean;
  settingsError: string | null;
  toasts: Toast[];
}

/**
 * What consumers see. `theme` is layered on top of the server-derived state
 * because it is a browser-owned fact: React uses the shared default while
 * hydrating and the persisted value afterwards (see lib/voom/theme.ts).
 */
export type VoomStateValue = VoomState & { theme: ThemeValue };

function normalizePlan(value: string | null | undefined): "free" | "pro" | "max" {
  if (value === "pro" || value === "max") return value;
  return "free";
}

function initialState(init: { displayName: string | null; email: string | null; business: BusinessRecord | null }): VoomState {
  // The theme is deliberately absent here: it is a browser-owned value read
  // through `useSyncExternalStore` in the provider, so the server render and
  // the first client render cannot disagree (Voom 2.0 defaults to light; dark
  // is remembered in localStorage and applied by the pre-paint script in
  // app/layout.tsx). Billing-plan display stays separate from automation state.
  return {
    ownerId: init.business?.owner_user_id ?? null,
    timeZone: accountTimezone(init.business?.timezone),
    displayName: init.displayName?.trim() ?? "",
    email: init.email ?? "",
    sideOpen: false,
    menuOpen: false,
    igConnected: false,
    plan: normalizePlan(init.business?.plan),
    automationMode: init.business?.automation_level ?? null,
    brand: brandFromBusiness(init.business),
    mediaSpend: normalizeMediaSpendSettings(init.business),
    onboard: { ...emptyOnboard(), displayName: init.displayName?.trim() ?? "" },
    onboardStep: 0,
    onboardSaving: false,
    onboardError: null,
    settingsSaving: false,
    settingsError: null,
    toasts: [],
  };
}

let toastId = 0;

interface VoomActions {
  goTo: (id: string) => void;
  toggleSidebar: (open?: boolean) => void;
  toggleMenu: () => void;
  closeMenu: () => void;
  setTheme: (t: "light" | "dark") => void;
  toast: (msg: string, kind?: Toast["kind"], proto?: boolean) => void;
  dismissToast: (id: number) => void;

  igDisconnect: () => void;

  toggleTone: (t: string) => void;
  saveBrandSettings: (input: BusinessProfileInput) => Promise<boolean>;
  saveMediaSpend: (input: MediaSpendSettings) => Promise<boolean>;

  setOnboardField: <K extends keyof OnboardingAnswers>(key: K, value: OnboardingAnswers[K]) => void;
  toggleOnboardArray: (key: "customer" | "tone" | "channels" | "rules", value: string, max?: number) => boolean;
  setOnboardStep: (step: number) => void;
  /**
   * Slice 4. `applyLearned` keeps MARA's reading and prefills every empty (or
   * still-MARA's) field; `markLearnedFailed` records a read that did not work.
   */
  applyLearned: (learned: BrandLearned, forDescription: string) => void;
  markLearnedFailed: (forDescription: string) => void;
  /**
   * Slice 5: the "Give MARA your brand" uploads. Applied as functional
   * updates so uploads and MARA's readings that finish out of order never
   * overwrite each other.
   */
  addOnboardAsset: (asset: BrandAsset, previewUrl: string | null, computed: { primary: string | null; secondary: string | null } | null) => void;
  setOnboardAssetText: (path: string, text: BrandAssetText, by: "mara" | "owner") => void;
  removeOnboardAsset: (path: string) => void;
  /**
   * Slice 7: the website read's outcome. Applied as a functional update so a
   * read finishing after other edits never overwrites them; the site's
   * colours become the website palette (used only when nothing else is).
   */
  applyWebsiteRead: (read: OnboardingWebsiteRead, palette: BrandPalette | null) => void;
  /** Slice 7: the homepage look, which lands after the text; merged into the read without touching its status. */
  applyWebsiteLook: (url: string, look: OnboardingWebsiteRead["look"], lookStatus: OnboardingWebsiteRead["lookStatus"], palette: BrandPalette | null) => void;
  /** Slice 7: the description box takes the website's draft only while it is empty. */
  applyWebsiteDescriptionDraft: (draft: string) => void;
  finishOnboarding: (skipped: boolean) => Promise<boolean>;
  restartOnboarding: () => Promise<void>;
}

/** A save whose answer never arrived ends like any refused save, so no button waits forever. */
const lostSave = (reason: unknown) => ({ ok: false as const, error: failureText(reason, "We couldn't save that. Please try again.") });

const StateCtx = createContext<VoomStateValue | null>(null);
const ActionsCtx = createContext<VoomActions | null>(null);

export function VoomProvider({
  children,
  initialDisplayName,
  initialEmail,
  initialBusiness,
}: {
  children: ReactNode;
  initialDisplayName: string | null;
  initialEmail: string | null;
  initialBusiness: BusinessRecord | null;
}) {
  const [state, setState] = useState<VoomState>(() =>
    initialState({ displayName: initialDisplayName, email: initialEmail, business: initialBusiness }),
  );
  // `getServerSnapshot` (the shared default) is what React uses for the server
  // render AND while hydrating, so the first client render matches the HTML;
  // the persisted value takes over immediately after hydration.
  const theme = useSyncExternalStore(subscribeToTheme, themeSnapshot, initialTheme);
  const router = useRouter();

  // Keep <html data-theme> in step with the AUTHORITATIVE stored theme. The
  // pre-paint script already painted it, so this is a no-op on hydration and
  // only does work when the value really changes (toggle, another tab).
  useEffect(() => {
    applyThemeToDocument(readStoredTheme(window.localStorage));
  }, [theme]);

  // A saved automation mode is authoritative for the whole shell: the mode
  // control broadcasts what the server confirmed so the sidebar can never
  // describe a mode the account is not actually running.
  useEffect(() => {
    function onAutomationChanged(event: Event) {
      const saved = storedAutomationMode((event as CustomEvent<{ mode?: string | null }>).detail?.mode);
      if (!saved) return;
      setState((current) => (current.automationMode === saved ? current : { ...current, automationMode: saved }));
    }
    window.addEventListener(AUTOMATION_MODE_EVENT, onAutomationChanged);
    return () => window.removeEventListener(AUTOMATION_MODE_EVENT, onAutomationChanged);
  }, []);

  useEffect(() => {
    let active = true;
    const syncInstagram = async () => {
      try {
        const response = await fetch("/api/integrations/instagram/status", { cache: "no-store" });
        const value = await response.json() as { connection?: { connected?: boolean } };
        if (active && response.ok) setState((current) => ({ ...current, igConnected: Boolean(value.connection?.connected) }));
      } catch { /* Connection status remains safely disconnected. */ }
    };
    void syncInstagram();
    window.addEventListener("voom:instagram-changed", syncInstagram);
    return () => { active = false; window.removeEventListener("voom:instagram-changed", syncInstagram); };
  }, []);

  // An identical notification already on screen (or waiting) is coalesced into
  // one with a repeat count instead of stacking a copy. Expiry is owned by
  // ToastHost, which only starts a toast's timer once it is actually visible.
  const toast = useCallback<VoomActions["toast"]>((msg, kind = "ok") => {
    const id = ++toastId;
    setState((s) => {
      const existing = s.toasts.find((t) => t.msg === msg && t.kind === kind);
      if (existing) {
        return { ...s, toasts: s.toasts.map((t) => (t === existing ? { ...t, count: t.count + 1, seq: id } : t)) };
      }
      return { ...s, toasts: [...s.toasts, { id, msg, kind, count: 1, seq: id }] };
    });
  }, []);

  const dismissToast = useCallback<VoomActions["dismissToast"]>((id) => {
    setState((s) => ({ ...s, toasts: s.toasts.filter((t) => t.id !== id) }));
  }, []);

  const goTo = useCallback<VoomActions["goTo"]>(
    (id) => {
      setState((s) => ({ ...s, sideOpen: false, menuOpen: false }));
      router.push(NAV_PATHS[id] ?? "/app");
    },
    [router],
  );

  const toggleSidebar = useCallback<VoomActions["toggleSidebar"]>((open) => {
    setState((s) => ({ ...s, sideOpen: open ?? !s.sideOpen }));
  }, []);

  const toggleMenu = useCallback<VoomActions["toggleMenu"]>(() => {
    setState((s) => ({ ...s, menuOpen: !s.menuOpen }));
  }, []);

  const closeMenu = useCallback<VoomActions["closeMenu"]>(() => {
    setState((s) => (s.menuOpen ? { ...s, menuOpen: false } : s));
  }, []);

  const setTheme = useCallback<VoomActions["setTheme"]>((t) => {
    // Persisting first makes the new value authoritative for every reader; the
    // document attribute is written here as well so the paint never waits.
    persistTheme(t);
    applyThemeToDocument(t);
  }, []);

  const igDisconnect = useCallback<VoomActions["igDisconnect"]>(() => {
    setState((s) => ({ ...s, igConnected: false }));
  }, []);

  const toggleTone = useCallback<VoomActions["toggleTone"]>((t) => {
    setState((s) => {
      const has = s.brand.tone.includes(t);
      return { ...s, brand: { ...s.brand, tone: has ? s.brand.tone.filter((x) => x !== t) : [...s.brand.tone, t] } };
    });
  }, []);

  const saveBrandSettings = useCallback<VoomActions["saveBrandSettings"]>(
    async (input) => {
      setState((s) => ({ ...s, settingsSaving: true, settingsError: null }));
      const result = await saveBrandSettingsAction(input).catch(lostSave);
      if (!result.ok) {
        setState((s) => ({ ...s, settingsSaving: false, settingsError: result.error }));
        return false;
      }
      setState((s) => ({
        ...s,
        settingsSaving: false,
        settingsError: null,
        displayName: input.displayName.trim(),
        brand: {
          name: input.brandName.trim(),
          handle: deriveHandle(input.brandName.trim()),
          industry: input.industry,
          desc: input.brandDescription.trim(),
          audience: input.targetCustomer,
          goals: input.mainGoal ? [input.mainGoal] : [],
          tone: input.brandPersonality,
          channels: input.preferredChannels,
          budget: input.monthlyAdBudget,
          freq: input.contentFrequency,
          auto: input.automationLevel,
          permission: input.publishingPermission,
        },
      }));
      toast("Settings saved");
      return true;
    },
    [toast],
  );

  const saveMediaSpend = useCallback<VoomActions["saveMediaSpend"]>(
    async (input) => {
      setState((s) => ({ ...s, settingsSaving: true, settingsError: null }));
      const result = await saveMediaSpendAction(input).catch(lostSave);
      if (!result.ok) {
        setState((s) => ({ ...s, settingsSaving: false, settingsError: result.error }));
        return false;
      }
      setState((s) => ({
        ...s,
        settingsSaving: false,
        settingsError: null,
        // The saved value is the normalized value the server enforces.
        mediaSpend: normalizeMediaSpendSettings({
          allow_automatic_paid_media: input.allowAutomaticPaidMedia,
          monthly_media_budget_usd: input.monthlyMediaBudgetUsd,
        }),
      }));
      toast("AI media spending saved");
      return true;
    },
    [toast],
  );

  const setOnboardField = useCallback<VoomActions["setOnboardField"]>((key, value) => {
    // Typing in the description box replaces the website's draft with the owner's own words.
    setState((s) => ({ ...s, onboard: { ...withoutMaraClaim(s.onboard, key), [key]: value, ...(key === "desc" ? { descFromWebsite: false } : {}) } }));
  }, []);

  const toggleOnboardArray = useCallback<VoomActions["toggleOnboardArray"]>((key, value, max) => {
    let ok = true;
    setState((s) => {
      const arr = s.onboard[key];
      const has = arr.includes(value);
      if (!has && max && arr.length >= max) {
        ok = false;
        return s;
      }
      const next = has ? arr.filter((v) => v !== value) : [...arr, value];
      return { ...s, onboard: { ...withoutMaraClaim(s.onboard, key), [key]: next } };
    });
    if (!ok) toast(`Pick up to ${max}`, "err");
    return ok;
  }, [toast]);

  const setOnboardStep = useCallback<VoomActions["setOnboardStep"]>((step) => {
    setState((s) => ({ ...s, onboardStep: step }));
  }, []);

  const applyLearned = useCallback<VoomActions["applyLearned"]>((learned, forDescription) => {
    setState((s) => {
      const o = s.onboard;
      const fromMara: BrandLearnedKey[] = [];
      const next: OnboardingAnswers = { ...o, learned, learnedFor: forDescription.trim(), learnedNote: "" };
      // A field is prefilled only when the owner has not typed into it (empty,
      // or still MARA's from an earlier read). Their own words always win.
      const take = <F extends keyof OnboardingAnswers>(field: F, value: OnboardingAnswers[F], empty: boolean) => {
        const key = LEARNED_KEY_FOR_FIELD[field];
        if (!key) return;
        const current = o[field];
        const free = (Array.isArray(current) ? current.length === 0 : current === "") || o.fromMara.includes(key);
        if (empty || !free) return;
        next[field] = value;
        fromMara.push(key);
      };
      take("name", learned.name, !learned.name);
      take("industry", learned.category, !learned.category);
      take("offerings", learned.offerings, !learned.offerings.length);
      take("customer", learned.audience, !learned.audience.length);
      take("goal", learned.goal, !learned.goal);
      take("tone", learned.personality, !learned.personality.length);
      take("brief", learned.brief, !learned.brief);
      // Facts are never prefilled: they wait, unticked, until the owner confirms each one.
      next.factsUnconfirmed = learned.facts.filter((fact) => !o.facts.includes(fact));
      next.fromMara = fromMara;
      return { ...s, onboard: next };
    });
  }, []);

  const markLearnedFailed = useCallback<VoomActions["markLearnedFailed"]>((forDescription) => {
    setState((s) => ({ ...s, onboard: { ...s.onboard, learned: null, learnedFor: forDescription.trim(), learnedNote: "failed" } }));
  }, []);

  const addOnboardAsset = useCallback<VoomActions["addOnboardAsset"]>((asset, previewUrl, computed) => {
    setState((s) => {
      const o = s.onboard;
      return {
        ...s,
        onboard: {
          ...o,
          assets: withAddedAsset(o.assets, asset),
          assetPreviews: previewUrl ? { ...o.assetPreviews, [asset.path]: previewUrl } : o.assetPreviews,
          colours: asset.kind === "logo" ? coloursAfterLogo(o.colours, computed) : o.colours,
        },
      };
    });
  }, []);

  const setOnboardAssetText = useCallback<VoomActions["setOnboardAssetText"]>((path, text, by) => {
    setState((s) => ({ ...s, onboard: { ...s.onboard, assets: withAssetText(s.onboard.assets, path, text, by) } }));
  }, []);

  const removeOnboardAsset = useCallback<VoomActions["removeOnboardAsset"]>((path) => {
    setState((s) => {
      const o = s.onboard;
      const wasLogo = o.assets.some((asset) => asset.path === path && asset.kind === "logo");
      return { ...s, onboard: { ...o, assets: withoutAsset(o.assets, path), colours: wasLogo ? coloursAfterLogoRemoved(o.colours) : o.colours } };
    });
  }, []);

  const applyWebsiteRead = useCallback<VoomActions["applyWebsiteRead"]>((read, palette) => {
    setState((s) => {
      // A look that already landed for the same address is kept.
      const previous = s.onboard.website;
      const keepLook = previous.url === read.url && previous.lookStatus && !read.lookStatus;
      const website = keepLook ? { ...read, look: previous.look, lookStatus: previous.lookStatus } : read;
      return { ...s, onboard: { ...s.onboard, website, colours: palette ? coloursAfterWebsite(s.onboard.colours, palette) : s.onboard.colours } };
    });
  }, []);

  const applyWebsiteLook = useCallback<VoomActions["applyWebsiteLook"]>((url, look, lookStatus, palette) => {
    setState((s) => {
      const current = s.onboard.website;
      // The address changed meanwhile: this look is stale.
      if (current.url !== url) return s;
      return { ...s, onboard: { ...s.onboard, website: { ...current, look, lookStatus }, colours: palette ? coloursAfterWebsite(s.onboard.colours, palette) : s.onboard.colours } };
    });
  }, []);

  const applyWebsiteDescriptionDraft = useCallback<VoomActions["applyWebsiteDescriptionDraft"]>((draft) => {
    setState((s) => {
      const o = s.onboard;
      if (!draft.trim() || (o.desc.trim() && !o.descFromWebsite)) return s;
      return { ...s, onboard: { ...o, desc: draft, descFromWebsite: true } };
    });
  }, []);

  const finishOnboarding = useCallback<VoomActions["finishOnboarding"]>(
    async (skipped) => {
      const o = state.onboard;
      setState((s) => ({ ...s, onboardSaving: true, onboardError: null }));

      // The saved mode is the one the plan allows. A higher wish is kept in
      // the kit so the upgrade prompt can show it (never silently dropped).
      const wanted = storedAutomationMode(o.auto);
      const allowed = wanted && canUseAutomationMode(state.plan, wanted) ? wanted : wanted ? (state.plan === "pro" ? "assisted" : "manual") : "";
      const payload: OnboardingInput = {
        displayName: o.displayName,
        brandName: skipped ? "" : o.name,
        brandDescription: skipped ? "" : o.desc,
        industry: skipped ? "" : o.industry,
        targetCustomer: skipped ? [] : o.customer,
        mainGoal: skipped ? "" : o.goal,
        brandPersonality: skipped ? [] : o.tone,
        preferredChannels: skipped ? [] : o.channels,
        // Budget and publishing permission are no longer asked (nothing live reads them).
        monthlyAdBudget: "",
        contentFrequency: skipped ? "" : o.freq,
        automationLevel: skipped ? "" : allowed,
        publishingPermission: "",
        // Stored through the existing email brand profile path, never on
        // `businesses` (see OnboardingInput).
        website: skipped ? "" : o.site,
        kit: skipped ? undefined : {
          brief: o.brief,
          offerings: o.offerings,
          rules: o.rules,
          words: o.words,
          notes: o.notes,
          facts: o.facts,
          ...(wanted && wanted !== allowed ? { wantedAutomation: wanted } : {}),
          // Slice 4: which saved values are MARA's reading, and the facts she
          // found that the owner did not tick (kept aside, never used).
          ...(o.fromMara.length ? { fromDescription: o.fromMara } : {}),
          ...(o.factsUnconfirmed.length ? { factsUnconfirmed: o.factsUnconfirmed } : {}),
          // Slice 5: image references and colours, only when there are some.
          ...(o.assets.length ? { assets: o.assets } : {}),
          ...(o.colours ? { colours: o.colours } : {}),
          // Slice 6: the sample captions sorted on the voice screen, only when there are some.
          ...(o.liked.length || o.disliked.length ? { voiceSamples: { liked: o.liked, disliked: o.disliked } } : {}),
          // Slice 7: the website read's small record and which sources the guesses came from.
          ...(o.website.status === "ready" || o.website.status === "empty"
            ? { website: { url: o.website.url, status: o.website.status, fetchedAt: o.website.fetchedAt, pageTitles: o.website.pageTitles, ...(o.website.look ? { look: { look: o.website.look.look, styleTags: o.website.look.styleTags } } : {}) } }
            : {}),
          ...(o.learnedWith === "description+website" ? { readSource: "website" as const } : {}),
        },
      };

      const result = await saveOnboardingAction(payload);
      if (!result.ok) {
        setState((s) => ({ ...s, onboardSaving: false, onboardError: result.error }));
        return false;
      }
      if (result.notice) toast(result.notice, "info");

      const displayName = payload.displayName.trim();
      setState((s) => ({
        ...s,
        onboardSaving: false,
        onboardError: null,
        displayName,
        brand: skipped ? s.brand : {
          name: payload.brandName.trim(),
          handle: deriveHandle(payload.brandName.trim()),
          industry: payload.industry,
          desc: payload.brandDescription,
          audience: payload.targetCustomer,
          goals: payload.mainGoal ? [payload.mainGoal] : [],
          tone: payload.brandPersonality,
          channels: payload.preferredChannels,
          budget: payload.monthlyAdBudget,
          freq: payload.contentFrequency,
          auto: payload.automationLevel,
          permission: payload.publishingPermission,
        },
      }));
      return true;
    },
    [state.onboard, state.plan, toast],
  );

  const restartOnboarding = useCallback<VoomActions["restartOnboarding"]>(async () => {
    const result = await restartOnboardingAction().catch(lostSave);
    if (!result.ok) {
      toast(result.error, "err");
      return;
    }
    setState((s) => ({ ...s, onboard: { ...emptyOnboard(), displayName: s.displayName }, onboardStep: 0, igConnected: false }));
    router.push("/app/onboarding");
  }, [router, toast]);

  const actions = useMemo<VoomActions>(
    () => ({
      goTo,
      toggleSidebar,
      toggleMenu,
      closeMenu,
      setTheme,
      toast,
      dismissToast,
      igDisconnect,
      toggleTone,
      saveBrandSettings,
      saveMediaSpend,
      setOnboardField,
      toggleOnboardArray,
      setOnboardStep,
      applyLearned,
      markLearnedFailed,
      addOnboardAsset,
      setOnboardAssetText,
      removeOnboardAsset,
      applyWebsiteRead,
      applyWebsiteLook,
      applyWebsiteDescriptionDraft,
      finishOnboarding,
      restartOnboarding,
    }),
    [
      goTo,
      toggleSidebar,
      toggleMenu,
      closeMenu,
      setTheme,
      toast,
      dismissToast,
      igDisconnect,
      toggleTone,
      saveBrandSettings,
      saveMediaSpend,
      setOnboardField,
      toggleOnboardArray,
      setOnboardStep,
      applyLearned,
      markLearnedFailed,
      addOnboardAsset,
      setOnboardAssetText,
      removeOnboardAsset,
      applyWebsiteRead,
      applyWebsiteLook,
      applyWebsiteDescriptionDraft,
      finishOnboarding,
      restartOnboarding,
    ],
  );

  const value = useMemo<VoomStateValue>(() => ({ ...state, theme }), [state, theme]);

  return (
    <StateCtx.Provider value={value}>
      <ActionsCtx.Provider value={actions}>{children}</ActionsCtx.Provider>
    </StateCtx.Provider>
  );
}

export function useVoomState(): VoomStateValue {
  const ctx = useContext(StateCtx);
  if (!ctx) throw new Error("useVoomState must be used inside VoomProvider");
  return ctx;
}

/**
 * Instagram connection for components that must not claim auto-publish when
 * the channel is disconnected. Unlike useVoomState this never throws: outside
 * a VoomProvider (isolated test renders) it reports "not confirmed" (null),
 * which callers treat exactly like a disconnected channel — the safe default.
 * The provider already syncs /api/integrations/instagram/status, so this adds
 * no network traffic of its own.
 */
export function useIgConnectedOptional(): boolean | null {
  const ctx = useContext(StateCtx);
  return ctx ? ctx.igConnected : null;
}

export function useVoomActions(): VoomActions {
  const ctx = useContext(ActionsCtx);
  if (!ctx) throw new Error("useVoomActions must be used inside VoomProvider");
  return ctx;
}
