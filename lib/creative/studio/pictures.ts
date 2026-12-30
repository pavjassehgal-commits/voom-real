/**
 * Reads a clip's pictures in order. Asking a video element for one moment makes
 * it start again from the last whole picture each time, which on a small server
 * takes longer than drawing the film. This keeps going from where it was.
 */
interface Piece { at: number; size: number; /** Microseconds, when it is shown. */ time: number; key: boolean }
export interface Movie { codec: string; avcC: Uint8Array; width: number; height: number; /** How far a phone turned it, clockwise. */ turn: 0 | 90 | 180 | 270; pieces: Piece[] }

/** Where each picture is in an MP4 file. Null for anything but plain H.264. */
export function readMovie(file: Uint8Array): Movie | null {
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength), name = (at: number) => String.fromCharCode(...file.subarray(at, at + 4)), u32 = (at: number) => view.getUint32(at);
  type Box = { name: string; at: number; end: number };
  const inside = (from: number, to: number) => { const found: Box[] = []; for (let at = from; at + 8 <= to;) { let long = u32(at), head = 8; if (long === 1 && at + 16 <= to) { long = Number(view.getBigUint64(at + 8)); head = 16; } else if (long === 0) long = to - at; if (long < head || at + long > to) break; found.push({ name: name(at + 4), at: at + head, end: at + long }); at += long; } return found; };
  const pick = (box: Box | undefined, ...path: string[]) => path.reduce<Box | undefined>((now, next) => now && inside(now.at, now.end).find((item) => item.name === next), box);
  try {
    const moov = inside(0, file.length).find((box) => box.name === "moov"), tracks = moov ? inside(moov.at, moov.end).filter((box) => box.name === "trak") : [];
    const track = tracks.find((box) => { const hdlr = pick(box, "mdia", "hdlr"); return hdlr && name(hdlr.at + 8) === "vide"; }), stbl = pick(track, "mdia", "minf", "stbl"), mdhd = pick(track, "mdia", "mdhd"), tkhd = pick(track, "tkhd"); if (!track || !stbl || !mdhd || !tkhd || !moov) return null;
    const table = (key: string) => pick(stbl, key), stsd = table("stsd")!, entry = inside(stsd.at + 8, stsd.end)[0]; if (!entry || !/^avc[13]$/.test(entry.name)) return null;
    const avc = inside(entry.at + 78, entry.end).find((box) => box.name === "avcC"); if (!avc) return null;
    const avcC = file.slice(avc.at, avc.end), codec = `avc1.${[...avcC.subarray(1, 4)].map((byte) => byte.toString(16).padStart(2, "0")).join("")}`, scale = u32(mdhd.at + (file[mdhd.at] === 1 ? 20 : 12)), matrix = tkhd.at + (file[tkhd.at] === 1 ? 52 : 40), [a, b, , c, d] = [0, 1, 2, 3, 4].map((n) => Math.sign(view.getInt32(matrix + n * 4)));
    const turn = a === 1 && d === 1 ? 0 : b === 1 && c === -1 ? 90 : a === -1 && d === -1 ? 180 : b === -1 && c === 1 ? 270 : null; if (turn === null) return null;
    const stsz = table("stsz")!, same = u32(stsz.at + 4), count = u32(stsz.at + 8), runs = (box: Box | undefined, signed = false) => (box ? Array.from({ length: u32(box.at + 4) }, (_, n) => [u32(box.at + 8 + n * 8), signed ? view.getInt32(box.at + 12 + n * 8) : u32(box.at + 12 + n * 8)]) : []);
    const spread = (list: number[][]) => list.flatMap(([times, value]) => Array<number>(times).fill(value)), long = spread(runs(table("stts"))), late = spread(runs(table("ctts"), true));
    const wide = table("co64"), chunkBox = wide ?? table("stco")!, chunks = Array.from({ length: u32(chunkBox.at + 4) }, (_, n) => (wide ? Number(view.getBigUint64(chunkBox.at + 8 + n * 8)) : u32(chunkBox.at + 8 + n * 4))), stsc = table("stsc")!, groups = Array.from({ length: u32(stsc.at + 4) }, (_, n) => [u32(stsc.at + 8 + n * 12), u32(stsc.at + 12 + n * 12)]);
    const stss = table("stss"), keys = stss ? new Set(Array.from({ length: u32(stss.at + 4) }, (_, n) => u32(stss.at + 8 + n * 4) - 1)) : null;
    // A file can say playback starts a little way in; a pause before the start isn't supported.
    const elst = pick(track, "edts", "elst"); let skip = 0; if (elst) { const v1 = file[elst.at] === 1, edits = u32(elst.at + 4), start = v1 ? Number(view.getBigInt64(elst.at + 16)) : view.getInt32(elst.at + 12); if (edits !== 1 || start < 0) return null; skip = start; }
    const pieces: Piece[] = []; let n = 0, clock = 0;
    for (let chunk = 0, group = 0; chunk < chunks.length && n < count; chunk += 1) { while (group + 1 < groups.length && groups[group + 1][0] <= chunk + 1) group += 1; let at = chunks[chunk]; for (let k = 0; k < groups[group][1] && n < count; k += 1, n += 1) { const size = same || u32(stsz.at + 12 + n * 4); if (at + size > file.length) return null; pieces.push({ at, size, time: Math.round(((clock + (late[n] ?? 0) - skip) / scale) * 1e6), key: keys ? keys.has(n) : true }); at += size; clock += long[n] ?? 0; } }
    if (!pieces.length || pieces.length !== count || !pieces[0].key) return null;
    return { codec, avcC, width: view.getUint16(entry.at + 24), height: view.getUint16(entry.at + 26), turn, pieces };
  } catch { return null; }
}

