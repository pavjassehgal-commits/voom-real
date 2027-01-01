import "server-only";
/**
 * Makes films on the server, with no browser tab open.
 *
 * It runs the same engine a page runs, inside the headless Chromium the app
 * already ships. That page is sealed: it can load the engine, the typefaces and
 * the files handed to it here, and every other request is refused. Customer
 * files reach it as bytes, never as links.
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { Page } from "puppeteer-core";
import { resolveBrowser } from "@/lib/brand/website-screenshot";
import type { StudioFiles } from "./browser.ts";
import type { Production } from "./language.ts";
import type { SoundFacts, Span } from "./listen.ts";
import type { Movement } from "./movement.ts";

const HOME = "https://film.voom.invalid/", FACES = { bricolage: "Bricolage_Grotesque", dm_sans: "DM_Sans", public_sans: "Public_Sans", plex_mono: "IBM_Plex_Mono" } as const;
export interface FilmFiles { product?: Uint8Array; logo?: Uint8Array; photos?: Record<string, Uint8Array>; clips: Record<string, Uint8Array>; reviews: StudioFiles["reviews"]; productShape?: StudioFiles["productShape"] }
export type FilmSound = "aac" | "opus";
export type Rendered = { ok: true; film: Uint8Array; sound: FilmSound; notes: string[]; seconds: number; /** Measured on this very film. Only for the copy that is checked. */ movement?: Movement[]; /** What was heard in this very file. */ heard?: SoundFacts } | { ok: false; blocked: string[] };
export interface FilmRenderer {
  /** When someone is speaking in each clip, and the real shape of each clip. */
  hear(clips: Record<string, Uint8Array>): Promise<Record<string, { heard: { start: number; end: number }[]; /** Where there is anything to hear. */ sound?: Span[]; width: number; height: number; seconds: number }>>;
  render(production: Production, files: FilmFiles, size: "review" | "full", /** Accept sound social apps refuse. Only for a test film nobody can publish. */ anySound?: boolean): Promise<Rendered>;
  /** Whether the footage plays in a copy that was made earlier. */
  measure(production: Production, files: FilmFiles, film: Uint8Array): Promise<Movement[] | null>;
  /** Whether this server can make sound that social apps accept. */
  makesAac(): Promise<boolean>;
  /** A small copy of one of the owner's clips, with its sound, for the checker to watch. */
  small(clip: Uint8Array): Promise<Uint8Array>;
}
const SIZES = { review: { wide: 540, bitrate: 1_600_000, blur: 1, anySound: true }, full: { bitrate: 8_000_000, blur: 2 } } as const;

let engine: Promise<Record<string, string>> | null = null;
/**
 * The packaged browser imitates a graphics card in software by default. With one
 * processor and no card that made a film take 15 times longer than plain drawing.
 */
const plain = (args: readonly string[]) => [...args.filter((arg) => !/angle|--use-gl|swiftshader|gpu|--single-process|--disable-web-security/.test(arg)), "--disable-gpu"];
const loadEngine = () => (engine ??= readFile(path.join(process.cwd(), ".studio-engine/engine.json"), "utf8").then((text) => JSON.parse(text) as Record<string, string>));

/** The browser is sent at most this much at once: a larger answer never arrives, and a phone clip is often larger. */
const PIECE = 4 * 1024 * 1024;
const IN_PIECES = `{ const whole = window.fetch.bind(window); window.fetch = async (url, options) => {
  if (typeof url !== "string" || !url.startsWith("/file/")) return whole(url, options);
  const parts = []; let type = ""; for (let n = 0, of = 1; n < of; n += 1) { const part = await whole(url + "?piece=" + n); if (!part.ok) return part; of = Number(part.headers.get("x-pieces")); type = part.headers.get("content-type"); parts.push(await part.blob()); }
  return new Response(new Blob(parts, { type }), { headers: { "Content-Type": type } });
}; }`;

/** What a file is, from its first bytes. Only these are ever put on the page. */
function typeOf(bytes: Uint8Array): string { return bytes[0] === 0xff && bytes[1] === 0xd8 ? "image/jpeg" : bytes[0] === 0x89 ? "image/png" : bytes[0] === 0x52 && bytes[8] === 0x57 ? "image/webp" : "video/mp4"; }

