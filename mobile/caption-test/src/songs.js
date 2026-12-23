// Songs whose words and word times are already known. A song file is made once
// (make-song.mjs), picked once, and then kept in this browser only.
import { RATE, findInSong } from "./match.js";

const store = (mode, run) =>
  new Promise((ok, no) => {
    const open = indexedDB.open("caption-songs", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("songs", { keyPath: "title" });
    open.onerror = () => no(open.error);
    open.onsuccess = () => {
      const req = run(open.result.transaction("songs", mode).objectStore("songs"));
      req.onsuccess = () => (ok(req.result), open.result.close());
      req.onerror = () => (no(req.error), open.result.close());
    };
  });

export const allSongs = () => store("readonly", (s) => s.getAll()).catch(() => []);

export async function addSong(file) {
  const song = await file.text().then(JSON.parse).catch(() => null);
  if (song?.kind !== "daily-dose-song" || !song.title || !song.words?.length || song.rate !== RATE) throw new Error("That isn't a song file for this page.");
  await store("readwrite", (s) => s.put(song));
  return song.title;
}

/** Song sound is kept as 8-bit mu-law, half the size of plain samples. */
function soundOf(song) {
  const bin = atob(song.sound), out = new Float32Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    const v = (bin.charCodeAt(i) / 255) * 2 - 1;
    out[i] = (Math.sign(v) * (256 ** Math.abs(v) - 1)) / 255;
  }
  return out;
}

/** Mono samples from a 16-bit WAV, brought down to `RATE` from twice that. */
export function samplesOf(wav) {
  const view = new DataView(wav);
  let at = 12;
  while (view.getUint32(at) !== 0x64617461 /* "data" */) at += 8 + view.getUint32(at + 4, true) + (view.getUint32(at + 4, true) % 2);
  const n = Math.min(view.getUint32(at + 4, true), wav.byteLength - at - 8) >> 2;
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = (view.getInt16(at + 8 + i * 4, true) + view.getInt16(at + 10 + i * 4, true)) / 65536;
  return out;
}

/** The known words of a song, on the clip's clock. */
export function wordsAt(song, offset, seconds) {
  return song.words
    .map(([text, start, end, line]) => ({ text, line, start: start - offset, end: end - offset }))
    .filter((w) => w.end > 0.08 && w.start < seconds - 0.08)
    .map((w) => ({ ...w, start: Math.max(0, w.start), end: Math.min(seconds, w.end) }));
}

/** The first saved song that is clearly playing in the clip, or null. */
export async function matchSong(songs, wav, seconds) {
  const clip = samplesOf(wav);
  for (const song of songs) {
    const found = await findInSong(soundOf(song), clip);
    if (!found.sure) continue;
    const words = wordsAt(song, found.offset, seconds);
    if (words.length) return { ...found, title: song.title, words };
  }
  return null;
}
