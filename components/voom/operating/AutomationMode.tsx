"use client";

import { failureText } from "@/lib/voom/failure-text";
import { useRouter } from "next/navigation";
import { beginHapticGesture, haptic } from "@/lib/voom/haptics";
import { useState } from "react";
import { Icon } from "@/components/voom/icons";
import { DisabledReason, ErrorNote, useFlash } from "@/components/voom/interaction";
import { Btn, cx } from "@/components/voom/ui/primitives";
import {
  AUTOMATION_MODES,
  AUTOMATION_MODE_EVENT,
  AUTOMATION_MODE_LABELS,
  automationModeCards,
  storedAutomationMode,
  type AutomationModeCard,
  type AutomationModeValue,
} from "@/lib/voom/automation";
import { canUseAutomationMode, getPlanConfig, type PlanId } from "@/lib/billing/plans";

/**
 * The mode the SERVER confirmed is the authoritative one. Broadcasting it lets
 * every shell surface that describes automation state (the sidebar) follow the
 * same saved value instead of deriving its own.
 */
function announceSavedMode(mode: AutomationModeValue) {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(AUTOMATION_MODE_EVENT, { detail: { mode } }));
}

export function AutomationMode({
  initial,
  confirmed: initiallyConfirmed = true,
  plan = "free",
  starterEligible = false,
  compact = false,
  describe = false,
  showPlanSummary = true,
}: {
  initial: AutomationModeValue;
  /**
   * False when the stored value is an onboarding answer or nothing at all
   * (see automationModeState). Scheduled planning stays off until the owner
   * confirms a mode here; confirming saves the canonical, plan-checked value.
   */
  confirmed?: boolean;
  plan?: PlanId;
  starterEligible?: boolean;
  compact?: boolean;
  describe?: boolean;
  showPlanSummary?: boolean;
}) {
  const router = useRouter();
  const [mode, setMode] = useState(initial);
  const [confirmed, setConfirmed] = useState(initiallyConfirmed);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState<AutomationModeValue | null>(null);
  const [saved, flashSaved] = useFlash<AutomationModeValue>();

  const planConfig = getPlanConfig(plan);

  function isModeAllowed(value: AutomationModeValue): boolean {
    return canUseAutomationMode(plan,value,starterEligible);
  }

  async function choose(next: AutomationModeValue) {
    const gesture = beginHapticGesture(); // synchronous: the click that chose this mode
    // Re-choosing the shown mode is how an unconfirmed account confirms it.
    if ((next === mode && confirmed) || busy) return;
    if (!isModeAllowed(next)) {
      haptic("warning", gesture);
      setError(
        next === "autopilot"
          ? "Autopilot is available on Max plan only. Upgrade to Max to use Autopilot."
          : "Assisted is available on Pro and Max plans. Upgrade to use Assisted.",
      );
      return;
    }
    setBusy(true);
    setSaving(next);
    setError("");
    try {
    const response = await fetch("/api/automation-mode", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mode: next }),
    });
    const body = (await response.json()) as { error?: string; mode?: string };
    if (response.ok) { setMode(next); setConfirmed(true); }
    else setError(body.error ?? "Voom couldn't save that mode.");
    // The server echoes the saved mode; fall back to the mode we asked for.
    if (response.ok) {
      flashSaved(next);
      announceSavedMode(storedAutomationMode(body.mode) ?? next);
      router.refresh();
    }
    haptic(response.ok ? "success" : "error", gesture);
    } catch (reason) {
      setError(failureText(reason, "Voom couldn't save that mode."));
      haptic("error", gesture);
    } finally {
      setBusy(false);
      setSaving(null);
    }
  }

  const locked = AUTOMATION_MODES.filter((value) => !isModeAllowed(value));
  const lockedReason = !locked.length ? null : locked.length > 1
    ? `${AUTOMATION_MODE_LABELS[locked[0]]} needs Pro or Max. ${AUTOMATION_MODE_LABELS[locked[1]]} needs Max.`
    : `${AUTOMATION_MODE_LABELS[locked[0]]} needs Max.`;
  const cards = automationModeCards(mode);
  // Width discipline: the control is placed in page headers, so every level is
  // shrinkable and capped at its container (`min-w-0`/`max-w-full`) and the
  // explanation below wraps instead of forcing a single-line max-content width
  // that would push the whole page wider than the viewport.
  return (
    <div className="min-w-0 max-w-full">
      <div role="group" className={cx("flex max-w-full min-w-0 flex-wrap gap-1 rounded-xl border border-line bg-surface-2 p-1", !compact && "max-w-md")} aria-label="Automation mode">
        {AUTOMATION_MODES.map((value) => {
          const allowed = isModeAllowed(value);
          return (
            <Btn
              key={value}
              size="sm"
              variant={mode === value ? "primary" : "plain"}
              aria-pressed={mode === value && confirmed}
              phase={saving === value ? "busy" : saved === value ? "done" : "idle"}
              disabled={busy || !allowed}
              onClick={() => void choose(value)}
              className={compact ? "px-2.5" : undefined}
              title={!allowed ? (value === "autopilot" ? "Requires Max plan" : "Requires Pro or Max plan") : undefined}
            >
              {AUTOMATION_MODE_LABELS[value]}
              {!allowed && <Icon name="lock" size={12} />}
            </Btn>
          );
        })}
      </div>
      {lockedReason && <DisabledReason className="mt-2">{lockedReason}</DisabledReason>}
      {!confirmed && (
        <div role="status" className="mt-2 flex min-w-0 max-w-full flex-wrap items-center gap-2 rounded-lg border border-amber/40 bg-amber/10 px-3 py-2 text-xs leading-relaxed text-text">
          <span className="min-w-0 flex-1">{`Confirm your automation mode. Voom reads your setup as ${AUTOMATION_MODE_LABELS[mode]}; scheduled planning stays off until you confirm or choose a mode.`}</span>
          <Btn size="sm" variant="primary" disabled={busy || !isModeAllowed(mode)} onClick={() => void choose(mode)}>
            {`Confirm ${AUTOMATION_MODE_LABELS[mode]}`}
          </Btn>
        </div>
      )}
      {error && <ErrorNote className="mt-2 max-w-full break-words">{error}</ErrorNote>}
      {/* One text node: the server and the client must render identical text. */}
      {showPlanSummary && <p className="mt-2 min-w-0 max-w-full break-words text-[11px] leading-relaxed text-text-3">
        {`Current plan: ${planConfig.name} · Allowed modes: ${AUTOMATION_MODES.filter(isModeAllowed).join(", ")} · ${starterEligible && plan === "free" ? "Starter pictures require explicit requests and your final approval." : planConfig.blurb}`}
      </p>}
      {describe && (
        <div className="mt-6 grid gap-3 md:grid-cols-3">
          {cards.map((card) => (
            <ModeCard key={card.value} card={card} allowed={isModeAllowed(card.value)} plan={plan} />
          ))}
        </div>
      )}
    </div>
  );
}

