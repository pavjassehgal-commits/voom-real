"use client";

import { useState } from "react";
import { cx } from "@/lib/voom/cx";
import { Icon } from "@/components/voom/icons";
import { beginHapticGesture, haptic } from "@/lib/voom/haptics";
import { ActionGlyph } from "./ActionGlyph";
import { useFlash } from "./useFlash";

/** Copies text and says "Copied" only once the browser reports that it did. */
export function CopyButton({ text, label = "Copy", what = "text", className }: { text: string; label?: string; what?: string; className?: string }) {
  const [done, flash] = useFlash<"copied">();
  const [failed, setFailed] = useState(false);
  async function copy() {
    const gesture = beginHapticGesture();
    setFailed(false);
    try {
      await navigator.clipboard.writeText(text);
      flash("copied");
      haptic("light", gesture);
    } catch { setFailed(true); }
  }
  return (
    <span className={cx("inline-flex items-center gap-2", className)}>
      <button type="button" onClick={() => void copy()} disabled={!text} aria-label={`${label} ${what}`} className="voom-copy">
        {done ? <ActionGlyph phase="done" size={15} /> : <Icon name="copy" size={14} />}{done ? "Copied" : label}
      </button>
      <span role="status" className={failed ? "text-[12px] text-red" : "sr-only"}>{failed ? "Your browser blocked copying. Select the text to copy it." : done ? `Copied ${what}` : ""}</span>
    </span>
  );
}
