/**
 * Makes AAC sound where the browser can't. Only the server's sealed renderer
 * loads this; nothing on a customer's page imports it. The encoder is FFmpeg's,
 * packaged by Mediabunny. It hands back sound in the form writeMp4 packs.
 */
import { registerAacEncoder } from "@mediabunny/aac-encoder";
import { AudioSample, AudioSampleSource, Mp4OutputFormat, NullTarget, Output } from "mediabunny";
import type { SoundMaker } from "./browser.ts";

/**
 * CD precision. The packaged encoder never returns when a sound fades to almost,
 * but not exactly, nothing (below about -120 dB). Nobody can hear the difference.
 */
const round = (part: Float32Array) => part.map((value) => Math.round(Math.max(-1, Math.min(1, value)) * 32767) / 32768);
const LONGEST_MS = 60_000;

let registered = false;
/** Normally takes well under a second. A stuck encoder must fail the film, which gives the credits back, and not hold the server. */
export const makeAac: SoundMaker = (track, rate, bitrate) => {
  let timer: ReturnType<typeof setTimeout>; const late = new Promise<never>((_, fail) => { timer = setTimeout(() => fail(new Error("sound_stuck")), LONGEST_MS); });
  return Promise.race([encode(track, rate, bitrate), late]).finally(() => clearTimeout(timer));
};
const encode: SoundMaker = async ({ left, right }, rate, bitrate) => {
  if (!registered) { registerAacEncoder(); registered = true; }
  const samples: { data: Uint8Array; key: boolean; ticks: number }[] = []; let asc: Uint8Array | null = null;
  const source = new AudioSampleSource({ codec: "aac", bitrate, onEncodedPacket(packet, meta) {
    const about = meta?.decoderConfig?.description; if (about) asc = about instanceof ArrayBuffer ? new Uint8Array(about.slice(0)) : new Uint8Array((about as ArrayBufferView).buffer as ArrayBuffer, (about as ArrayBufferView).byteOffset, (about as ArrayBufferView).byteLength).slice();
    samples.push({ data: packet.data.slice(), key: true, ticks: 1024 });
  } });
  const output = new Output({ format: new Mp4OutputFormat(), target: new NullTarget() }); output.addAudioTrack(source); await output.start();
  for (let at = 0; at < left.length; at += 4800) {
    const n = Math.min(4800, left.length - at), data = new Float32Array(n * 2); data.set(round(left.subarray(at, at + n))); data.set(round(right.subarray(at, at + n)), n);
    const piece = new AudioSample({ format: "f32-planar", sampleRate: rate, numberOfChannels: 2, timestamp: at / rate, data }); await source.add(piece); piece.close();
  }
  await output.finalize(); if (!asc || !samples.length) throw new Error("not_encoded"); return { asc, samples };
};