function ModeCard({ card, allowed, plan }: { card: AutomationModeCard; allowed: boolean; plan: PlanId }) {
  return (
    <div
      data-mode={card.value}
      data-active={card.active ? "true" : "false"}
      aria-current={card.active ? "true" : undefined}
      className={cx("rounded-xl border p-4 transition-[background-color,border-color,box-shadow] duration-200 ease-[cubic-bezier(0.2,0,0,1)]", card.active ? "border-brand bg-[var(--brand-soft)]" : "border-line bg-surface-2", !allowed && "opacity-60")}
    >
      <div className="flex flex-wrap items-center gap-2">
        <b>{card.label}</b>
        {card.active && (
          <span className="inline-flex items-center gap-1 rounded-[7px] border border-brand/40 bg-surface px-2.5 py-[3px] text-[11.5px] font-semibold text-brand">
            <Icon name="check" size={11} />
            Active
          </span>
        )}
        {card.recommended && (
          <span className="inline-flex items-center rounded-[7px] border border-line bg-surface px-2.5 py-[3px] text-[11.5px] font-medium text-text-3">
            Recommended
          </span>
        )}
        {!allowed && (
          <span className="inline-flex items-center rounded-[7px] border border-amber/40 bg-amber/10 px-2.5 py-[3px] text-[11.5px] font-medium text-amber">
            {`Requires ${card.value === "autopilot" ? "Max" : "Pro"}`}
          </span>
        )}
      </div>
      <p className="mt-1 text-xs leading-relaxed text-text-3">{card.summary}</p>
      <p className="mt-2 text-xs leading-relaxed text-text-2">
        <b className="font-semibold">Paid media:</b>
        {` ${card.media}`}
      </p>
      {card.warning && (
        <p className={cx("mt-2.5 flex items-start gap-1.5 rounded-lg border border-amber/35 px-2.5 py-2 text-xs leading-relaxed text-amber", card.active ? "bg-amber/15" : "bg-amber/10")}>
          <Icon name="warn" size={13} className="mt-[1px] flex-none" />
          <span>{card.warning}</span>
        </p>
      )}
      {!allowed && (
        <p className="mt-2 text-[11px] text-text-3">
          {`Your ${plan} plan does not support ${card.label} mode.`}
        </p>
      )}
    </div>
  );
}
