/**
 * Confirmation chime — an original, synthesized two-note cue (no audio assets).
 *
 * Opt-in: stored in this browser only, next to the Motion and Haptic
 * preferences in Settings → Appearance (UX rule 8). Safe to call from the
 * server or from any component: it never throws and never blocks the UI.
 */

export const SOUND_STORAGE_KEY = "voom-sound";

type WindowWithAudio = Window & { webkitAudioContext?: typeof AudioContext };

let context: AudioContext | null = null;

/** True only when the owner turned the chime on in this browser. */
export function soundEnabled(): boolean {
  try {
    return window.localStorage.getItem(SOUND_STORAGE_KEY) === "on";
  } catch {
    return false;
  }
}

/** C5 → E5, soft sine, ~350 ms. Deliberately gentle: it plays on successes only. */
export function successChime(): void {
  try {
    if (typeof window === "undefined" || !soundEnabled()) return;
    const Ctor = window.AudioContext ?? (window as WindowWithAudio).webkitAudioContext;
    if (!Ctor) return;
    if (!context) context = new Ctor();
    const ctx = context;
    if (ctx.state === "suspended") void ctx.resume();
    const start = ctx.currentTime;
    for (const [frequency, delay] of [[523.25, 0], [659.25, 0.12]] as const) {
      const oscillator = ctx.createOscillator();
      const gain = ctx.createGain();
      oscillator.type = "sine";
      oscillator.frequency.value = frequency;
      gain.gain.setValueAtTime(0.0001, start + delay);
      gain.gain.exponentialRampToValueAtTime(0.16, start + delay + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + delay + 0.34);
      oscillator.connect(gain);
      gain.connect(ctx.destination);
      oscillator.start(start + delay);
      oscillator.stop(start + delay + 0.36);
    }
  } catch {
    /* A chime must never break a save. */
  }
}
