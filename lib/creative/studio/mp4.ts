/** Packs encoded H.264 pictures and AAC sound into an MP4 that phones and social apps accept. Opus is only for checking a film: Instagram refuses it. */
export interface Sample { data: Uint8Array; key: boolean; ticks: number }
export interface Movie { width: number; height: number; fps: number; avcC: Uint8Array; video: Sample[]; audio?: { rate: number; asc: Uint8Array; samples: Sample[]; codec?: "aac" | "opus" } }

type Part = Uint8Array | number[] | string;
const join = (parts: Part[]): Uint8Array => { const list = parts.map((part) => (typeof part === "string" ? Uint8Array.from(part, (c) => c.charCodeAt(0)) : part instanceof Uint8Array ? part : Uint8Array.from(part))), out = new Uint8Array(list.reduce((n, part) => n + part.length, 0)); let at = 0; for (const part of list) { out.set(part, at); at += part.length; } return out; };
const u32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255], u16 = (n: number) => [(n >> 8) & 255, n & 255];
const box = (name: string, ...parts: Part[]) => { const body = join(parts); return join([u32(body.length + 8), name, body]); };
const list = (values: number[][]) => Uint8Array.from(values.flat());
const MATRIX = [65536, 0, 0, 0, 65536, 0, 0, 0, 0x40000000].flatMap(u32);

export function writeMp4(movie: Movie): Uint8Array<ArrayBuffer> {
  const SCALE = 1000, seconds = movie.video.reduce((n, item) => n + item.ticks, 0) / (movie.fps * 1000);
  const tracks = [{ id: 1, scale: movie.fps * 1000, samples: movie.video, kind: "vide" as const }, ...(movie.audio?.samples.length ? [{ id: 2, scale: movie.audio.rate, samples: movie.audio.samples, kind: "soun" as const }] : [])];
  // One-second chunks of each, side by side, so playback can start straight away.
  const cursor = tracks.map(() => ({ next: 0, ticks: 0 })), chunks = tracks.map(() => [] as { at: number; count: number }[]), order: Sample[] = []; let offset = 0;
  for (let until = 1; cursor.some((c, i) => c.next < tracks[i].samples.length); until += 1) tracks.forEach((track, i) => {
    const c = cursor[i], start = offset; let count = 0;
    while (c.next < track.samples.length && c.ticks < until * track.scale) { const sample = track.samples[c.next]; order.push(sample); offset += sample.data.length; c.ticks += sample.ticks; c.next += 1; count += 1; }
    if (count) chunks[i].push({ at: start, count });
  });
  const ftyp = box("ftyp", "isom", u32(512), "isomiso2avc1mp41");
  const header = (base: number) => box("moov",
    box("mvhd", u32(0), u32(0), u32(0), u32(SCALE), u32(Math.round(seconds * SCALE)), u32(65536), u16(256), u16(0), u32(0), u32(0), MATRIX, new Uint8Array(24), u32(tracks.length + 1)),
    ...tracks.map((track, i) => {
      const long = track.samples.reduce((n, item) => n + item.ticks, 0), video = track.kind === "vide", runs: number[][] = [];
      for (const item of track.samples) { const before = runs.at(-1); if (before && before[1] === item.ticks) before[0] += 1; else runs.push([1, item.ticks]); }
      return box("trak",
        box("tkhd", u32(3), u32(0), u32(0), u32(track.id), u32(0), u32(Math.round((long / track.scale) * SCALE)), u32(0), u32(0), u16(0), u16(video ? 0 : 1), u16(video ? 0 : 256), u16(0), MATRIX, u32(video ? movie.width * 65536 : 0), u32(video ? movie.height * 65536 : 0)),
        box("mdia", box("mdhd", u32(0), u32(0), u32(0), u32(track.scale), u32(long), u16(0x55c4), u16(0)), box("hdlr", u32(0), u32(0), track.kind, new Uint8Array(12), `${video ? "Video" : "Sound"}\0`),
          box("minf", video ? box("vmhd", u32(1), new Uint8Array(8)) : box("smhd", u32(0), u32(0)), box("dinf", box("dref", u32(0), u32(1), box("url ", u32(1)))),
            box("stbl", box("stsd", u32(0), u32(1), video ? videoEntry(movie) : soundEntry(movie.audio!)), box("stts", u32(0), u32(runs.length), list(runs.map(([n, d]) => [...u32(n), ...u32(d)]))),
              ...(video ? [box("stss", u32(0), u32(track.samples.filter((item) => item.key).length), list(track.samples.flatMap((item, n) => (item.key ? [u32(n + 1)] : []))))] : []),
              box("stsc", u32(0), u32(chunks[i].length), list(chunks[i].map((chunk, n) => [...u32(n + 1), ...u32(chunk.count), ...u32(1)]))), box("stsz", u32(0), u32(0), u32(track.samples.length), list(track.samples.map((item) => u32(item.data.length)))),
              box("stco", u32(0), u32(chunks[i].length), list(chunks[i].map((chunk) => u32(base + chunk.at))))))));
    }));
  const base = ftyp.length + header(0).length + 8;
  return join([ftyp, header(base), u32(offset + 8), "mdat", ...order.map((item) => item.data)]) as Uint8Array<ArrayBuffer>;
}
function videoEntry({ width, height, avcC }: Movie) {
  return box("avc1", new Uint8Array(6), u16(1), new Uint8Array(16), u16(width), u16(height), u32(0x480000), u32(0x480000), u32(0), u16(1), new Uint8Array(32), u16(24), u16(0xffff), box("avcC", avcC), box("colr", "nclx", u16(1), u16(1), u16(1), [0]));
}
function soundEntry({ rate, asc, codec }: NonNullable<Movie["audio"]>) {
  // The encoder describes itself in the order Ogg uses; a movie file wants the same numbers the other way round.
  if (codec === "opus") return box("Opus", new Uint8Array(6), u16(1), new Uint8Array(8), u16(2), u16(16), u32(0), u32(rate * 65536), box("dOps", [0, 2, asc[11] ?? 1, asc[10] ?? 56], u32(rate), u16(0), [0]));
  const tag = (id: number, body: Uint8Array) => join([[id, body.length], body]), config = tag(4, join([[0x40, 0x15, 0, 0, 0], u32(192_000), u32(192_000), tag(5, asc)]));
  return box("mp4a", new Uint8Array(6), u16(1), new Uint8Array(8), u16(2), u16(16), u32(0), u32(rate * 65536), box("esds", u32(0), tag(3, join([u16(1), [0], config, tag(6, Uint8Array.from([2]))]))));
}