/** One browser at a time on a server. Several films drawn at once can take the whole server down, and every film on it then waits a quarter of an hour. */
export function oneAtATime() {
  let last: Promise<unknown> = Promise.resolve();
  return <T>(work: () => Promise<T>): Promise<T> => { const mine = last.then(work); last = mine.catch(() => null); return mine; };
}
const inTurn = oneAtATime();
const sealed = <T>(files: Record<string, Uint8Array>, work: (page: Page) => Promise<T>): Promise<T> => inTurn(() => openSealed(files, work));
async function openSealed<T>(files: Record<string, Uint8Array>, work: (page: Page) => Promise<T>): Promise<T> {
  const modules = await loadEngine(), { executablePath, args } = await resolveBrowser(), puppeteer = (await import("puppeteer-core")).default;
  const browser = await puppeteer.launch({ executablePath, args: [...plain(args), "--autoplay-policy=no-user-gesture-required", "--mute-audio"], headless: true, timeout: 60_000, protocolTimeout: 780_000 });
  try {
    const page = await browser.newPage(); await page.setRequestInterception(true);
    page.on("request", (request) => { void (async () => {
      const [url, piece] = request.url().split("?piece="), name = url.startsWith(HOME) ? decodeURIComponent(url.slice(HOME.length)) : null, face = name?.match(/^font\/([A-Za-z_]+)$/)?.[1], part = name?.match(/^engine\/([a-z0-9]+\.js)$/)?.[1], file = name?.startsWith("file/") ? files[name.slice(5)] : undefined;
      if (name === "") return request.respond({ status: 200, contentType: "text/html", body: `<style>${Object.values(FACES).map((font) => `@font-face{font-family:${font};src:url(/font/${font});font-weight:100 1000}`).join("")}</style>` });
      if (part && modules[part]) return request.respond({ status: 200, contentType: "text/javascript", body: modules[part] });
      if (face && (Object.values(FACES) as string[]).includes(face)) return request.respond({ status: 200, contentType: "font/woff2", body: await readFile(path.join(process.cwd(), "lib/creative/studio/fonts", `${face}.woff2`)) });
      if (file && piece !== undefined) { const from = Number(piece) * PIECE; return request.respond({ status: 200, headers: { "x-pieces": String(Math.max(1, Math.ceil(file.length / PIECE))) }, contentType: typeOf(file), body: Buffer.from(file.buffer, file.byteOffset + from, Math.min(PIECE, file.length - from)) }); }
      if (file) return request.respond({ status: 200, contentType: typeOf(file), body: Buffer.from(file.buffer, file.byteOffset, file.byteLength) });
      return request.abort("blockedbyclient");
    })().catch(() => request.abort("failed").catch(() => null)); });
    await page.goto(HOME, { waitUntil: "load" }); await page.evaluate(IN_PIECES);
    return await work(page);
  } finally { await browser.close().catch(() => null); }
}

/** The browser's own AAC, or else the packaged encoder. The server's browser has none of its own. */
const SOUND = (packaged: boolean) => `${packaged ? "" : 'await studio.canEncodeAac() ? undefined : '}(await import("/engine/aac.js")).makeAac`;

