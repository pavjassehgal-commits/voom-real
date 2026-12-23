"use client";

import { useLayoutEffect, type RefObject } from "react";
import { reducedMotionPreferred } from "@/lib/voom/haptics";

type Media = HTMLImageElement | HTMLVideoElement;
type Origin = { card: DOMRect; thumb: HTMLElement | null; at: number };

/** Where the last opened card sat on screen, so its preview can grow out of it. */
let origin: Origin | null = null;
const FRESH_MS = 1500;
const FLIGHT_MS = 540;
/** Leaves the finger at once, slowly enough to follow, and lands softly. */
const EASE = "cubic-bezier(0.35, 0.3, 0.1, 1)";

export function rememberOrigin(card: Element | null | undefined) {
  if (!card) return;
  origin = { card: card.getBoundingClientRect(), thumb: card.querySelector<HTMLElement>("[data-plan-thumb]"), at: performance.now() };
}

/** A still of what the thumbnail shows right now, uncropped. Null when it shows no picture yet. */
function stillOf(thumb: HTMLElement): { still: HTMLElement; ratio: number } | null {
  const media = thumb.querySelector<Media>("img, video");
  if (!media) return null;
  const video = media instanceof HTMLVideoElement;
  const width = video ? media.videoWidth : media.naturalWidth, height = video ? media.videoHeight : media.naturalHeight;
  if (!width || !height || (video && media.readyState < 2)) return null;
  let still: HTMLElement;
  if (video) {
    const canvas = document.createElement("canvas");
    const shrink = Math.min(1, 720 / width);
    canvas.width = Math.round(width * shrink); canvas.height = Math.round(height * shrink);
    try { canvas.getContext("2d")?.drawImage(media, 0, 0, canvas.width, canvas.height); } catch { return null; }
    still = canvas;
  } else {
    const image = new Image();
    image.src = media.currentSrc || media.src; image.alt = "";
    still = image;
  }
  still.style.cssText = "display:block;width:100%;height:100%;object-fit:contain";
  return { still, ratio: width / height };
}

/** Where an element rests, ignoring the rise its sheet is still making. */
function restingBox(node: HTMLElement, sheet: HTMLElement) {
  const box = node.getBoundingClientRect();
  return { left: box.left, top: box.top - new DOMMatrixReadOnly(getComputedStyle(sheet).transform).m42, width: box.width, height: box.height };
}

/**
 * Opens a preview out of the card that was pressed: the card's own picture
 * lifts off, travels and grows into its place while the sheet rises around it.
 * Purely decorative and never in the way: the dialog is live from the first
 * frame, and with reduced motion, or without a recent card, nothing plays.
 */
export function useGrowFromCard(ref: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const from = origin;
    origin = null;
    const sheet = ref.current;
    if (!sheet || !from || performance.now() - from.at > FRESH_MS || reducedMotionPreferred() || typeof sheet.animate !== "function") return;
    const timing: KeyframeAnimationOptions = { duration: FLIGHT_MS, easing: EASE };
    const running: Animation[] = [];
    let flyer: HTMLElement | null = null, frame = 0, timer: ReturnType<typeof setTimeout> | undefined;

    // The sheet rises from where the card was, so near and far cards both feel connected.
    const box = sheet.getBoundingClientRect();
    const rise = Math.min(240, Math.max(72, from.card.top - box.top));
    running.push(sheet.animate([
      { transform: `translateY(${rise}px)`, opacity: 0 }, { opacity: 1, offset: 0.24 }, { transform: "none", opacity: 1 },
    ], timing));
    const backdrop = sheet.parentElement;
    if (backdrop) running.push(backdrop.animate([{ backgroundColor: "transparent", backdropFilter: "blur(0px)" }, {}], { duration: 320, easing: "ease-out" }));

    const picture = from.thumb && stillOf(from.thumb);
    const target = sheet.querySelector<HTMLElement>("[data-plan-visual]");
    const start = from.thumb?.getBoundingClientRect();
    if (picture && target && start?.width && start.height) {
      const { still, ratio } = picture, thumb = from.thumb!;
      const radius = parseFloat(getComputedStyle(thumb).borderTopLeftRadius) || 12;
      // The preview waits behind its travelling picture; neither is ever seen twice.
      const hold = target.animate([{ opacity: 0 }, { opacity: 0 }], { duration: 4000 });
      const lifted = thumb.animate([{ opacity: 0 }, { opacity: 0 }], { duration: 4000 });
      running.push(hold, lifted);
      const node = document.createElement("div");
      node.setAttribute("aria-hidden", "true");
      node.dataset.planFlight = "";
      flyer = node;
      const land = () => {
        hold.cancel(); lifted.cancel();
        const fade = node.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 140, easing: "ease-out", fill: "forwards" });
        fade.onfinish = () => node.remove();
      };
      const giveUp = performance.now() + 300;
      const launch = () => {
        const frameBox = restingBox(target, sheet);
        // A picture has no height until the browser has decoded it.
        if (frameBox.height < 40) {
          if (performance.now() < giveUp) { frame = requestAnimationFrame(launch); return; }
          hold.cancel(); lifted.cancel(); node.remove(); return;
        }
        // The picture itself inside its frame, without any letterbox.
        const width = Math.min(frameBox.width, frameBox.height * ratio), height = width / ratio;
        const left = frameBox.left + (frameBox.width - width) / 2, top = frameBox.top + (frameBox.height - height) / 2;
        const scale = Math.max(start.width / width, start.height / height);
        const dx = start.left + start.width / 2 - (left + width / 2), dy = start.top + start.height / 2 - (top + height / 2);
        const cropX = Math.max(0, (width - start.width / scale) / 2), cropY = Math.max(0, (height - start.height / scale) / 2);
        node.style.cssText = `position:fixed;z-index:96;pointer-events:none;left:${left}px;top:${top}px;width:${width}px;height:${height}px;will-change:transform,clip-path`;
        node.append(still);
        document.body.append(node);
        const flight = node.animate([
          { transform: `translate(${dx}px, ${dy}px) scale(${scale})`, clipPath: `inset(${cropY}px ${cropX}px round ${radius / scale}px)` },
          { transform: "none", clipPath: "inset(0px 0px round 18px)" },
        ], { ...timing, fill: "forwards" });
        running.push(flight);
        // The sheet can still grow while it loads. Follow the preview gently, never in a jump.
        let shiftX = 0, shiftY = 0;
        const follow = () => {
          const now = restingBox(target, sheet);
          const wantX = now.left + now.width / 2 - (frameBox.left + frameBox.width / 2), wantY = now.top + now.height / 2 - (frameBox.top + frameBox.height / 2);
          const ease = flight.playState === "finished" ? 1 : 0.22;
          shiftX += (wantX - shiftX) * ease; shiftY += (wantY - shiftY) * ease;
          node.style.translate = `${shiftX}px ${shiftY}px`;
          if (node.isConnected) frame = requestAnimationFrame(follow);
        };
        frame = requestAnimationFrame(follow);
        flight.onfinish = () => {
          // Keep the still in place until the video can paint its own first frame.
          const video = target.querySelector("video");
          if (!video || video.readyState >= 2) { land(); return; }
          video.addEventListener("loadeddata", land, { once: true });
          sheet.addEventListener("scroll", land, { once: true, passive: true });
          timer = setTimeout(land, 1500);
        };
      };
      launch();
    }
    return () => {
      cancelAnimationFrame(frame); clearTimeout(timer);
      for (const motion of running) motion.cancel();
      flyer?.remove();
    };
  }, [ref]);
}
