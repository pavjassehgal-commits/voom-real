"use client";

import { failureText } from "@/lib/voom/failure-text";
import { useCallback, useEffect, useRef, useState } from "react";
import { Btn } from "@/components/voom/ui/primitives";
import { Icon } from "@/components/voom/icons";
import { WaitingMessage } from "@/components/voom/feedback/Waiting";
import { CREDIT_COSTS } from "@/lib/billing/credits";
import { GlassVideo, HoldButton } from "@/components/voom/interaction";
import { useFilms } from "@/components/voom/films/engine";
import { VOOMFlight } from "@/components/voom/game/VOOMFlight";

/**
 * The MARA video generation panel for Post Studio (Reel / Story video).
 *
 * The four steps reflect REAL server-side job states — the panel only shows
 * "Generating" once a real provider job id exists on the durable job record,
 * and "Processing" while Voom downloads, validates and stores the output.
 * There is no simulated progress.
 */
export interface ClientGeneration {
  id: string;
  status: string;
  phase: "preparing" | "generating" | "processing" | "ready" | "failed" | "cancelled";
  mediaType: "video";
  generationMode: string | null;
  durationSeconds: number | null;
  createdAt: string;
  startedAt: string | null;
  completedAt: string | null;
  safeError: string | null;
  previewUrl: string | null;
}

const STEPS = ["Preparing", "Generating", "Processing", "Ready"] as const;

function stepIndexFor(phase: ClientGeneration["phase"]): number {
  if (phase === "preparing") return 0;
  if (phase === "generating") return 1;
  if (phase === "processing") return 2;
  if (phase === "ready") return 3;
  return -1;
}

const ACTIVE_PHASES = new Set<string>(["generating", "processing"]);

