"use client";

import { useRouter } from "next/navigation";
import { Icon } from "@/components/voom/icons";
import { BTN } from "@/components/voom/redesign/ui";
import { useModal } from "@/lib/voom/modal";
import { cx } from "@/lib/voom/cx";
import { UnifiedEditor } from "@/components/voom/editor/UnifiedEditor";

/**
 * Post-detail actions (Phase 4B, UX rule 4): one primary door. Edit opens the
 * existing editor — the one place that enforces approval, schedule and media
 * rules — and the editor's own state decides what you can do next. "Replace
 * media" stays as the contextual shortcut on the media card. Refreshing the
 * detail after a change is unchanged.
 */
export function ContentDetailActions({ id, editor, variant = "header" }: {
  id: string;
  editor: "post" | "social" | "linkedin";
  variant?: "header" | "replace";
}) {
  const router = useRouter();
  const { open } = useModal();
  const openEditor = () => {
    const onChanged = () => router.refresh();
    open(<UnifiedEditor draftId={id} editor={editor} onChanged={onChanged} />);
  };
  if (variant === "replace") {
    return <button type="button" onClick={openEditor} className="shrink-0 font-semibold text-[var(--brand-ink)] hover:underline">Replace media</button>;
  }
  return (
    <button type="button" onClick={openEditor} className={cx(BTN.primary)}><Icon name="pencil" size={15} /> Edit post</button>
  );
}
