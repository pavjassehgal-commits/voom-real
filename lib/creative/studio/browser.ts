/** Plays and exports a production in a browser. Nothing is uploaded and nothing is charged. */
import { createRenderer, cutOut, trimmed, type DrawAssets, type Source } from "./draw.ts";
import { cutProblems, factsFrom, speaking, speechProblems, type Reviews } from "./footage.ts";
import { timeline, type Production } from "./language.ts";
import { place, type Facts, type Measure } from "./layout.ts";
import { audible, encodedWrong, fitToActs, listenTo, soundPlanProblems, type SoundFacts, type Span } from "./listen.ts";
import { compare, judge, type Movement } from "./movement.ts";
import { writeMp4, type Sample } from "./mp4.ts";
import { openPictures, type Pictures } from "./pictures.ts";
import { composeSound, fitToSpeech, RATE, soundProblems, spokenIn, subtitleWords, type ClipSound, type Track } from "./sound.ts";

export interface StudioFiles { product?: string; logo?: string; photos?: Record<string, string>; clips: Record<string, string>; fonts: DrawAssets["fonts"];
  /** What was found when each clip was checked. A clip without one can't be used. */
  reviews: Reviews; productShape?: Facts["product"] }
export interface Loaded { production: Production; notes: string[]; /** Why this film can't be made. Empty when it can. */ blocked: string[]; renderer: ReturnType<typeof createRenderer>; track: Track; clipSounds: ClipSound; show(target: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D, t: number, /** Clips kept at one moment of their own, to see what the film would look like if they had stopped. */ held?: Record<string, number>): Promise<void>; close(): void }

const canvas = (w: number, h: number) => new OffscreenCanvas(w, h);
async function picture(url: string): Promise<Source> { const answer = await fetch(url); if (!answer.ok) throw new Error("picture_unreadable"); return createImageBitmap(await answer.blob()); }

/** A clip's own sound in one channel, or null for a silent clip. */
async function soundOf(blob: Blob): Promise<Float32Array | null> {
  try { const heard = await new OfflineAudioContext(1, 1, RATE).decodeAudioData(await blob.arrayBuffer()), one = new Float32Array(heard.getChannelData(0)); if (heard.numberOfChannels > 1) { const two = heard.getChannelData(1); for (let i = 0; i < one.length; i += 1) one[i] = (one[i] + two[i]) / 2; } return one; } catch { return null; }
}
/** When someone is really speaking in each clip, measured from its sound. */
export async function hear(clips: Record<string, string>): Promise<{ heard: Record<string, { start: number; end: number }[]>; /** Where each clip has anything to hear at all. */ sound: Record<string, Span[]> }> {
  const sounds: ClipSound = {}; for (const [id, url] of Object.entries(clips)) { const answer = await fetch(url); if (!answer.ok) throw new Error("clip_unreadable"); const sound = await soundOf(await answer.blob()); if (sound) sounds[id] = sound; }
  return { heard: { ...Object.fromEntries(Object.keys(clips).map((id) => [id, []])), ...spokenIn(sounds) }, sound: Object.fromEntries(Object.keys(clips).map((id) => [id, audible(sounds[id] ?? null)])) };
}