export function GenerationPanel({
  postId,
  kind,
  initial,
  preparing,
  onSettled,
  watch,
}: {
  postId: string;
  kind: "reel" | "story";
  /** The job returned by the start request (null before it resolves). */
  initial: ClientGeneration | null;
  /** True while the start request itself is in flight. */
  preparing: boolean;
  /** Called once when the panel reaches a terminal state. */
  onSettled: () => void;
  /**
   * Follow a job that is already running, from a screen that is not the
   * editor (the Plan preview). Shows the same real stages and VOOM Flight,
   * but offers no button that could start, replace or cancel a generation.
   */
  watch?: { endpoint: string; label: string };
}) {
  const statusUrl = watch?.endpoint ?? `/api/posts/${encodeURIComponent(postId)}/generation`;
  const [generation, setGeneration] = useState<ClientGeneration | null>(initial);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [action, setAction] = useState<string | null>(null);
  const [used, setUsed] = useState(false);
  const [flightOpen, setFlightOpen] = useState(false);
  const films = useFilms();
  const settledRef = useRef(false);
  const launcherRef = useRef<HTMLButtonElement | null>(null);
  const flightWasOpen = useRef(false);
  // The flight portals to <body>; when it minimizes (or the job settles it),
  // keyboard focus returns to the launcher the customer came from.
  useEffect(() => {
    if (flightWasOpen.current && !flightOpen) launcherRef.current?.focus({ preventScroll: true });
    flightWasOpen.current = flightOpen;
  }, [flightOpen]);

  const phase = preparing ? "preparing" : generation?.phase ?? "preparing";
  const active = preparing || (generation ? ACTIVE_PHASES.has(generation.phase) : false);

  const refresh = useCallback(async () => {
    try {
      const response = await fetch(statusUrl, { cache: "no-store" });
      const body = await response.json() as { generation?: ClientGeneration | null; error?: string };
      if (!response.ok) throw new Error(body.error ?? "That generation could not be loaded.");
      if (body.generation) {
        setGeneration(body.generation);
        if (!ACTIVE_PHASES.has(body.generation.phase) && !settledRef.current) {
          settledRef.current = true;
          onSettled();
        }
      }
      setError("");
    } catch (reason) {
      setError(failureText(reason, "That generation could not be loaded."));
    }
  }, [statusUrl, onSettled]);

  // The flight is available for the whole real job — including the preparing
  // phase before the provider starts — and the moment the job reaches a
  // terminal state the overlay closes itself, so the finished result (or the
  // failure) is what the customer sees — never a game covering it.
  const jobInFlight = preparing
    || Boolean(generation && generation.phase !== "ready" && generation.phase !== "failed" && generation.phase !== "cancelled");
  // Close the optional flight the moment the job settles — adjusted during
  // render with the previous-value pattern (never inside an effect), so the
  // finished result is what the customer sees.
  const [flightWasInFlight, setFlightWasInFlight] = useState(jobInFlight);
  if (jobInFlight !== flightWasInFlight) {
    setFlightWasInFlight(jobInFlight);
    if (!jobInFlight) setFlightOpen(false);
  }

  // Optional UI refresh: the server-side media worker owns the provider
  // lifecycle and continues without this component. A refresh may opportunistically
  // advance the persisted job, but closing this panel never stops generation.
  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(() => void refresh(), 6000);
    return () => window.clearInterval(timer);
  }, [active, refresh]);

  async function regenerate() {
    setAction("regenerate");
    setError("");
    setNotice("");
    settledRef.current = false;
    try {
      const response = await fetch(`/api/posts/${encodeURIComponent(postId)}/generation`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "regenerate", idempotencyKey: crypto.randomUUID() }),
      });
      const body = await response.json() as { generation?: ClientGeneration | null; error?: string; message?: string };
      if (!response.ok || !body.generation) throw new Error(body.error ?? "Voom couldn't start that generation safely.");
      setGeneration(body.generation);
      setNotice(body.message ?? "MARA started a new video generation. This can take a few minutes.");
      setUsed(false);
    } catch (reason) {
      setError(failureText(reason, "Voom couldn't start that generation safely."));
    } finally {
      setAction(null);
    }
  }

  async function confirmUse() {
    setAction("use");
    setNotice("");
    setError("");
    try {
      const response = await fetch(`/api/posts/${encodeURIComponent(postId)}/generation`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "use" }),
      });
      const body = await response.json() as { error?: string; message?: string };
      if (!response.ok) throw new Error(body.error ?? "Voom couldn't record that choice.");
      setNotice(body.message ?? "This video is in use.");
      setUsed(true);
    } catch (reason) {
      setError(failureText(reason, "Voom couldn't record that choice."));
    } finally {
      setAction(null);
    }
  }

  async function cancel() {
    setAction("cancel");
    setError("");
    try {
      const response = await fetch(`/api/posts/${encodeURIComponent(postId)}/generation`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "cancel" }),
      });
      const body = await response.json() as { generation?: ClientGeneration | null; error?: string; message?: string };
      if (!response.ok || !body.generation) throw new Error(body.error ?? "Voom couldn't cancel that generation.");
      setGeneration(body.generation);
      setNotice(body.message ?? "Generation cancelled.");
    } catch (reason) {
      setError(failureText(reason, "Voom couldn't cancel that generation."));
    } finally {
      setAction(null);
    }
  }

  const stepIndex = stepIndexFor(phase);
  const failed = phase === "failed" || phase === "cancelled";
  // B3: rotating waiting copy keyed to the REAL job phase — words only, never
  // percentages or invented completion times (the static facts stay below).
  const WAITING_BY_PHASE: Record<string, readonly string[]> = {
    preparing: ["Starting your video job…", "Reading your brand and plan…", "Preparing the direction…"],
    generating: ["Rendering with the video provider…", "Your current asset stays untouched…", "Nothing replaces it until a new video validates…"],
    processing: ["Fetching the finished video…", "Checking format, frame and length…", "Attaching it to your draft…"],
  };
  const waitingMessages = active ? WAITING_BY_PHASE[phase] ?? null : null;

  return (
    <div className="@container rounded-2xl border border-brand/30 bg-surface p-4">
      <div className="flex items-center gap-2">
        <span className="voom-grad grid h-8 w-8 place-items-center rounded-lg text-white">
          <Icon name="spark" size={14} />
        </span>
        <div>
          <b className="text-[13.5px]">{watch?.label ?? <>MARA {kind === "reel" ? "Reel" : "Story"} video</>}</b>
          <p className="text-[11px] text-text-3">{watch ? "Already started · opening this costs nothing" : <>9:16 · {CREDIT_COSTS.video} credits per video · stored privately in Voom · nothing published</>}</p>
        </div>
      </div>

      {/* The layout answers the PANEL's own width (container queries), not the
          viewport: inside the editor's 300px media column the old viewport-based
          four columns squeezed boxes to ~61px and split words mid-way. Two
          columns by default, four only when the container itself is wide. */}
      <div className="mt-3.5 grid grid-cols-2 gap-1.5 @md:grid-cols-4">
        {STEPS.map((label, index) => {
          const done = !failed && (index < stepIndex || stepIndex === 3 && index === 3);
          const current = !failed && index === stepIndex && stepIndex !== 3;
          return (
            <div
              key={label}
              className={`rounded-lg border px-1.5 py-1.5 text-center text-[10px] font-semibold uppercase leading-tight tracking-tight whitespace-nowrap sm:px-2 sm:text-[10.5px] sm:tracking-wide ${
                done ? "border-green/40 bg-green/10 text-green" : current ? "border-brand/50 bg-[var(--brand-soft)] text-brand" : "border-line bg-surface-2 text-text-3"
              }`}
            >
              {label}
            </div>
          );
        })}
      </div>

      {error ? <p role="alert" className="mt-3 rounded-lg border border-red/35 bg-red/10 px-3 py-2 text-[12.5px] text-red">{error}</p> : null}
      {notice ? <p role="status" className="mt-3 rounded-lg border border-green/35 bg-green/10 px-3 py-2 text-[12.5px] text-green">{notice}</p> : null}

      {phase === "preparing" ? (
        <p className="mt-3 text-[12.5px] leading-relaxed text-text-2">
          MARA is reading your brand and plan, writing the visual direction and starting the video job. This can take a minute.
        </p>
      ) : null}
      {phase === "generating" ? (
        <p className="mt-3 text-[12.5px] leading-relaxed text-text-2">
          The video provider is rendering your {kind === "reel" ? "Reel" : "Story"} — this usually takes a few minutes. Your current asset is unchanged until a new video is validated and stored.
        </p>
      ) : null}
      {phase === "processing" ? (
        <p className="mt-3 text-[12.5px] leading-relaxed text-text-2">
          Voom is downloading the video and checking it (format, 9:16 frame, length) before attaching it.
        </p>
      ) : null}
      {waitingMessages ? <WaitingMessage messages={waitingMessages} className="mt-2" /> : null}
      {failed ? <p className="mt-3 text-[12.5px] leading-relaxed text-text-2">{generation?.safeError ?? "Generation didn't finish."}</p> : null}

      {phase === "ready" && generation?.previewUrl ? (
        <div className="mt-3.5">
          <div className="mx-auto w-full max-w-[220px] overflow-hidden rounded-[18px] border border-line bg-black">
            <GlassVideo src={generation.previewUrl} aria-label="Generated video" preload="metadata" className="aspect-[9/16] h-auto w-full object-cover" />
          </div>
          <p className="mt-2 text-center text-[11px] text-text-3">
            {generation.durationSeconds ? `${generation.durationSeconds}s · ` : ""}private signed preview · regenerations keep the current video until a new one validates
          </p>
          {!watch && <div className="mt-3 flex flex-wrap justify-center gap-2">
            <Btn variant="primary" phase={action === "use" ? "busy" : used ? "done" : "idle"} className="!h-12" disabled={action !== null || used} onClick={() => void confirmUse()}>
              {action === "use" ? "Saving…" : used ? "In use" : "Use this"}
            </Btn>
            {!films && <HoldButton tone="paid-quiet" cost={CREDIT_COSTS.video} busy={action === "regenerate"} busyLabel="Starting…" disabled={action !== null} onConfirm={regenerate}>
              <Icon name="spark" size={13} /> Regenerate
            </HoldButton>}
          </div>}
        </div>
      ) : null}

      {failed && !watch && !films ? (
        <div className="mt-3 flex flex-wrap justify-center gap-2">
          <HoldButton cost={CREDIT_COSTS.video} busy={action === "regenerate"} busyLabel="Starting…" disabled={action !== null} onConfirm={regenerate}>
            <Icon name="spark" size={13} /> Try again
          </HoldButton>
        </div>
      ) : null}

      {generation?.status === "queued" && !preparing && !watch ? (
        <div className="mt-3 flex justify-center">
          <Btn size="sm" variant="ghost" disabled={action !== null} onClick={() => void cancel()}>
            {action === "cancel" ? "Cancelling…" : "Cancel"}
          </Btn>
        </div>
      ) : null}

      {jobInFlight && !flightOpen ? (
        <div className="mt-3 flex justify-center">
          <Btn ref={launcherRef} size="sm" variant="outline" data-voom-flight-launcher="" onClick={() => setFlightOpen(true)}>
            <Icon name="spark" size={13} /> Play VOOM Flight while MARA works
          </Btn>
        </div>
      ) : null}

      {flightOpen && jobInFlight ? (
        <VOOMFlight
          statusLine={
            phase === "preparing"
              ? "MARA is preparing your video"
              : phase === "processing"
                ? "Voom is checking the finished video"
                : "MARA is rendering your video"
          }
          waitingMessages={waitingMessages}
          onMinimize={() => setFlightOpen(false)}
        />
      ) : null}
    </div>
  );
}
