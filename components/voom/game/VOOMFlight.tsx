"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Btn } from "@/components/voom/ui/primitives";
import { Icon } from "@/components/voom/icons";
import { WaitingMessage } from "@/components/voom/feedback/Waiting";
import { sparkChime } from "@/lib/voom/sound";

/**
 * VOOM Flight — an original, optional side-scrolling mini-game for the wait
 * while MARA works on a longer operation (UX rules 1, 8, 9, 15).
 *
 * - Purely presentational: it never fetches, never posts, and never touches
 *   the generation job. Minimizing or closing it cannot cancel anything.
 * - The real generation status stays visible in the header for the whole
 *   flight; there are no invented percentages, progress bars or ETAs.
 * - Keyboard (↑ ↓ / W S), pointer and touch all steer the aircraft.
 * - Score lives only in this component — no database, no leaderboards.
 * - Decorative motion and the collect blip respect the reduced-motion and
 *   sound preferences; the game never starts on its own.
 */

export interface VOOMFlightProps {
  /** One honest sentence about what MARA/Voom is really doing right now. */
  statusLine: string;
  /** The same rotating honest waiting messages the panel already shows. */
  waitingMessages?: readonly string[] | null;
  onMinimize: () => void;
}

interface Obstacle { x: number; gapY: number; passed: boolean }
interface Spark { x: number; y: number; taken: boolean }

const PLANE_X = 0.16;
const PLANE_R = 0.034;
const OBSTACLE_W = 0.075;
const GAP = 0.36;
const BASE_SPEED = 0.32; // canvas widths per second
const MAX_SPEED = 0.58;

function prefersReducedMotion(): boolean {
  try {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false;
  }
}

