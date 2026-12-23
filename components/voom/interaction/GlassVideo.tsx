"use client";

import { useCallback, useEffect, useRef, useState, type ComponentPropsWithRef } from "react";
import { cx } from "@/lib/voom/cx";
import { Icon } from "@/components/voom/icons";

type IosVideo = HTMLVideoElement & { webkitEnterFullscreen?: () => void };
const HIDE_AFTER_MS = 2400;

function clock(seconds: number) {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const whole = Math.floor(seconds);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}

/**
 * A <video> with VOOM's glass playback bar. Every prop, ref and media event
 * reaches the real element unchanged. The browser's own controls are used
 * until this component is running, and again if it is in native full screen.
 */
export function GlassVideo({ className, wrapperClassName, style, ref, "aria-label": label = "Video", ...props }: ComponentPropsWithRef<"video"> & { wrapperClassName?: string }) {
  const frame = useRef<HTMLDivElement | null>(null);
  const video = useRef<HTMLVideoElement | null>(null);
  const hide = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [ready, setReady] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [muted, setMuted] = useState(Boolean(props.muted));
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [visible, setVisible] = useState(true);
  const [blocked, setBlocked] = useState(false);

  const attach = useCallback((node: HTMLVideoElement | null) => {
    video.current = node;
    if (typeof ref === "function") ref(node);
    else if (ref) ref.current = node;
  }, [ref]);

  const wake = useCallback(() => {
    setVisible(true);
    if (hide.current) clearTimeout(hide.current);
    hide.current = setTimeout(() => {
      // Never hide the control the owner is using.
      if (video.current && !video.current.paused && !frame.current?.querySelector(".voom-glassbar:focus-within")) setVisible(false);
    }, HIDE_AFTER_MS);
  }, []);

  useEffect(() => {
    const node = video.current;
    if (!node) return;
    const sync = () => {
      setPlaying(!node.paused && !node.ended);
      setMuted(node.muted);
      setTime(node.currentTime);
      setDuration(Number.isFinite(node.duration) ? node.duration : 0);
    };
    const play = () => { setBlocked(false); sync(); wake(); };
    const pause = () => { sync(); setVisible(true); };
    const wait = () => setWaiting(true);
    const go = () => { setWaiting(false); sync(); };
    const events: [string, () => void][] = [["play", play], ["pause", pause], ["ended", pause], ["timeupdate", sync], ["loadedmetadata", sync], ["durationchange", sync], ["volumechange", sync], ["seeked", go], ["waiting", wait], ["playing", go], ["canplay", go], ["emptied", go]];
    for (const [name, handler] of events) node.addEventListener(name, handler);
    sync();
    setReady(true);
    return () => {
      for (const [name, handler] of events) node.removeEventListener(name, handler);
      if (hide.current) clearTimeout(hide.current);
    };
  }, [wake]);

  function toggle() {
    const node = video.current;
    if (!node) return;
    wake();
    if (node.paused) node.play().catch(() => setBlocked(true));
    else node.pause();
  }
  function fullscreen() {
    const node = video.current as IosVideo | null;
    if (!node) return;
    if (document.fullscreenElement) void document.exitFullscreen();
    else if (frame.current?.requestFullscreen) frame.current.requestFullscreen().catch(() => node.webkitEnterFullscreen?.());
    else node.webkitEnterFullscreen?.(); // iPhone
  }

  return (
    <div ref={frame} className={cx("voom-player", wrapperClassName)} data-playing={playing || undefined} data-quiet={ready && playing && !visible ? "" : undefined}
      onPointerMove={(event) => { if (event.pointerType === "mouse") wake(); }} onFocus={wake}>
      <video {...props} ref={attach} style={style} className={className} controls={!ready} playsInline aria-label={label}
        onClick={(event) => {
          props.onClick?.(event);
          if (!ready) return;
          // A tap first brings hidden controls back; a second tap pauses.
          if (playing && !visible) wake(); else toggle();
        }} />
      {ready && <>
        {!playing && <button type="button" className="voom-player__big" aria-label={`Play ${label.toLowerCase()}`} onClick={toggle}><Icon name="play" size={22} /></button>}
        {waiting && playing && <span className="voom-player__wait" aria-hidden="true" />}
        <div className="voom-glassbar" role="group" aria-label={`${label} controls`}>
          <button type="button" aria-label={playing ? "Pause" : "Play"} onClick={toggle}>{playing ? <PauseMark /> : <Icon name="play" size={15} />}</button>
          <input type="range" min={0} max={duration || 1} step={0.05} value={Math.min(time, duration || 1)} disabled={!duration} aria-label="Position" aria-valuetext={`${clock(time)} of ${clock(duration)}`}
            style={{ "--at": `${duration ? (time / duration) * 100 : 0}%` } as React.CSSProperties}
            onChange={(event) => { const node = video.current; if (!node) return; node.currentTime = Number(event.target.value); setTime(node.currentTime); wake(); }} />
          <span className="voom-glassbar__time" aria-hidden="true">{clock(duration ? duration - time : 0)}</span>
          <button type="button" aria-label={muted ? "Turn sound on" : "Mute"} aria-pressed={muted} onClick={() => { const node = video.current; if (node) { node.muted = !node.muted; setMuted(node.muted); wake(); } }}><SoundMark off={muted} /></button>
          <button type="button" aria-label="Full screen" onClick={fullscreen}><ExpandMark /></button>
        </div>
        {blocked && <p role="alert" className="voom-player__note">This video couldn&apos;t start. Tap play to try again.</p>}
      </>}
    </div>
  );
}

const mark = { width: 16, height: 16, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true } as const;
function PauseMark() { return <svg {...mark}><path d="M8.5 5.5v13M15.5 5.5v13" strokeWidth={3} /></svg>; }
function SoundMark({ off }: { off: boolean }) { return <svg {...mark}><path d="M4 9.5v5h3.5L12 18.5v-13L7.5 9.5H4Z" />{off ? <path d="m16 9.5 5 5m0-5-5 5" /> : <path d="M15.5 9a4 4 0 0 1 0 6M18 6.5a7.6 7.6 0 0 1 0 11" />}</svg>; }
function ExpandMark() { return <svg {...mark}><path d="M9 4H4v5M15 4h5v5M9 20H4v-5M15 20h5v-5" /></svg>; }
