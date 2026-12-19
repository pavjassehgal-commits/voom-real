"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useSyncExternalStore } from "react";
import { useVoomActions, useVoomState, navPath } from "@/lib/voom/store";
import { Icon } from "../icons";
import { IconBtn, cx } from "../ui/primitives";
import { automationModeStatusLine } from "@/lib/voom/automation";
import { isPlainEscape } from "@/lib/voom/focus-trap";
import { UTILITY_NAV, navFor, primaryNavId } from "./nav";
import { sidebarChannelCount, type ChannelStatuses } from "./channel-count";
import { NO_DISCOVERY_USAGE, type DiscoveryUsage } from "@/lib/voom/feature-visibility";
import { useWorkflowCounts } from "./Topbar";
import { VoomLogo } from "./VoomLogo";

/**
 * Sidebar — redesign Batch 1 (Figma "15 — Today · Dashboard home").
 *
 * A light, floating navigation card: logo, grouped navigation with a clear
 * selected state, and the workspace card (plan, real channel connections,
 * the SAVED automation mode) with Plans & billing at the bottom.
 * - No mock data: the Plan attention badge and channel progress are real reads.
 * - Accessible: semantic nav, keyboard focus, aria-current.
 * - Responsive: an overlay drawer below `md`, sticky card from `md` up.
 */