export async function load(planned: Production, files: StudioFiles): Promise<Loaded> {
  await Promise.all(Object.values(files.fonts).flatMap((font) => [400, 800].map((weight) => document.fonts.load(`${weight} 40px ${font}`, "Aa").catch(() => []))));
  const clips: Record<string, HTMLVideoElement> = {}, clipSounds: ClipSound = {}, reels: Record<string, Pictures> = {}, made: string[] = [];
  await Promise.all(Object.entries(files.clips).map(async ([id, url]) => {
    const answer = await fetch(url); if (!answer.ok) throw new Error("clip_unreadable"); const blob = await answer.blob(), local = URL.createObjectURL(blob); made.push(local);
    const video = document.createElement("video"); video.muted = true; video.playsInline = true; video.preload = "auto"; video.src = local; clips[id] = video;
    await new Promise<void>((done, fail) => { video.onloadeddata = () => done(); video.onerror = () => fail(new Error("clip_unreadable")); });
    const sound = await soundOf(blob); if (sound) clipSounds[id] = sound;
    const reel = await openPictures(new Uint8Array(await blob.arrayBuffer())); if (reel && reel.width === video.videoWidth && reel.height === video.videoHeight) reels[id] = reel; else reel?.close();
  }));
  const [product, logo, photos] = await Promise.all([files.product ? picture(files.product) : undefined, files.logo ? picture(files.logo) : undefined, Promise.all(Object.entries(files.photos ?? {}).map(async ([id, url]) => [id, await picture(url)] as const)).then(Object.fromEntries)]);
  const spokenFit = fitToSpeech(planned, clipSounds), fitted = { ...spokenFit, production: fitToActs(spokenFit.production, files.reviews) }, pen = canvas(8, 8).getContext("2d")!;
  const measure: Measure = (text, face, weight) => { pen.font = `${weight} 200px ${face === "mono" ? files.fonts.plex_mono : files.fonts[planned.type[face]]}`; pen.letterSpacing = `${(face === "display" ? planned.type.tight : 0) * 200}px`; return pen.measureText(text).width / 200; };
  const placed = place(fitted.production, factsFrom(files.reviews, files.productShape), measure), { production } = placed, notes = [...placed.moved, ...fitted.notes];
  const words = subtitleWords(production, clipSounds), cut = product && production.scenes.some((scene) => scene.layers.some((item) => item.kind === "picture" && item.cutout)) ? cutOut(product, canvas) : null, own = cut && trimmed(cut, canvas);
  const renderer = createRenderer(production, { product, logo, photos, productCutout: (own as unknown as Source) ?? undefined, words, fonts: files.fonts, clip: (id) => (reels[id] ? reels[id] : clips[id] ? { source: clips[id], width: clips[id].videoWidth, height: clips[id].videoHeight } : null) }, canvas);
  const seek = (video: HTMLVideoElement, at: number) => new Promise<void>((done) => { const to = Math.min(Math.max(0, video.duration - 0.05), at); if (Math.abs(video.currentTime - to) < 0.004) return done(); video.onseeked = () => done(); video.currentTime = to; });
  const show = async (target: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D, t: number, held: Record<string, number> = {}) => {
    for (const { id, at: plays } of renderer.clipsAt(t)) {
      const at = held[id] ?? plays;
      const moment = (Math.floor(at * 24 + 0.001) + 0.5) / 24; if (!clips[id]) continue;
      // If a file can't be read in order after all, the video element still can play it.
      if (reels[id]) try { await reels[id].to(Math.min(Math.max(0, clips[id].duration - 0.05), moment)); continue; } catch { reels[id].close(); delete reels[id]; }
      await seek(clips[id], moment);
    }
    renderer.frame(target, t);
  };
  const sizes = Object.fromEntries(Object.entries(clips).map(([id, video]) => [id, { width: video.videoWidth, height: video.videoHeight, seconds: video.duration }]));
  const speechFaults = speechProblems(production, speaking(spokenIn(clipSounds), files.reviews, production.shots.filter((shot) => shot.maker !== "speaking").map((shot) => shot.id))).map((problem) => problem.text), cutFaults = cutProblems(production, files.reviews).filter((problem) => problem.kind !== "speech").map((problem) => problem.text);
  const track = composeSound(production, clipSounds, Object.entries(files.reviews).flatMap(([id, review]) => (review?.said.length ? [id] : [])));
  // What was measured just now in these very files counts, whatever was noted about them before.
  const measured = Object.fromEntries(Object.entries(files.reviews).map(([id, review]) => [id, review && files.clips[id] ? { ...review, sound: audible(clipSounds[id] ?? null) } : review]));
  const unkept = soundPlanProblems(production, measured, true);
  const blocked = [...new Set([...soundProblems(production, track), ...(unkept.length ? unkept : listenTo(production, track, track.parts).problems), ...cutFaults, ...speechFaults, ...placed.problems, ...materialProblems(production, sizes, { product, logo, photos, ...(own ? { cut: { width: own.width, height: own.height } } : {}) }), ...await emptyScenes(production, show, renderer.width, renderer.height)])];
  return {
    production, notes, blocked, renderer, clipSounds, track,
    // Clips are filmed at 24 pictures a second; asking for the middle of one never lands between two.
    show,
    close() { for (const reel of Object.values(reels)) reel.close(); for (const video of Object.values(clips)) { video.removeAttribute("src"); video.load(); } made.forEach((url) => URL.revokeObjectURL(url)); },
  };
}