/** `packaged` uses the packaged encoder even where the browser has its own, so a test on any computer tests what the server does. */
const laidOut = (files: FilmFiles) => ({
  bytes: { ...(files.product ? { product: files.product } : {}), ...(files.logo ? { logo: files.logo } : {}), ...Object.fromEntries(Object.entries(files.photos ?? {}).map(([id, value]) => [`photo/${id}`, value])), ...Object.fromEntries(Object.entries(files.clips).map(([id, value]) => [`clip/${id}`, value])) } as Record<string, Uint8Array>,
  links: { ...(files.product ? { product: "/file/product" } : {}), ...(files.logo ? { logo: "/file/logo" } : {}), photos: Object.fromEntries(Object.keys(files.photos ?? {}).map((id) => [id, `/file/photo/${id}`])), clips: Object.fromEntries(Object.keys(files.clips).map((id) => [id, `/file/clip/${id}`])), fonts: FACES, reviews: files.reviews, productShape: files.productShape },
});
export const rendererWith = ({ packaged = false } = {}): FilmRenderer => ({
  measure: (production, files, film) => { const { bytes, links } = laidOut(files); return sealed({ ...bytes, film }, (page) => page.evaluate(`(async (production, files) => {
    const studio = await import("/engine/browser.js"), loaded = await studio.load(production, files);
    try { return await studio.measureCopy(loaded, new Uint8Array(await (await fetch("/file/film")).arrayBuffer())); } finally { loaded.close(); }
  })(${JSON.stringify(production)}, ${JSON.stringify(links)})`)) as Promise<Movement[] | null>; },
  hear: (clips) => sealed(Object.fromEntries(Object.entries(clips).map(([id, bytes]) => [`clip/${id}`, bytes])), (page) => page.evaluate(`(async (ids) => {
    const studio = await import("/engine/browser.js"), heard = await studio.hear(Object.fromEntries(ids.map((id) => [id, "/file/clip/" + id]))), out = {};
    for (const id of ids) { const video = document.createElement("video"); video.muted = true; video.src = URL.createObjectURL(await (await fetch("/file/clip/" + id)).blob()); await new Promise((done, fail) => { video.onloadeddata = done; video.onerror = () => fail(new Error("clip_unreadable")); }); out[id] = { heard: heard.heard[id], sound: heard.sound[id], width: video.videoWidth, height: video.videoHeight, seconds: video.duration }; }
    return out;
  })(${JSON.stringify(Object.keys(clips))})`)) as ReturnType<FilmRenderer["hear"]>,
  small: async (clip) => new Uint8Array(Buffer.from(await sealed({ "clip/own": clip }, (page) => page.evaluate(`(async () => {
    const { prepareClip } = await import("/engine/prepare.js"), { makeAac } = await import("/engine/aac.js"), blob = await (await fetch("/file/clip/own")).blob(), { bytes } = await prepareClip(new File([blob], "clip.mp4", { type: "video/mp4" }), undefined, { sound: makeAac });
    return await new Promise((done) => { const reader = new FileReader(); reader.onload = () => done(String(reader.result).split(",")[1]); reader.readAsDataURL(new Blob([bytes])); });
  })()`)) as string, "base64")),
  makesAac: () => sealed({}, (page) => page.evaluate(`(async () => { const studio = await import("/engine/browser.js"), make = ${SOUND(packaged)}; if (!make) return true; const quiet = new Float32Array(4800); return (await make({ left: quiet, right: quiet }, 48000, 192000)).samples.length > 0; })().catch(() => false)`)) as Promise<boolean>,
  render: (production, files, size, anySound = false) => {
    const { bytes, links } = laidOut(files);
    return sealed(bytes, async (page): Promise<Rendered> => {
      const made = await page.evaluate(`(async (production, files, options) => {
        const studio = await import("/engine/browser.js"), loaded = await studio.load(production, files);
        try {
          if (loaded.blocked.length) return { blocked: loaded.blocked };
          const makeSound = ${SOUND(packaged)}; window.film = await studio.exportMp4(loaded, { ...options, makeSound }); window.aac = Boolean(makeSound) || await studio.canEncodeAac();
          // The file itself is unpacked and listened to. A file that lost its sound is our fault, so it is made again and never handed on.
          const sounds = await studio.hearCopy(loaded, window.film); if (sounds.wrong) return { broken: sounds.wrong }; if (sounds.problems.length) return { blocked: sounds.problems };
          return { heard: sounds.facts, size: window.film.length, sound: window.aac ? "aac" : "opus", notes: loaded.notes, seconds: loaded.renderer.seconds, movement: options.measured ? await studio.measureCopy(loaded, window.film) : undefined };
        } finally { loaded.close(); }
      })(${JSON.stringify(production)}, ${JSON.stringify(links)}, ${JSON.stringify({ ...SIZES[size], measured: size === "review", ...(anySound ? { anySound } : {}) })})`) as { blocked: string[] } | { broken: string } | { heard: SoundFacts; size: number; sound: FilmSound; notes: string[]; seconds: number; movement?: Movement[] | null };
      if ("broken" in made) { console.error("[studio] a finished file lost its sound", { why: made.broken }); throw new Error("sound_not_encoded"); }
      if ("blocked" in made) return { ok: false, blocked: made.blocked };
      const film = new Uint8Array(made.size), STEP = 3_000_000;
      for (let at = 0; at < made.size; at += STEP) film.set(Buffer.from(await page.evaluate(`(() => { const part = window.film.subarray(${at}, ${at + STEP}); let text = ""; for (let i = 0; i < part.length; i += 8192) text += String.fromCharCode(...part.subarray(i, i + 8192)); return btoa(text); })()`) as string, "base64"), at);
      return { ok: true, film, sound: made.sound, notes: made.notes, seconds: made.seconds, heard: made.heard, ...(made.movement ? { movement: made.movement } : {}) };
    });
  },
});

export const serverRenderer = rendererWith();