export function VOOMFlight({ statusLine, waitingMessages, onMinimize }: VOOMFlightProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const frameRef = useRef(0);
  const [score, setScore] = useState(0);
  const [best, setBest] = useState(0);
  const [over, setOver] = useState(false);

  const reducedRef = useRef(false);
  const stateRef = useRef({
    y: 0.5,
    input: 0,
    pointerTarget: null as number | null,
    obstacles: [] as Obstacle[],
    sparks: [] as Spark[],
    spawnX: 1.1,
    sparkX: 1.4,
    distance: 0,
    speed: BASE_SPEED,
    last: 0,
    over: false,
    score: 0,
    stars: [] as { x: number; y: number; s: number }[],
  });

  const restart = useCallback(() => {
    const s = stateRef.current;
    s.y = 0.5;
    s.input = 0;
    s.pointerTarget = null;
    s.obstacles = [];
    s.sparks = [];
    s.spawnX = 1.05;
    s.sparkX = 1.35;
    s.distance = 0;
    s.speed = BASE_SPEED;
    s.over = false;
    s.score = 0;
    setScore(0);
    setOver(false);
    stateRef.current.last = 0;
  }, []);

  // ── input ────────────────────────────────────────────────────────────────
  useEffect(() => {
    reducedRef.current = prefersReducedMotion();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "ArrowUp" || event.key === "w" || event.key === "W") {
        event.preventDefault();
        stateRef.current.input = -1;
        stateRef.current.pointerTarget = null;
      } else if (event.key === "ArrowDown" || event.key === "s" || event.key === "S") {
        event.preventDefault();
        stateRef.current.input = 1;
        stateRef.current.pointerTarget = null;
      }
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (["ArrowUp", "ArrowDown", "w", "W", "s", "S"].includes(event.key)) stateRef.current.input = 0;
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("keyup", onKeyUp);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("keyup", onKeyUp);
    };
  }, []);

  // The overlay portals to document.body (outside any transformed editor), so
  // it owns its own keyboard boundary while open: focus lands on the game when
  // it mounts, Tab cycles only inside the overlay, and Escape minimizes the
  // flight here — it never reaches the editor beneath. The steering keys keep
  // bubbling to the window listeners above.
  const minimizeRef = useRef(onMinimize);
  useEffect(() => {
    minimizeRef.current = onMinimize;
  });
  useEffect(() => {
    wrapRef.current?.focus({ preventScroll: true });
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        minimizeRef.current();
        return;
      }
      if (event.key !== "Tab") return;
      const root = rootRef.current;
      if (!root) return;
      const cycle = Array.from(root.querySelectorAll<HTMLElement>("button, [tabindex='-1']"))
        .filter((el) => !el.hasAttribute("disabled"));
      if (cycle.length === 0) return;
      const current = cycle.indexOf(document.activeElement as HTMLElement);
      event.preventDefault();
      event.stopPropagation();
      const next = event.shiftKey
        ? (current <= 0 ? cycle.length - 1 : current - 1)
        : (current < 0 || current === cycle.length - 1 ? 0 : current + 1);
      cycle[next]?.focus();
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, []);

  const aimAt = useCallback((clientY: number) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    stateRef.current.pointerTarget = Math.min(1, Math.max(0, (clientY - rect.top) / rect.height));
    stateRef.current.input = 0;
  }, []);

  // ── loop ─────────────────────────────────────────────────────────────────
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const s = stateRef.current;
    if (s.stars.length === 0) {
      for (let i = 0; i < 26; i += 1) s.stars.push({ x: Math.random(), y: Math.random(), s: 0.6 + Math.random() * 1.6 });
    }

    const resize = () => {
      const wrap = wrapRef.current;
      if (!wrap) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const width = Math.max(320, wrap.clientWidth);
      const height = Math.max(200, wrap.clientHeight);
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();
    window.addEventListener("resize", resize);

    const spawn = () => {
      s.spawnX += 0.46;
      const gapY = 0.24 + Math.random() * 0.52;
      s.obstacles.push({ x: s.spawnX, gapY, passed: false });
      if (Math.random() < 0.75) {
        s.sparkX = s.spawnX - 0.23;
        s.sparks.push({ x: s.sparkX, y: Math.min(0.9, Math.max(0.1, gapY + (Math.random() - 0.5) * 0.14)), taken: false });
      }
    };
    spawn();
    s.spawnX = 1.6;

    const step = (time: number) => {
      frameRef.current = requestAnimationFrame(step);
      const wrap = wrapRef.current;
      if (!wrap) return;
      const width = wrap.clientWidth;
      const height = wrap.clientHeight;
      if (!s.last) s.last = time;
      const dt = Math.min(0.05, (time - s.last) / 1000);
      s.last = time;

      if (!s.over) {
        s.speed = Math.min(MAX_SPEED, BASE_SPEED + s.distance * 0.0035);
        s.distance += s.speed * dt;
        // steering
        if (s.pointerTarget !== null) {
          const delta = s.pointerTarget - s.y;
          s.y += Math.max(-0.9 * dt, Math.min(0.9 * dt, delta * 6 * dt));
        } else {
          s.y += s.input * 0.62 * dt;
        }
        s.y = Math.max(0.05, Math.min(0.95, s.y));
        // world
        for (const obstacle of s.obstacles) obstacle.x -= s.speed * dt;
        for (const spark of s.sparks) spark.x -= s.speed * dt;
        s.obstacles = s.obstacles.filter((o) => o.x > -0.2);
        s.sparks = s.sparks.filter((sp) => sp.x > -0.1 && !sp.taken);
        if (s.obstacles.length === 0 || s.obstacles[s.obstacles.length - 1].x < 0.62) spawn();

        // collect
        for (const spark of s.sparks) {
          const dx = spark.x - PLANE_X;
          const dy = spark.y - s.y;
          if (dx * dx + dy * dy < 0.0034) {
            spark.taken = true;
            s.score += 1;
            setScore(s.score);
            setBest((current) => Math.max(current, s.score));
            sparkChime();
          }
        }
        // collide
        for (const obstacle of s.obstacles) {
          if (PLANE_X + PLANE_R > obstacle.x && PLANE_X - PLANE_R < obstacle.x + OBSTACLE_W) {
            if (s.y - PLANE_R < obstacle.gapY - GAP / 2 || s.y + PLANE_R > obstacle.gapY + GAP / 2) {
              s.over = true;
              setOver(true);
            }
          }
        }
        if (s.y - PLANE_R <= 0 || s.y + PLANE_R >= 1) {
          s.over = true;
          setOver(true);
        }
      }

      // ── draw ─────────────────────────────────────────────────────────────
      ctx.clearRect(0, 0, width, height);
      ctx.fillStyle = "#0b0a14";
      ctx.fillRect(0, 0, width, height);
      // stars (decorative — frozen under reduced motion)
      for (const star of s.stars) {
        if (!reducedRef.current && !s.over) star.x -= s.speed * dt * 0.12;
        if (star.x < 0) star.x += 1;
        ctx.fillStyle = "rgba(196, 181, 253, 0.5)";
        ctx.beginPath();
        ctx.arc(star.x * width, star.y * height, star.s, 0, Math.PI * 2);
        ctx.fill();
      }
      // storm pillars
      for (const obstacle of s.obstacles) {
        const x = obstacle.x * width;
        const w = OBSTACLE_W * width;
        const gapTop = (obstacle.gapY - GAP / 2) * height;
        const gapBottom = (obstacle.gapY + GAP / 2) * height;
        ctx.fillStyle = "#17142e";
        ctx.strokeStyle = "rgba(139, 92, 246, 0.55)";
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.roundRect(x, -12, w, gapTop + 12, 10);
        ctx.fill();
        ctx.stroke();
        ctx.beginPath();
        ctx.roundRect(x, gapBottom, w, height - gapBottom + 12, 10);
        ctx.fill();
        ctx.stroke();
      }
      // sparks
      for (const spark of s.sparks) {
        const cx = spark.x * width;
        const cy = spark.y * height;
        const spin = reducedRef.current ? 0 : (time / 380) % (Math.PI * 2);
        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate(spin);
        ctx.fillStyle = "#c4b5fd";
        ctx.shadowColor = "rgba(167, 139, 250, 0.9)";
        ctx.shadowBlur = 10;
        ctx.beginPath();
        ctx.moveTo(0, -7);
        ctx.lineTo(5, 0);
        ctx.lineTo(0, 7);
        ctx.lineTo(-5, 0);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      }
      // aircraft — an original purple dart
      const px = PLANE_X * width;
      const py = s.y * height;
      const bank = reducedRef.current || s.over ? 0 : Math.max(-0.35, Math.min(0.35, s.input * 0.35));
      ctx.save();
      ctx.translate(px, py);
      ctx.rotate(bank);
      const body = ctx.createLinearGradient(-14, -8, 16, 8);
      body.addColorStop(0, "#7c3aed");
      body.addColorStop(1, "#c084fc");
      ctx.fillStyle = body;
      ctx.strokeStyle = "rgba(255,255,255,0.85)";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(16, 0);
      ctx.lineTo(-8, -9);
      ctx.lineTo(-4, 0);
      ctx.lineTo(-8, 9);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = "rgba(255,255,255,0.95)";
      ctx.beginPath();
      ctx.arc(4, 0, 2.4, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      // test handle (local, read-only)
      (window as unknown as { __voomFlight?: unknown }).__voomFlight = {
        score: s.score, y: s.y, over: s.over, obstacles: s.obstacles.length,
      };
    };
    frameRef.current = requestAnimationFrame(step);
    return () => {
      cancelAnimationFrame(frameRef.current);
      window.removeEventListener("resize", resize);
    };
  }, [restart]);

  // A crashed flight offers a fresh one from the same overlay.
  const flyAgain = useCallback(() => restart(), [restart]);

  // Portaled to <body>: a transformed or scrolling editor container must never
  // clip the game, its status line or the Minimize control, and the voom-portal
  // scope makes fonts and tokens resolve against the current theme here.
  if (typeof document === "undefined") return null;
  return createPortal(
    <div
      ref={rootRef}
      className="voom-portal fixed inset-0 z-[120] flex flex-col bg-[rgba(8,7,16,0.94)] backdrop-blur-[6px]"
      role="dialog"
      aria-modal="true"
      aria-label="VOOM Flight"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 px-4 py-3 sm:px-6">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="voom-grad grid h-8 w-8 shrink-0 place-items-center rounded-lg text-white">
            <Icon name="spark" size={14} />
          </span>
          <div className="min-w-0">
            <p className="text-[13.5px] font-semibold text-white">VOOM Flight</p>
            <p className="truncate text-[11.5px] text-white/60">{statusLine}</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          {waitingMessages ? <WaitingMessage messages={waitingMessages} className="hidden text-white/70 sm:flex" /> : null}
          <Btn size="sm" variant="outline" onClick={onMinimize} aria-label="Minimize VOOM Flight — generation continues">
            <Icon name="arrow" size={13} /> Minimize
          </Btn>
        </div>
      </div>

      <div className="flex min-h-0 flex-1 items-center justify-center p-3 sm:p-5">
        <div
          ref={wrapRef}
          tabIndex={-1}
          aria-label="VOOM Flight play area — steer with arrow keys or drag"
          className="relative aspect-[16/9] w-full max-w-[880px] overflow-hidden rounded-2xl border border-brand/40 bg-[#0b0a14] outline-none"
        >
          <canvas
            ref={canvasRef}
            className="absolute inset-0 h-full w-full touch-none"
            onPointerMove={(event) => aimAt(event.clientY)}
            onPointerDown={(event) => aimAt(event.clientY)}
            aria-label="VOOM Flight play area"
          />
          {over ? (
            <div className="absolute inset-0 grid place-items-center bg-black/65 px-4 text-center">
              <div>
                <p className="text-lg font-semibold text-white">Flight over — {score} spark{score === 1 ? "" : "s"} collected{best > 0 ? ` · best ${best}` : ""}</p>
                <p className="mt-1 text-[12.5px] text-white/60">MARA is still working. The real result appears when it is ready.</p>
                <div className="mt-4 flex flex-wrap justify-center gap-2">
                  <Btn size="sm" variant="primary" onClick={flyAgain}>Fly again</Btn>
                  <Btn size="sm" variant="outline" onClick={onMinimize}>Back to MARA</Btn>
                </div>
              </div>
            </div>
          ) : null}
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/10 px-4 py-3 text-[11.5px] text-white/55 sm:px-6">
        <span>Sparks {score}{best > 0 ? ` · best ${best}` : ""} · local to this visit</span>
        <span>Steer with ↑ ↓ or drag · generation continues while you fly</span>
      </div>
    </div>,
    document.body,
  );
}
