"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Icon } from "@/components/voom/icons";
import { oneOffCreateHref, type OneOffKind } from "@/lib/voom/create/one-off";

const CHOICES: { kind?: OneOffKind; label: string; detail: string; icon: string }[] = [
  { kind: "instagram_post", label: "Post", detail: "Instagram picture or text", icon: "img" },
  { kind: "reel", label: "Reel", detail: "Instagram vertical video", icon: "reel" },
  { kind: "story", label: "Story", detail: "Instagram, gone in 24 hours", icon: "story" },
  { kind: "tiktok_video", label: "TikTok video", detail: "Bring your own video", icon: "video" },
  { kind: "linkedin_text", label: "LinkedIn post", detail: "Words only", icon: "pencil" },
];
const WIDTH = 288;
const HEIGHT = 330;
const EDGE = 12;

/**
 * Opens the formats Create offers, straight from the button. Each choice is a
 * link to the one Create screen with that format selected; choosing makes
 * nothing. YouTube stays on the Create screen, which knows whether it is connected.
 */
export function CreateMenu({ children, className }: { children: ReactNode; className?: string }) {
  const [place, setPlace] = useState<{ style: CSSProperties; root: Element } | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const id = useId();
  const open = place !== null;

  function toggle() {
    if (open || !trigger.current) { setPlace(null); return; }
    const rect = trigger.current.getBoundingClientRect();
    const width = Math.min(WIDTH, window.innerWidth - EDGE * 2);
    const left = Math.max(EDGE, Math.min(rect.right - width, window.innerWidth - width - EDGE));
    const up = window.innerHeight - rect.bottom < HEIGHT && rect.top > window.innerHeight - rect.bottom;
    const originX = Math.round(rect.left + rect.width / 2 - left);
    setPlace({
      root: trigger.current.closest(".voom-shell") ?? document.body,
      style: {
        position: "fixed", left, width, ...(up ? { bottom: window.innerHeight - rect.top + 8 } : { top: rect.bottom + 8 }),
        ...({ "--menu-origin": `${originX}px ${up ? "100%" : "0%"}` } as CSSProperties),
      },
    });
  }

  useEffect(() => {
    if (!open) return;
    menu.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus({ preventScroll: true });
    const close = () => setPlace(null);
    const outside = (event: Event) => {
      const target = event.target as Node | null;
      if (!menu.current?.contains(target) && !trigger.current?.contains(target)) close();
    };
    document.addEventListener("pointerdown", outside, true);
    window.addEventListener("resize", close);
    // The page may still be settling from the tap (iPhone momentum, focus scrolling).
    const settled = setTimeout(() => window.addEventListener("scroll", outside, true), 300);
    return () => {
      clearTimeout(settled);
      document.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("scroll", outside, true);
      window.removeEventListener("resize", close);
    };
  }, [open]);

  function onKeyDown(event: KeyboardEvent) {
    if (event.key === "Escape") {
      event.preventDefault(); event.stopPropagation();
      setPlace(null); trigger.current?.focus({ preventScroll: true });
      return;
    }
    if (event.key === "Tab") { setPlace(null); trigger.current?.focus({ preventScroll: true }); return; }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const items = [...menu.current!.querySelectorAll<HTMLElement>('[role="menuitem"]')];
    const at = items.indexOf(document.activeElement as HTMLElement);
    const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 : (at + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
    items[next].focus({ preventScroll: true });
  }

  const choice = "flex min-h-[52px] items-center gap-3 rounded-[14px] px-2.5 text-left text-text transition hover:bg-surface-2 focus-visible:bg-[var(--brand-soft-2)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-line)]";
  return (
    <>
      <button ref={trigger} type="button" className={className} data-create-menu="" aria-haspopup="menu" aria-expanded={open} aria-controls={open ? id : undefined} onClick={toggle}>{children}</button>
      {place && createPortal(
        <div ref={menu} id={id} role="menu" aria-label="Create" onKeyDown={onKeyDown} style={place.style}
          className="voom-portal z-[90] voom-create-menu max-h-[calc(100dvh-24px)] overflow-y-auto rounded-[20px] border border-line bg-[var(--surface-solid)] p-1.5 shadow-[var(--shadow-lg)]">
          {CHOICES.map((entry, index) => (
            <Link key={entry.label} role="menuitem" tabIndex={-1} href={oneOffCreateHref(entry.kind)} onClick={() => setPlace(null)} className={choice} style={{ "--i": index } as CSSProperties}>
              <span className="grid h-9 w-9 shrink-0 place-items-center rounded-[11px] bg-[var(--brand-soft)] text-[var(--brand-ink)]"><Icon name={entry.icon} size={17} /></span>
              <span className="min-w-0"><span className="block text-[14px] font-semibold leading-tight">{entry.label}</span><span className="block text-[12.5px] text-text-2">{entry.detail}</span></span>
            </Link>
          ))}
        </div>, place.root)}
    </>
  );
}