export function Sidebar({ discovery = NO_DISCOVERY_USAGE }: { discovery?: DiscoveryUsage } = {}) {
  const { sideOpen, plan, automationMode, displayName, email } = useVoomState();
  const { brand, ownerId } = useVoomState();
  const { goTo, toggleSidebar } = useVoomActions();
  const pathname = usePathname();
  const active = primaryNavId(pathname);
  const { attention } = useWorkflowCounts();
  const statuses = useConnectedChannels(ownerId);
  const youTubeSelected = (brand.channels ?? []).some((channel) => channel.trim().toLowerCase() === "youtube");
  const channels = statuses ? sidebarChannelCount(statuses, youTubeSelected) : null;
  const nav = navFor(discovery);
  const asideRef = useRef<HTMLElement>(null);
  const desktop = useDesktopLayout();

  // Phone drawer: Escape closes it, focus moves in on open and back to the
  // Open navigation button on close, and while hidden off-screen its links
  // are inert so Tab cannot reach invisible navigation. The md+ sticky
  // sidebar is never inert.
  useEffect(() => {
    if (!sideOpen || desktop) return;
    asideRef.current?.querySelector<HTMLElement>('[aria-label="Close navigation"]')?.focus({ preventScroll: true });
    function onKeyDown(event: KeyboardEvent) {
      if (isPlainEscape(event)) toggleSidebar(false);
    }
    document.addEventListener("keydown", onKeyDown);
    const aside = asideRef.current;
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      if (aside?.contains(document.activeElement)) document.querySelector<HTMLElement>('[aria-label="Open navigation"]')?.focus({ preventScroll: true });
    };
  }, [sideOpen, desktop, toggleSidebar]);

  const planLabel = plan === "max" ? "Max" : plan === "pro" ? "Pro" : "Free";
  const workspaceName = brand.name?.trim() || displayName || "Your";
  const initial = (brand.name?.trim()?.[0] || displayName?.[0] || email?.[0] || "V").toUpperCase();

  return (
    <>
      {sideOpen && (
        <div
          className="fixed inset-0 z-[85] bg-[rgba(26,31,48,0.32)] backdrop-blur-[2px] md:hidden"
          onClick={() => toggleSidebar(false)}
          aria-hidden="true"
        />
      )}
      <aside
        className={cx(
          "flex w-[264px] flex-none flex-col bg-[var(--bg)] p-3 md:p-4 md:pr-0",
          "fixed left-0 top-0 z-[90] h-dvh -translate-x-[105%] transition-transform duration-300 ease-[cubic-bezier(.32,.72,0,1)]",
          "md:sticky md:top-0 md:h-dvh md:translate-x-0",
          sideOpen && "translate-x-0",
        )}
        aria-label="Primary navigation"
        ref={asideRef}
        inert={!desktop && !sideOpen ? true : undefined}
      >
        <div className="flex h-full min-h-0 flex-col rounded-[24px] border border-[var(--sidebar-line)] bg-[var(--sidebar-bg)] text-[var(--sidebar-text)] shadow-[var(--shadow-sm)]">
          {/* Brand */}
          <div className="flex shrink-0 items-center justify-between gap-2 px-6 pb-[26px] pt-[29px]">
            <Link href="/app/home" onClick={() => toggleSidebar(false)} className="rounded-[10px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-line)]" aria-label="Voom — Home">
              <VoomLogo />
            </Link>
            <IconBtn
              className="md:hidden !h-8 !w-8 !text-[var(--sidebar-text-3)] hover:!bg-[var(--sidebar-bg-hover)]"
              onClick={() => toggleSidebar(false)}
              aria-label="Close navigation"
            >
              <Icon name="x" size={16} />
            </IconBtn>
          </div>

          {/* Navigation */}
          <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-3">
            <nav className="flex flex-col gap-4" aria-label="Main">
              {nav.map((group) => (
                <div key={group.g}>
                  {group.g && <div className="mb-1.5 px-3 text-[11px] font-semibold uppercase tracking-[0.14em] text-[var(--sidebar-text-3)]">
                    {group.g}
                  </div>}
                  <div className="flex flex-col gap-0.5">
                    {group.items.map((item) => {
                      const isActive = active === item.id;
                      const badge = item.id === "plan" && attention > 0 ? String(attention) : item.badge;
                      return (
                        <Link
                          key={item.id}
                          href={navPath(item.id)}
                          onClick={() => toggleSidebar(false)}
                          prefetch
                          aria-current={isActive ? "page" : undefined}
                          className={cx(
                            "group flex w-full items-center gap-3 rounded-[14px] px-2.5 py-[7px] text-left text-[14.5px] leading-none transition-colors duration-150",
                            "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-line)]",
                            isActive
                              ? "bg-[var(--sidebar-bg-active)] font-semibold text-[var(--sidebar-text-active)]"
                              : "font-medium text-[var(--sidebar-text-2)] hover:bg-[var(--sidebar-bg-hover)] hover:text-[var(--sidebar-text)]",
                          )}
                        >
                          <span
                            className={cx(
                              "grid h-[30px] w-[30px] place-items-center rounded-[9px] transition-colors",
                              isActive
                                ? "border border-[var(--brand-line)] bg-[var(--brand-soft)] text-[var(--sidebar-text-active)]"
                                : "text-[var(--sidebar-text-2)]",
                            )}
                          >
                            <Icon name={item.i} size={18} strokeWidth={1.75} />
                          </span>
                          <span className="min-w-0 flex-1 truncate tracking-[-0.01em]">{item.n}</span>
                          {isActive && !badge && (
                            <span className="ml-auto mr-1 h-2 w-2 rounded-full bg-[var(--brand)] shadow-[0_0_0_3px_var(--brand-soft)]" aria-hidden="true" />
                          )}
                          {badge && (
                            <span
                              className="ml-auto grid h-[22px] min-w-[22px] place-items-center rounded-full bg-[var(--brand-soft)] px-1.5 text-[11.5px] font-bold text-[var(--brand-ink)] ring-1 ring-[var(--brand-line)]"
                              aria-label={`${badge} need you`}
                            >
                              {badge}
                            </span>
                          )}
                        </Link>
                      );
                    })}
                  </div>
                </div>
              ))}
            </nav>
          </div>

          {/* Workspace context */}
          <div className="shrink-0 space-y-2.5 p-3">
            <div className="rounded-[16px] border border-[var(--sidebar-line)] bg-[var(--sidebar-bg-2,var(--surface-2))] px-3 pb-3 pt-3">
              <div className="flex items-center gap-2.5">
                <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-[linear-gradient(135deg,#7c3aed,#d946ef)] text-[13px] font-bold text-white">
                  {initial}
                </span>
                <div className="min-w-0">
                  <div className="truncate text-[13.5px] font-bold leading-[1.25] tracking-[-0.01em] text-[var(--sidebar-text)]">
                    {`${workspaceName}${workspaceName === "Your" ? "" : "’s"} workspace`}
                  </div>
                  {/*
                    Billing plan display — deliberately separate from the
                    automation state below.
                  */}
                  <div className="truncate text-[12.5px] leading-[1.25] text-[var(--sidebar-text-3)]">{`${planLabel} plan`}</div>
                </div>
              </div>
              {channels && (
                <div className="mt-2.5">
                  <div className="h-1 overflow-hidden rounded-full bg-[var(--sidebar-bg-3)]" role="progressbar" aria-valuemin={0} aria-valuemax={channels.total} aria-valuenow={channels.connected} aria-label="Channels connected">
                    <div className="h-full rounded-full bg-[linear-gradient(90deg,#8f5cfb,#d062f1)]" style={{ width: `${(channels.connected / channels.total) * 100}%` }} />
                  </div>
                  <div className="mt-1.5 text-[11.5px] text-[var(--sidebar-text-3)]">{`${channels.connected}/${channels.total} channels connected`}</div>
                </div>
              )}
              {/*
                Operational copy comes from the account's SAVED automation
                mode — never from the billing tier.
              */}
              <p className="mt-2 line-clamp-2 text-[11.5px] leading-[1.4] text-[var(--sidebar-text-3)]">
                {automationModeStatusLine(automationMode)}
              </p>
            </div>
            <nav aria-label="Workspace settings" className="flex flex-col gap-1">
              {UTILITY_NAV.map((item) => (
                <Link key={item.id} href={navPath(item.id)} onClick={() => toggleSidebar(false)}
                  aria-current={active === item.id ? "page" : undefined}
                  className={cx("flex min-h-11 items-center gap-3 rounded-[12px] px-3 text-[14px] font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-line)]",
                    active === item.id ? "bg-[var(--sidebar-bg-active)] text-[var(--sidebar-text-active)]" : "text-[var(--sidebar-text-2)] hover:bg-[var(--sidebar-bg-hover)]")}>
                  <Icon name={item.i} size={18} />{item.n}
                </Link>
              ))}
            </nav>
            <button
              type="button"
              onClick={() => { toggleSidebar(false); goTo("pricing"); }}
              className="flex h-11 w-full items-center justify-center gap-2.5 rounded-[14px] bg-[var(--sidebar-bg-3)] text-[14px] font-medium text-[var(--sidebar-text)] transition hover:bg-[var(--sidebar-bg-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-line)]"
            >
              <Icon name="card" size={18} strokeWidth={1.75} /> Plans & billing
            </button>
          </div>
        </div>
      </aside>
    </>
  );
}

/**
 * Real social connection status for the workspace card: the same channels
 * the Channels screen counts (SOCIAL_CHANNEL_READINESS_ORDER — Instagram,
 * TikTok, YouTube, LinkedIn; YouTube only where Channels shows it, see
 * sidebarChannelCount), read from their own status routes
 * once per page session and again when a connection changes. TikTok and
 * YouTube count as connected only with the publishing scope; LinkedIn's
 * status route already reports connected only with w_member_social. Known
 * difference: Instagram counts any live connection here, while Channels
 * counts only publish-ready accounts (its status route has no readiness).
 * Returns null until known, so nothing is shown rather than a guess.
 */
let channelOwner: string | null = null;
let channelStatuses: ChannelStatuses | null = null;
let channelInFlight: Promise<void> | null = null;
const channelListeners = new Set<() => void>();

type StatusView = { connected?: boolean; scopes?: string[]; status?: string; channelId?: string | null; connectedAt?: string | null };

async function readStatus(path: string, scope?: string): Promise<{ connected: boolean; connection: StatusView | null }> {
  try {
    const response = await fetch(path, { cache: "no-store" });
    if (!response.ok) return { connected: false, connection: null };
    const body = (await response.json()) as { connection?: StatusView | null };
    const connection = body.connection ?? null;
    if (!connection?.connected) return { connected: false, connection };
    return { connected: scope ? Boolean(connection.scopes?.includes(scope)) : true, connection };
  } catch {
    return { connected: false, connection: null };
  }
}

async function readPostOnceConnected(): Promise<boolean> {
  try {
    const response = await fetch("/api/integrations/postonce/status", { cache: "no-store" });
    if (!response.ok) return false;
    const body = (await response.json().catch(() => ({}))) as { connected?: boolean };
    return body.connected === true;
  } catch {
    return false;
  }
}

function refreshChannels() {
  if (channelInFlight || !channelOwner) return;
  const targetOwner = channelOwner;
  let run: Promise<void> | null = null;
  run = (async () => {
    const [instagram, tiktok, youtube, linkedin, postOnceTikTok] = await Promise.all([
      readStatus("/api/integrations/instagram/status"),
      readStatus("/api/integrations/tiktok/status", "video.publish"),
      readStatus("/api/integrations/youtube/status", "https://www.googleapis.com/auth/youtube.upload"),
      readStatus("/api/integrations/linkedin/status"),
      readPostOnceConnected(),
    ]);
    // Ignore stale responses that finished after switching accounts.
    if (channelOwner === targetOwner) {
      channelStatuses = {
        instagram: instagram.connected, tiktok: tiktok.connected || postOnceTikTok, youtube: youtube.connected, linkedin: linkedin.connected,
        youTubeConnection: youtube.connection,
      };
      channelListeners.forEach((listener) => listener());
    }
    if (channelInFlight === run) channelInFlight = null;
  })();
  channelInFlight = run;
}

function subscribeChannels(listener: () => void) {
  channelListeners.add(listener);
  if (channelListeners.size === 1) {
    window.addEventListener("voom:instagram-changed", refreshChannels);
    window.addEventListener("voom:data-changed", refreshChannels);
  }
  if (channelOwner && !channelStatuses) refreshChannels();
  return () => {
    channelListeners.delete(listener);
    if (channelListeners.size === 0) {
      window.removeEventListener("voom:instagram-changed", refreshChannels);
      window.removeEventListener("voom:data-changed", refreshChannels);
    }
  };
}

function useConnectedChannels(ownerId: string | null | undefined): ChannelStatuses | null {
  const normalized = ownerId ?? null;
  useEffect(() => {
    if (channelOwner !== normalized) {
      channelOwner = normalized;
      channelStatuses = null;
      channelInFlight = null;
      channelListeners.forEach((listener) => listener());
      if (normalized) refreshChannels();
    }
  }, [normalized]);
  const snapshot = useSyncExternalStore(subscribeChannels, () => (channelOwner === normalized ? channelStatuses : null), () => null);
  return snapshot;
}

/** True from the md breakpoint (768px), where the sidebar is a sticky card rather than a drawer. */
const DESKTOP_QUERY = "(min-width: 768px)";
function subscribeDesktop(listener: () => void) {
  const query = window.matchMedia(DESKTOP_QUERY);
  query.addEventListener("change", listener);
  return () => query.removeEventListener("change", listener);
}
function useDesktopLayout(): boolean {
  // Server render assumes desktop, so nothing is inert before hydration.
  return useSyncExternalStore(subscribeDesktop, () => window.matchMedia(DESKTOP_QUERY).matches, () => true);
}
