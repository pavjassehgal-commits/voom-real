"use client";

import { failureText } from "@/lib/voom/failure-text";
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { UnifiedEditor } from "@/components/voom/editor/UnifiedEditor";
import { ChannelGlyph } from "@/components/voom/redesign/ui";
import { Icon } from "@/components/voom/icons";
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
      if (!response.ok || body.ownerId !== ownerId || !Array.isArray(body.items)) throw new Error(body.error ?? "Individual posts could not load. Try again.");
      setState({ ownerId, items: body.items, limited: body.limited === true });
    } catch (reason) {
      if (attempt === sequence.current) setError(failureText(reason, "Individual posts could not load. Try again."));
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
  const preview = current?.items.slice(0, 3) ?? [];
  const summary = pending ? 'Updating…' : error ? 'Could not load' : current?.items.length ? `${current.items.length} active` : 'None active';
  return <section className="voom-card mb-5 min-w-0 p-4 sm:p-5" aria-labelledby="one-off-posts">
    <details>
      <summary className="flex cursor-pointer list-none items-center justify-between gap-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2 focus-visible:ring-offset-bg">
        <span className="min-w-0"><span id="one-off-posts" role="heading" aria-level={2} className="block text-[16px] font-semibold text-text">Individual posts</span><span className="text-xs text-text-2">Posts you created separately from your weekly marketing plan.</span></span>
        <span className="flex shrink-0 items-center gap-2 rounded-full bg-surface-2 px-3 py-1 text-xs font-semibold text-text-2">{summary}<Icon name="chevD" size={13} /></span>
      </summary>
      <div className="mt-3 border-t border-line pt-3">
        <p className="text-sm text-text-2">These posts stay separate from your weekly plan and do not change your scheduled posts.</p>
        {pending && <p role="status" className="mt-3 text-sm text-text-2">Updating individual posts…</p>}
        {error && <p role="alert" className="mt-3 text-sm">{error} <button type="button" className="underline" onClick={() => void refresh()}>Retry loading individual posts</button></p>}
        {!pending && !error && current?.items.length === 0 && <p className="mt-3 text-sm text-text-2">No individual posts yet. Your published posts remain in Library.</p>}
        {!error && <ul className="mt-2 divide-y divide-line">
          {preview.map(item => <li key={item.id} className="flex min-w-0 items-center gap-3 py-3">
            <ChannelGlyph channel={item.channel} size={22} />
            <div className="min-w-0 flex-1"><p className="break-words text-sm font-semibold">{item.title}</p><p className="text-xs text-text-2">{item.typeLabel} · {item.stateLabel} · {oneOffTimeLabel(item, timeZone)}</p></div>
            <button type="button" className="voom-tap shrink-0 text-sm font-semibold underline" onClick={() => open(<UnifiedEditor draftId={item.id} kind={item.kind} onChanged={() => void refresh()} />)}>Open editor</button>
          </li>)}
        </ul>}
        {(current?.items.length ?? 0) > preview.length || current?.limited
          ? <p className="mt-3 text-xs text-text-2">Showing the 3 most recent. <Link href="/app/library" className="font-semibold underline">View all in Library</Link></p>
          : <p className="mt-3 text-xs text-text-2"><Link href="/app/library" className="font-semibold underline">View in Library</Link></p>}
      </div>
    </details>
  </section>;
}
