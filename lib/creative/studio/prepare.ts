/**
 * Gets a phone clip ready on the owner's own device: upright, 1080 wide at most,
 * H.264. iPhones record in a format the server can't open, and files straight
 * from a phone are often too big to send. Nothing leaves the device until the
 * owner presses Add, and only the prepared copy is sent.
 */
import type { SoundMaker } from "./browser.ts";
import { writeMp4, type Sample } from "./mp4.ts";
import { openPictures, readMovie } from "./pictures.ts";
import { movieSeconds } from "./slow.ts";

const FPS = 30, RATE = 48_000, LONGEST = 20, MOST = 40 * 1024 * 1024;
/** The checker is sent the whole clip in one request, and refuses more than about 20 MB once it is written as text. */
const CHECKED = 13_500_000;
export class ClipProblem extends Error {}

export async function prepareClip(file: File, onProgress: (share: number) => void = () => {}, small?: { sound: SoundMaker }): Promise<{ bytes: Uint8Array<ArrayBuffer>; seconds: number }> {
  const url = URL.createObjectURL(file), video = document.createElement("video"); video.muted = true; video.playsInline = true; video.preload = "auto";
  try {
    await new Promise<void>((done, fail) => { video.onloadeddata = () => done(); video.onerror = () => fail(new ClipProblem("This device can't open that clip. Try another one.")); video.src = url; });
    const seconds = video.duration, w = video.videoWidth, h = video.videoHeight;
    if (!(seconds >= 1.5)) throw new ClipProblem("That clip is too short. Use one of 2 seconds or more."); if (seconds > LONGEST + 0.4) throw new ClipProblem(`That clip is ${Math.round(seconds)} seconds. Trim it to ${LONGEST} or less.`);
    if (h / w < 1.2) throw new ClipProblem("That clip is sideways. Films are upright, so use one filmed holding the phone upright."); if (w < 540 && !small) throw new ClipProblem("That clip is too small to look sharp. Use the original from your phone.");
    const raw = file.size <= MOST ? new Uint8Array(await file.arrayBuffer()) : null, movie = raw ? readMovie(raw) : null, length = raw ? movieSeconds(raw) : null;
    if (!small && raw && raw.length <= CHECKED && movie && length && Math.abs(h / w - 16 / 9) <= 0.03 && w <= 1100) return { bytes: raw, seconds: length };
    if (typeof VideoEncoder === "undefined") throw new ClipProblem("This browser can't prepare that clip. Update it, or use a computer with a recent browser.");

    const width = Math.min(small ? 540 : 1080, Math.floor(Math.min(w, (h * 9) / 16) / 2) * 2), height = Math.round((width * 16) / 9 / 2) * 2, scale = Math.max(width / w, height / h), frames = Math.floor(seconds * FPS), pictures: Sample[] = []; let avcC: Uint8Array | null = null, failed: unknown = null;
    const bytesOf = (value: AllowSharedBufferSource) => (value instanceof ArrayBuffer ? new Uint8Array(value.slice(0)) : new Uint8Array((value as ArrayBufferView).buffer as ArrayBuffer, (value as ArrayBufferView).byteOffset, (value as ArrayBufferView).byteLength).slice());
    const encoder = new VideoEncoder({ output(chunk, meta) { if (meta?.decoderConfig?.description) avcC = bytesOf(meta.decoderConfig.description); const data = new Uint8Array(chunk.byteLength); chunk.copyTo(data); pictures.push({ data, key: chunk.type === "key", ticks: 1000 }); }, error(reason) { failed = reason; } });
    const canvas = document.createElement("canvas"), g = canvas.getContext("2d")!; canvas.width = width; canvas.height = height;
    const reel = raw ? await openPictures(raw) : null, straight = reel && reel.width === w && reel.height === h ? reel : null; if (!straight) reel?.close();
    try {
      encoder.configure({ codec: "avc1.640028", width, height, framerate: FPS, bitrate: small ? 1_600_000 : Math.min(7_000_000, Math.floor((CHECKED * 7.2) / seconds) - 160_000), avc: { format: "avc" } });
      for (let n = 0; n < frames; n += 1) {
        if (failed) throw failed; const at = Math.min(seconds - 0.05, (n + 0.5) / FPS);
        if (straight) await straight.to(at); else await new Promise<void>((done) => { video.onseeked = () => done(); video.currentTime = at; });
        g.drawImage(straight ? straight.source : video, (width - w * scale) / 2, (height - h * scale) / 2, w * scale, h * scale);
        const frame = new VideoFrame(canvas, { timestamp: Math.round((n / FPS) * 1e6), duration: Math.round(1e6 / FPS) }); encoder.encode(frame, { keyFrame: n % (FPS * 2) === 0 }); frame.close();
        while (encoder.encodeQueueSize > 6) await new Promise((done) => setTimeout(done, 5)); if (n % 6 === 0) onProgress(n / frames);
      }
      await encoder.flush(); if (failed || !avcC) throw failed ?? new Error("not_encoded");
    } finally { straight?.close(); if (encoder.state !== "closed") encoder.close(); }
    const audio = await soundOf(raw ?? new Uint8Array(await file.arrayBuffer()), frames / FPS, small?.sound), bytes = writeMp4({ width, height, fps: FPS, avcC, video: pictures, ...(audio ? { audio } : {}) });
    if (bytes.length > CHECKED * 1.05) throw new ClipProblem("That clip is too big. Trim it a little."); onProgress(1); return { bytes, seconds: frames / FPS };
  } catch (reason) { if (reason instanceof ClipProblem) throw reason; throw new ClipProblem("That clip couldn't be prepared. Try another one."); }
  finally { video.removeAttribute("src"); video.load(); URL.revokeObjectURL(url); }
}