export interface Pictures { width: number; height: number; /** Gets the picture on screen at this second ready in `source`. */ to(seconds: number): Promise<void>; readonly source: CanvasImageSource; close(): void }
export async function openPictures(file: Uint8Array): Promise<Pictures | null> {
  const movie = typeof VideoDecoder === "undefined" ? null : readMovie(file); if (!movie) return null;
  const setup = { codec: movie.codec, codedWidth: movie.width, codedHeight: movie.height, description: movie.avcC }; if (!(await VideoDecoder.isConfigSupported(setup).catch(() => ({ supported: false }))).supported) return null;
  const { pieces, turn } = movie, times = pieces.map((piece) => piece.time).sort((a, b) => a - b), sideways = turn === 90 || turn === 270, width = sideways ? movie.height : movie.width, height = sideways ? movie.width : movie.height;
  let ready: VideoFrame[] = [], next = 0, failed: unknown = null, wake: (() => void) | null = null, turned: OffscreenCanvas | null = null, shown: VideoFrame | null = null;
  const decoder = new VideoDecoder({ output(frame) { ready.push(frame); wake?.(); }, error(reason) { failed = reason; wake?.(); } });
  const restart = (from: number) => { ready.forEach((frame) => frame.close()); ready = []; decoder.reset(); decoder.configure(setup); next = from; };
  const startFor = (time: number) => { let from = 0; pieces.forEach((piece, n) => { if (piece.key && piece.time <= time) from = n; }); return from; };
  restart(0);
  return {
    width, height, get source() { return (turn ? turned : ready[0]) as CanvasImageSource; },
    async to(seconds) {
      let want = times[0]; for (const time of times) { if (time <= seconds * 1e6 + 1) want = time; else break; }
      const from = startFor(want); if ((ready[0] && ready[0].timestamp > want) || (!ready[0] && next > from + 1) || from > next) restart(from);
      while (!ready.length || ready.at(-1)!.timestamp < want) {
        if (failed) throw new Error("clip_unreadable");
        const before = ready.length, arrived = new Promise<void>((done) => { wake = done; });
        if (next < pieces.length) { const piece = pieces[next]; decoder.decode(new EncodedVideoChunk({ type: piece.key ? "key" : "delta", timestamp: piece.time, data: file.subarray(piece.at, piece.at + piece.size) })); next += 1; if (decoder.decodeQueueSize > 3) await Promise.race([arrived, new Promise((done) => setTimeout(done, 50))]); else await Promise.resolve(); }
        else { await decoder.flush(); if (ready.length === before && (!ready.length || ready.at(-1)!.timestamp < want)) { if (ready.length) break; throw new Error("clip_unreadable"); } }
        while (ready.length > 1 && ready[1].timestamp <= want) ready.shift()!.close();
      }
      while (ready.length > 1 && ready[1].timestamp <= want) ready.shift()!.close();
      if (turn && shown !== ready[0]) { turned ??= new OffscreenCanvas(width, height); const g = turned.getContext("2d")!; g.setTransform(1, 0, 0, 1, width / 2, height / 2); g.rotate((turn * Math.PI) / 180); g.drawImage(ready[0], -movie.width / 2, -movie.height / 2, movie.width, movie.height); }
      shown = ready[0];
    },
    close() { ready.forEach((frame) => frame.close()); ready = []; if (decoder.state !== "closed") decoder.close(); },
  };
}
