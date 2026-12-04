"use client";

import { cx } from "@/components/voom/ui/primitives";

export interface StripVersion {
  id: string;
  label: string;
  source: "mara" | "upload";
  current: boolean;
  previewUrl: string | null;
}

/**
 * Wave 2.3 version strip: "Every version is kept. Tap an older one" to look
 * at it. Selecting a version only changes what the preview shows; it never
 * changes the post, its approval, schedule or credits. The post keeps using
 * the version marked "In use".
 */
export function VersionStrip({ versions, viewingId, onView }: {
  versions: readonly StripVersion[];
  viewingId: string | null;
  onView: (id: string) => void;
}) {
  if (versions.length < 2) return null;
  const viewing = versions.find((version) => version.id === viewingId) ?? versions.find((version) => version.current) ?? null;
  return (
    <div className="mt-2.5" role="group" aria-label="Picture versions">
      <div className="flex flex-wrap gap-1.5">
        {versions.map((version) => {
          const selected = viewing?.id === version.id;
          return (
            <button
              key={version.id}
              type="button"
              aria-pressed={selected}
              aria-label={`${version.label}${version.current ? ", in use" : ""}${version.source === "upload" ? ", your upload" : ""}`}
              onClick={() => onView(version.id)}
              className={cx(
                "rounded-full border px-2.5 py-1 text-[12px] font-semibold tabular-nums transition focus-visible:outline-2 focus-visible:outline-offset-2",
                selected ? "border-transparent bg-text text-bg" : "border-line bg-surface-2 text-text-2 hover:text-text",
              )}
            >
              {version.label}{version.current ? " · in use" : ""}
            </button>
          );
        })}
      </div>
      {viewing && !viewing.current ? (
        <p role="status" className="mt-1.5 text-[11.5px] leading-relaxed text-text-3">
          Viewing {viewing.label}. The post still uses {versions.find((version) => version.current)?.label ?? "its current picture"}; nothing changed.
        </p>
      ) : null}
    </div>
  );
}