/** Files that are missing, the wrong shape, cut off, or blown up until they turn soft. */
export function materialProblems(production: Production, clips: Record<string, { width: number; height: number; seconds: number }>, pictures: { product?: { width: number; height: number }; /** The product without its background. */ cut?: { width: number; height: number }; logo?: { width: number; height: number }; photos?: Record<string, { width: number; height: number }> }): string[] {
  const out: string[] = [], W = 1080;
  timeline(production).forEach(({ scene, start, end }, index) => scene.layers.forEach((item) => {
    const n = `Scene ${index + 1}`, most = Math.max(1, ...(item.keys ?? []).map((key) => key.scale ?? 1)) * Math.max(1, scene.camera?.from[2] ?? 1, scene.camera?.to[2] ?? 1);
    if (item.kind === "clip") {
      const clip = clips[item.clip]; if (!clip) { out.push(`${n}: the clip "${item.clip}" is missing.`); return; }
      if (item.from + Math.min(item.end ?? end - start, end - start) - item.start > clip.seconds + 0.08) out.push(`${n} runs past the end of "${item.clip}" and would freeze.`);
      if (!item.seen) return;
      if (Math.abs(clip.height / clip.width - 16 / 9) > 0.03) out.push(`${n}: "${item.clip}" isn't the shape it was checked in.`);
      const h = item.h ?? (item.w * 16) / 9; if (Math.max(((item.w / 100) * W) / clip.width, ((h / 100) * W) / clip.height) * item.zoom * most > 4) out.push(`${n}: "${item.clip}" is enlarged so far that it turns blurry.`);
    }
    if (item.kind === "picture") {
      const photo = item.asset === "product" ? (item.cutout ? pictures.cut : undefined) ?? pictures.product : item.asset === "logo" ? pictures.logo : pictures.photos?.[item.asset]; if (!photo) { out.push(`${n}: the ${item.asset} picture is missing.`); return; }
      const w = (item.w / 100) * W, h = item.h ? (item.h / 100) * W : (w * photo.height) / photo.width, whole = item.cutout || item.asset === "logo", scale = (whole ? Math.min(w / photo.width, h / photo.height) : Math.max(w / photo.width, h / photo.height) * item.zoom) * most;
      if (scale > 7) out.push(`${n}: the ${item.asset} picture is enlarged so far that it turns blurry.`);
    }
  }));
  return out;
}
/** Whether the footage really plays in a finished copy, measured on the copy itself. Null when the file can't be opened. */
export async function measureCopy(loaded: Loaded, film: Uint8Array): Promise<Movement[] | null> {
  const copy = await openPictures(film).catch(() => null); if (!copy) return null;
  const { production, renderer } = loaded, W = 108, H = 192, big = canvas(renderer.width, renderer.height).getContext("2d")!, small = canvas(W, H).getContext("2d", { willReadFrequently: true })!, out: Movement[] = [];
  const grey = (source: CanvasImageSource) => { small.imageSmoothingQuality = "high"; small.drawImage(source, 0, 0, W, H); const { data } = small.getImageData(0, 0, W, H), one = new Uint8Array(W * H); for (let i = 0; i < one.length; i += 1) one[i] = data[i * 4] * 0.3 + data[i * 4 + 1] * 0.59 + data[i * 4 + 2] * 0.11; return one; };
  try {
    for (const [index, { scene, start, end }] of timeline(production).entries()) {
      // The way in from the last scene is left out: two scenes are on screen then.
      for (const clip of new Set(scene.layers.flatMap((item) => (item.kind === "clip" && item.seen ? [item.clip] : [])))) {
        const item = scene.layers.find((layer) => layer.kind === "clip" && layer.seen && layer.clip === clip)!, from = Math.max(start + 0.45, start + item.start + 0.05), to = Math.min(end, start + (item.end ?? end - start)) - 0.05, at = [0, 0.3, 0.55, 0.8, 1].map((share) => Math.round((from + (to - from) * share) * 30) / 30);
        if (to - from < 0.3) { out.push({ scene: index + 1, clip, state: "unsure", part: 0, along: null }); continue; }
        const first = renderer.clipsAt(at[0]).find((one) => one.id === clip); if (!first) { out.push({ scene: index + 1, clip, state: "unsure", part: 0, along: null }); continue; }
        // Stopped pictures first, then playing ones, so each clip is read forwards.
        const held: Uint8Array[] = [], right: Uint8Array[] = [], seen: Uint8Array[] = []; for (const t of at.slice(1)) { await loaded.show(big, t, { [clip]: first.at }); held.push(grey(big.canvas)); }
        for (const t of at.slice(1)) { await loaded.show(big, t); right.push(grey(big.canvas)); } for (const t of at.slice(1)) { await copy.to(t + 0.01); seen.push(grey(copy.source)); }
        out.push({ scene: index + 1, clip, ...judge(right.map((picture, n) => compare(picture, held[n], seen[n]))) });
      }
    }
    return out;
  } finally { copy.close(); }
}
/** The sound of a finished file, unpacked and measured. `wrong` means the file isn't what was made, which is no fault of the film. */
export async function hearCopy(loaded: Loaded, film: Uint8Array): Promise<{ wrong: string | null; problems: string[]; facts: SoundFacts }> {
  const file = await new OfflineAudioContext(2, 1, RATE).decodeAudioData(film.slice().buffer).then((heard) => ({ left: heard.getChannelData(0), right: heard.getChannelData(Math.min(1, heard.numberOfChannels - 1)) }), () => null);
  const wrong = encodedWrong(loaded.track, file), { problems, facts } = listenTo(loaded.production, file ?? { left: new Float32Array(1), right: new Float32Array(1) }, loaded.track.parts); return { wrong, problems, facts };
}
/** Draws each scene and looks for one with nothing in it. */
async function emptyScenes(production: Production, show: (target: OffscreenCanvasRenderingContext2D, t: number) => Promise<void>, width: number, height: number): Promise<string[]> {
  const big = canvas(width, height).getContext("2d")!, small = canvas(54, 96).getContext("2d", { willReadFrequently: true })!, out: string[] = [];
  for (const [index, { start, end }] of timeline(production).entries()) {
    let spread = 0;
    for (const share of [0.5, 0.85]) { await show(big, start + (end - start) * share); small.drawImage(big.canvas, 0, 0, 54, 96); const { data } = small.getImageData(0, 0, 54, 96); for (let c = 0; c < 3; c += 1) { let low = 255, high = 0; for (let i = c; i < data.length; i += 4) { low = Math.min(low, data[i]); high = Math.max(high, data[i]); } spread = Math.max(spread, high - low); } }
    if (spread < 24) out.push(`Scene ${index + 1} is empty.`);
  }
  return out;
}

