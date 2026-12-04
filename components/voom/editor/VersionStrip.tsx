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
 * Wave 2.3 version strip: "Every version is kept. Tap an older one to go back."
 *
 * Two distinct steps, never merged:
 * 1. Tapping a version only PREVIEWS it. Nothing about the post changes.
 * 2. "Use vN for this post" RESTORES it (server, exact version check). That
 *    is a picture change: an approved post loses its approval and must be
 *    reviewed again before it can publish. No credits are used.
 */
export function VersionStrip({ versions, viewingId, onView, onRestore, restoring = false, restoreDisabled = false, approved = false }: {
  versions: readonly StripVersion[];
  viewingId: string | null;
  onView: (id: string) => void;
  onRestore?: (id: string) => void;
  restoring?: boolean;
  restoreDisabled?: boolean;
  approved?: boolean;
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
        <div className="mt-1.5">
          <p role="status" className="text-[11.5px] leading-relaxed text-text-3">
            Previewing {viewing.label}. The post still uses {versions.find((version) => version.current)?.label ?? "its current picture"}; nothing has changed.
          </p>
          {onRestore && viewing.source === "mara" ? (
            <>
              <button
                type="button"
                disabled={restoring || restoreDisabled}
                onClick={() => onRestore(viewing.id)}
                className="mt-1.5 rounded-full border border-line bg-surface px-3 py-1 text-[12px] font-semibold text-text transition hover:bg-surface-2 disabled:opacity-50"
              >
                {restoring ? "Switching picture…" : `Use ${viewing.label} for this post`}
              </button>
              <p className="mt-1 text-[11px] leading-relaxed text-text-3">
                {approved
                  ? "This withdraws the current approval. You'll review and approve the post again before it can publish. No credits are used."
                  : "The post will use this picture. Approve it when you're ready. No credits are used."}
              </p>
            </>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
