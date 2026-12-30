/**
 * A silent slow-motion copy of a clip, for the checker only. Video models look
 * at about one frame a second, and a cap can lose its handle for a third of one.
 * Only the clip's own clock is changed; every picture stays as it was filmed.
 */
export const SLOW = 6;
/** How long a finished film is, read from the file itself. */
export function movieSeconds(film: Uint8Array): number | null {
  const view = new DataView(film.buffer, film.byteOffset, film.byteLength), is = (at: number, name: string) => [...name].every((c, i) => film[at + 4 + i] === c.charCodeAt(0));
  for (let at = 0; at + 8 <= film.length;) { const long = view.getUint32(at); if (long < 8 || at + long > film.length) return null; if (is(at, "moov") && at + 48 <= film.length && is(at + 8, "mvhd") && film[at + 16] === 0) { const scale = view.getUint32(at + 28); return scale ? view.getUint32(at + 32) / scale : null; } at += long; }
  return null;
}
export function slowPictures(clip: Uint8Array, times = SLOW): Uint8Array | null {
  const out = clip.slice(), view = new DataView(out.buffer, out.byteOffset, out.byteLength), name = (at: number) => String.fromCharCode(...out.subarray(at + 4, at + 8));
  const inside = (from: number, to: number) => { const found: { name: string; at: number; end: number }[] = []; for (let at = from; at + 8 <= to;) { const long = view.getUint32(at); if (long < 8 || at + long > to) break; found.push({ name: name(at), at, end: at + long }); at += long; } return found; };
  const longer = (at: number) => view.setUint32(at, view.getUint32(at) * times), moov = inside(0, out.length).find((box) => box.name === "moov"); if (!moov) return null;
  let slowed = 0;
  for (const box of inside(moov.at + 8, moov.end)) {
    if (box.name === "mvhd") { if (out[box.at + 8] !== 0) return null; longer(box.at + 24); }
    if (box.name !== "trak") continue;
    const parts = inside(box.at + 8, box.end), mdia = parts.find((part) => part.name === "mdia"), deep = mdia ? inside(mdia.at + 8, mdia.end) : [], hdlr = deep.find((part) => part.name === "hdlr"), mdhd = deep.find((part) => part.name === "mdhd"), tkhd = parts.find((part) => part.name === "tkhd");
    if (!hdlr || !mdhd || !tkhd) return null;
    if (String.fromCharCode(...out.subarray(hdlr.at + 16, hdlr.at + 20)) !== "vide") { out.set([0x66, 0x72, 0x65, 0x65], box.at + 4); continue; }
    const scale = view.getUint32(mdhd.at + 20); if (out[mdhd.at + 8] !== 0 || out[tkhd.at + 8] !== 0 || scale % times) return null;
    view.setUint32(mdhd.at + 20, scale / times); longer(tkhd.at + 28); slowed += 1;
    for (const edts of parts.filter((part) => part.name === "edts")) for (const elst of inside(edts.at + 8, edts.end)) { if (out[elst.at + 8] !== 0) return null; for (let n = 0; n < view.getUint32(elst.at + 12); n += 1) longer(elst.at + 16 + n * 12); }
  }
  return slowed === 1 ? out : null;
}