/** Sound that every social app accepts, or null where this browser can't make it. */
const AAC = { codec: "mp4a.40.2", sampleRate: RATE, numberOfChannels: 2, bitrate: 192_000 } as const;
export const canEncodeAac = async () => typeof AudioEncoder !== "undefined" && (await AudioEncoder.isConfigSupported(AAC).catch(() => ({ supported: false }))).supported === true;
/** Makes AAC another way, for a browser that has no encoder of its own. */
export type SoundMaker = (track: { left: Float32Array; right: Float32Array }, rate: number, bitrate: number) => Promise<{ asc: Uint8Array; samples: Sample[] }>;
export const canExport = () => typeof VideoEncoder !== "undefined" && typeof AudioEncoder !== "undefined";

export async function exportMp4(loaded: Loaded, { fps = 30, blur = 3, wide, anySound = false, makeSound, bitrate = 9_000_000, onProgress = () => {}, signal }: { fps?: number; blur?: number; /** Width of a smaller copy, for checking. */ wide?: number; /** Accept sound that only suits checking where AAC can't be made. */ anySound?: boolean; makeSound?: SoundMaker; bitrate?: number; onProgress?: (share: number) => void; signal?: AbortSignal } = {}): Promise<Uint8Array<ArrayBuffer>> {
  if (loaded.blocked.length) throw new Error("blocked");
  const own = makeSound ? await makeSound(loaded.track, RATE, AAC.bitrate) : null, aac = Boolean(own) || await canEncodeAac(); if (!aac && !anySound) throw new Error("no_aac");
  const { renderer, track } = loaded, { seconds } = renderer, full = { width: renderer.width, height: renderer.height }, width = wide ?? full.width, height = Math.round((full.height * width) / full.width / 2) * 2, video: Sample[] = [], audio: Sample[] = []; let avcC: Uint8Array | null = null, asc: Uint8Array | null = null, failed: unknown = null;
  const bytes = (value: AllowSharedBufferSource) => new Uint8Array(value instanceof ArrayBuffer ? value.slice(0) : new Uint8Array((value as ArrayBufferView).buffer as ArrayBuffer, (value as ArrayBufferView).byteOffset, (value as ArrayBufferView).byteLength).slice());
  const copy = (chunk: EncodedVideoChunk | EncodedAudioChunk) => { const data = new Uint8Array(chunk.byteLength); chunk.copyTo(data); return data; };
  const pictures = new VideoEncoder({ output(chunk, meta) { if (meta?.decoderConfig?.description) avcC = bytes(meta.decoderConfig.description); video.push({ data: copy(chunk), key: chunk.type === "key", ticks: 1000 }); }, error(reason) { failed = reason; } });
  const sounds = new AudioEncoder({ output(chunk, meta) { if (meta?.decoderConfig?.description) asc = bytes(meta.decoderConfig.description); audio.push({ data: copy(chunk), key: true, ticks: aac ? 1024 : 960 }); }, error(reason) { failed = reason; } });
  try {
    pictures.configure({ codec: "avc1.640028", width, height, framerate: fps, bitrate, avc: { format: "avc" }, latencyMode: "quality", bitrateMode: "variable" });
    if (!own) sounds.configure(aac ? AAC : { codec: "opus", sampleRate: RATE, numberOfChannels: 2, bitrate: 160_000 });
    if (!own) for (let at = 0; at < track.left.length; at += 4800) { const n = Math.min(4800, track.left.length - at), data = new Float32Array(n * 2); data.set(track.left.subarray(at, at + n)); data.set(track.right.subarray(at, at + n), n); const piece = new AudioData({ format: "f32-planar", sampleRate: RATE, numberOfFrames: n, numberOfChannels: 2, timestamp: Math.round((at / RATE) * 1e6), data }); sounds.encode(piece); piece.close(); }
    const stage = document.createElement("canvas"), layer = document.createElement("canvas"); stage.width = width; stage.height = height; layer.width = full.width; layer.height = full.height;
    const g = stage.getContext("2d")!, part = layer.getContext("2d")!, frames = Math.round(seconds * fps);
    for (let n = 0; n < frames; n += 1) {
      if (failed) throw failed; if (signal?.aborted) throw new Error("stopped");
      const t = n / fps, filmed = renderer.clipsAt(t).length > 0, slices = filmed ? 1 : blur;
      // Several moments inside one frame, blended, the way a shutter does it.
      for (let s = 0; s < slices; s += 1) { await loaded.show(part, Math.min(seconds - 0.001, t + (s / slices) * (0.5 / fps))); g.globalAlpha = 1 / (s + 1); g.drawImage(layer, 0, 0, width, height); }
      const frame = new VideoFrame(stage, { timestamp: Math.round((n / fps) * 1e6), duration: Math.round(1e6 / fps) }); pictures.encode(frame, { keyFrame: n % (fps * 2) === 0 }); frame.close();
      while (pictures.encodeQueueSize > 6) await new Promise((done) => setTimeout(done, 4));
      if (n % 5 === 0) { onProgress(n / frames); await new Promise((done) => setTimeout(done, 0)); }
    }
    await Promise.all([pictures.flush(), own ? null : sounds.flush()]); if (failed) throw failed; if (own) ({ asc } = own); if (!avcC || !asc) throw new Error("not_encoded");
    onProgress(1); return writeMp4({ width, height, fps, avcC, video, audio: { rate: RATE, asc, samples: own?.samples ?? audio, codec: aac ? "aac" : "opus" } });
  } finally { if (pictures.state !== "closed") pictures.close(); if (sounds.state !== "closed") sounds.close(); }
}
