"use client";

import { createContext, useContext, useSyncExternalStore, type ReactNode } from "react";
import { Icon } from "@/components/voom/icons";
import Link from "next/link";
import { oneOffCreateHref, type OneOffKind } from "@/lib/voom/create/one-off";
import { cx } from "@/lib/voom/cx";

const TodayOwnerContext = createContext<string>("anon");

/** Scopes Today session-only UI dismissals to the signed-in owner without requiring VoomProvider during isolated SSR. */
export function TodayOwnerProvider({ ownerId, children }: { ownerId?: string | null; children: ReactNode }) {
  return <TodayOwnerContext.Provider value={ownerId || "anon"}>{children}</TodayOwnerContext.Provider>;
}

const NOTICE_EVENT = "voom:today-notice-dismissed";

function noticeKey(ownerId: string | null | undefined, id: string) {
  return `voom:today-notice:${ownerId || "anon"}:${id}`;
}

function readDismissed(ownerId: string | null | undefined, id: string): boolean {
  try {
    return window.sessionStorage.getItem(noticeKey(ownerId, id)) === "1";
  } catch {
    return false; // storage unavailable: the notice simply stays visible
  }
}

function subscribeNotices(listener: () => void) {
  window.addEventListener(NOTICE_EVENT, listener);
  return () => window.removeEventListener(NOTICE_EVENT, listener);
}

/**
 * A Today notice the user can hide for this browser session. Dismissal is a
 * presentation preference only; it never changes workflow state. Notice ids
 * include the date, so a fact that still holds is shown again the next day.
 */
export function DismissibleNotice({ id, children }: { id: string; children: ReactNode }) {
  const ownerId = useContext(TodayOwnerContext);
  const hidden = useSyncExternalStore(subscribeNotices, () => readDismissed(ownerId, id), () => false);
  if (hidden) return null;
  return (
    <div className="relative">
      {children}
      <button
        type="button"
        onClick={() => {
          try { window.sessionStorage.setItem(noticeKey(ownerId, id), "1"); } catch { /* best effort */ }
          window.dispatchEvent(new Event(NOTICE_EVENT));
        }}
        className="absolute right-3 top-3 grid h-8 w-8 place-items-center rounded-full text-[var(--coral)] transition hover:bg-[rgba(198,88,40,0.08)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--coral)] sm:right-4 sm:top-1/2 sm:-translate-y-1/2"
        aria-label="Hide this notice for today"
      >
        <Icon name="x" size={17} />
      </button>
    </div>
  );
}

const QUICK_CREATE: { kind: OneOffKind; label: string; hint: string; icon: string; tone: string }[] = [
  { kind: "instagram_post", label: "Post", hint: "Image or text post", icon: "img", tone: "bg-surface-3 text-text-2" },
  { kind: "reel", label: "Reel", hint: "Short-form video", icon: "reel", tone: "bg-[var(--coral-soft)] text-[var(--coral)]" },
  { kind: "story", label: "Story", hint: "Quick update", icon: "story", tone: "bg-[var(--coral-soft)] text-[var(--coral)]" },
  // Track A8a: Create offers YouTube only to owners with a YouTube connection,
  // so Home's one-tap video goes to TikTok (video only), which every owner has.
  { kind: "tiktok_video", label: "Video", hint: "TikTok video", icon: "video", tone: "bg-surface-3 text-text-2" },
];

/** Quick create opens the one Create screen directly on the chosen format. */
export function QuickCreate() {
  return (
    <div className="mt-3 flex flex-col gap-1">
      {QUICK_CREATE.map((entry) => (
        <Link
          key={entry.kind}
          href={oneOffCreateHref(entry.kind)}
          className="flex items-center gap-3 rounded-[12px] px-1.5 py-2 text-left transition hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-line)]"
        >
          <span className={cx("grid h-9 w-9 shrink-0 place-items-center rounded-[10px]", entry.tone)}>
            <Icon name={entry.icon} size={17} />
          </span>
          <span className="min-w-0">
            <span className="block text-[14px] font-semibold leading-tight text-text">{entry.label}</span>
            <span className="block text-[12px] text-text-3">{entry.hint}</span>
          </span>
        </Link>
      ))}
      <Link
        href={oneOffCreateHref()}
        className="mt-2 flex h-10 items-center gap-2.5 rounded-[12px] border border-[var(--brand-line)] bg-[var(--brand-soft-2)] px-3 text-[13.5px] font-semibold text-[var(--brand-ink)] transition hover:bg-[var(--brand-soft)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-line)]"
      >
        <span className="voom-create-btn grid h-6 w-6 place-items-center rounded-full text-white">
          <Icon name="sparkle" size={12} />
        </span>
        Use MARA to create
      </Link>
    </div>
  );
}
