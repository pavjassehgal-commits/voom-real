"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { UnifiedEditor } from "@/components/voom/editor/UnifiedEditor";
import { ChannelGlyph } from "@/components/voom/redesign/ui";
import { useModal } from "@/lib/voom/modal";
import type { ContentItem } from "@/lib/voom/content-library-core";
import { oneOffTimeLabel } from "@/lib/voom/plan-one-off";

/** Separate from the generated week: these records never enter its bulk actions or coverage. */
export function OneOffPlanPosts({ ownerId, timeZone }: { ownerId: string; timeZone: string }) {
  const { open } = useModal();
  const [state, setState] = useState<{ ownerId: string; items: ContentItem[]; limited: boolean } | null>(null);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(true);
  const sequence = useRef(0);
  const refresh = useCallback(async () => {
    const attempt = ++sequence.current;
    setPending(true); setError("");
    try {
      const response = await fetch("/api/plan/one-off", { cache: "no-store", headers: { "X-VOOM-Owner": ownerId } });
      const body = await response.json() as { ownerId?: string; items?: ContentItem[]; limited?: boolean; error?: string };
      if (attempt !== sequence.current) return;
      if (!response.ok || body.ownerId !== ownerId || !Array.isArray(body.items)) throw new Error(body.error ?? "One-off posts couldn't load. Try again.");
      setState({ ownerId, items: body.items, limited: body.limited === true });
    } catch (reason) {
      if (attempt === sequence.current) setError(reason instanceof Error ? reason.message : "One-off posts couldn't load. Try again.");
    } finally {
      if (attempt === sequence.current) setPending(false);
    }
  }, [ownerId]);
  const invalidate = useCallback(() => { ++sequence.current; }, []);
  useEffect(() => {
    let active = true;
    const changed = () => { void refresh(); };
    queueMicrotask(() => { if (active) void refresh(); });
    window.addEventListener("voom:data-changed", changed);
    return () => { active = false; invalidate(); window.removeEventListener("voom:data-changed", changed); };
  }, [refresh, invalidate]);
  const current = state?.ownerId === ownerId ? state : null;
  return <section className="voom-card mb-5 min-w-0 p-5 sm:p-6" aria-labelledby="one-off-posts">
    <h2 id="one-off-posts" className="text-[18px] font-semibold text-text">One-off posts</h2>
    <p className="mt-1 text-sm text-text-2">Posts made in Create. Unscheduled drafts stay outside the dated week and do not fill marketing slots.</p>
    {pending && <p role="status" className="mt-3 text-sm text-text-2">Updating one-off posts…</p>}
    {error && <p role="alert" className="mt-3 text-sm">{error} <button type="button" className="underline" onClick={() => void refresh()}>Retry one-off posts</button></p>}
    {!pending && !error && current?.items.length === 0 && <p className="mt-3 text-sm text-text-2">No active one-off posts. Your published posts remain in Library.</p>}
    {!error && <ul className="mt-3 divide-y divide-line">
      {current?.items.map(item => <li key={item.id} className="flex min-w-0 items-center gap-3 py-3">
        <ChannelGlyph channel={item.channel} size={22} />
        <div className="min-w-0 flex-1"><p className="break-words text-sm font-semibold">{item.title}</p><p className="text-xs text-text-2">{item.typeLabel} · {item.stateLabel} · {oneOffTimeLabel(item, timeZone)}</p></div>
        <button type="button" className="shrink-0 text-sm font-semibold underline" onClick={() => open(<UnifiedEditor draftId={item.id} kind={item.kind} onChanged={() => void refresh()} />)}>Open editor</button>
      </li>)}
    </ul>}
    {current?.limited && <p className="mt-3 text-xs text-text-2">Showing up to 50 recent one-off posts per channel group. <Link href="/app/library" className="underline">View Library</Link></p>}
  </section>;
}