/** The clip's own sound, or nothing for a silent one or where this browser can't write it. */
async function soundOf(file: Uint8Array<ArrayBuffer>, seconds: number, make?: SoundMaker): Promise<NonNullable<Parameters<typeof writeMp4>[0]["audio"]> | null> {
  let heard: AudioBuffer; try { heard = await new OfflineAudioContext(2, 1, RATE).decodeAudioData(file.slice().buffer); } catch { return null; }
  if (make) { const left = heard.getChannelData(0), right = heard.getChannelData(heard.numberOfChannels > 1 ? 1 : 0), end = Math.round(seconds * RATE); return { rate: RATE, ...(await make({ left: left.subarray(0, end), right: right.subarray(0, end) }, RATE, 96_000)), codec: "aac" }; }
  if (typeof AudioEncoder === "undefined") throw new ClipProblem("This browser can't prepare the clip's sound. Update it, or use a computer with a recent browser.");
  const base = { sampleRate: RATE, numberOfChannels: 2 }, aac = (await AudioEncoder.isConfigSupported({ ...base, codec: "mp4a.40.2", bitrate: 160_000 }).catch(() => ({ supported: false }))).supported === true, samples: Sample[] = []; let asc: Uint8Array | null = null, failed: unknown = null;
  const encoder = new AudioEncoder({ output(chunk, meta) { const about = meta?.decoderConfig?.description; if (about) asc = about instanceof ArrayBuffer ? new Uint8Array(about.slice(0)) : new Uint8Array((about as ArrayBufferView).buffer as ArrayBuffer, (about as ArrayBufferView).byteOffset, (about as ArrayBufferView).byteLength).slice(); const data = new Uint8Array(chunk.byteLength); chunk.copyTo(data); samples.push({ data, key: true, ticks: aac ? 1024 : 960 }); }, error(reason) { failed = reason; } });
  encoder.configure({ ...base, codec: aac ? "mp4a.40.2" : "opus", bitrate: 160_000 });
  const left = heard.getChannelData(0), right = heard.getChannelData(heard.numberOfChannels > 1 ? 1 : 0), total = Math.min(left.length, Math.round(seconds * RATE));
  for (let at = 0; at < total; at += 4800) { const n = Math.min(4800, total - at), data = new Float32Array(n * 2); data.set(left.subarray(at, at + n)); data.set(right.subarray(at, at + n), n); const piece = new AudioData({ format: "f32-planar", ...base, numberOfFrames: n, timestamp: Math.round((at / RATE) * 1e6), data }); encoder.encode(piece); piece.close(); }
  await encoder.flush(); encoder.close(); if (failed || !asc) return null; return { rate: RATE, asc, samples, codec: aac ? "aac" : "opus" };
}
