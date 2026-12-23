// Finds where in a known song a clip was filmed, from the sound alone.
//
// The clip's sound is a phone or camera hearing the same recording through a
// speaker, under crowd noise and echo. Each few seconds of the clip is compared
// with the whole song by phase correlation (GCC-PHAT), which looks at timing
// rather than loudness. One stretch can be fooled by a repeated beat, so the
// answer is the place that separate stretches agree on.

export const RATE = 8000;
const CHUNK = 4, HOP = 2; // seconds
const AGREE = 0.12; // seconds two stretches may differ and still agree
const PEAKS = 5; // best places kept from each stretch
const MOST = 16; // stretches looked at, spread over a long clip

let turns = null;
function turnsFor(n) {
  if (turns?.n !== n) {
    const cos = new Float32Array(n / 2), sin = new Float32Array(n / 2);
    for (let i = 0; i < n / 2; i++) (cos[i] = Math.cos((2 * Math.PI * i) / n)), (sin[i] = -Math.sin((2 * Math.PI * i) / n));
    turns = { n, cos, sin };
  }
  return turns;
}

/** In-place radix-2 FFT. Swapping re and im gives the inverse (unscaled). */
function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      let t = re[i]; re[i] = re[j]; re[j] = t;
      t = im[i]; im[i] = im[j]; im[j] = t;
    }
  }
  const { cos, sin } = turnsFor(n);
  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1, step = n / len;
    for (let i = 0; i < n; i += len) {
      for (let k = 0, w = 0; k < half; k++, w += step) {
        const a = i + k, b = a + half;
        const xr = re[b] * cos[w] - im[b] * sin[w], xi = re[b] * sin[w] + im[b] * cos[w];
        re[b] = re[a] - xr; im[b] = im[a] - xi;
        re[a] += xr; im[a] += xi;
      }
    }
  }
}

/**
 * Where `clip` starts in `song` (both mono Float32Array at RATE), in seconds.
 * Returns { offset, agree, strong, of, sure }. `offset` can be below 0 when the
 * clip starts before the song does. Only use it when `sure` is true.
 */
export async function findInSong(song, clip) {
  const chunk = CHUNK * RATE;
  let n = 1;
  while (n < song.length + chunk) n <<= 1;
  const sr = new Float32Array(n), si = new Float32Array(n);
  sr.set(song);
  fft(sr, si);
  const lo = Math.round((150 * n) / RATE), hi = Math.round((3500 * n) / RATE);

  const found = [];
  let of = 0;
  const room = Math.max(0, clip.length - chunk);
  const hop = Math.max(HOP * RATE, Math.ceil(room / (MOST - 1)));
  for (let at = 0; at <= room; at += hop) {
    of++;
    await new Promise((r) => setTimeout(r)); // let the page breathe
    const re = new Float32Array(n), im = new Float32Array(n);
    re.set(clip.subarray(at, at + chunk));
    fft(re, im);
    for (let i = 0; i <= n / 2; i++) {
      let r = 0, m = 0;
      if (i >= lo && i <= hi) {
        r = sr[i] * re[i] + si[i] * im[i];
        m = si[i] * re[i] - sr[i] * im[i];
        const mag = Math.hypot(r, m) + 1e-12;
        r /= mag; m /= mag;
      }
      re[i] = r; im[i] = m;
      if (i && i < n / 2) { re[n - i] = r; im[n - i] = -m; }
    }
    fft(im, re);
    let power = 0;
    for (let i = 0; i < song.length; i++) power += re[i] * re[i];
    const sd = Math.sqrt(power / song.length);
    const gap = 0.05 * RATE;
    for (let p = 0; p < PEAKS; p++) {
      let best = 0;
      for (let i = 1; i < song.length; i++) if (re[i] > re[best]) best = i;
      found.push({ at, offset: (best - at) / RATE, z: re[best] / sd });
      re.fill(-Infinity, Math.max(0, best - gap), best + gap);
    }
  }

  // The offset that most stretches agree on; stronger matches count for more.
  let win = { score: 0, near: [] };
  for (const f of found) {
    const near = new Map();
    for (const g of found) {
      if (Math.abs(g.offset - f.offset) > AGREE) continue;
      if (!near.has(g.at) || near.get(g.at).z < g.z) near.set(g.at, g);
    }
    const score = [...near.values()].reduce((a, g) => a + (g.z - 4) ** 2, 0);
    if (score > win.score) win = { score, near: [...near.values()] };
  }
  const sorted = win.near.map((g) => g.offset).sort((a, b) => a - b);
  const offset = sorted.length ? sorted[sorted.length >> 1] : 0;
  const strong = win.near.filter((g) => g.z > 7).length;
  return { offset, agree: win.near.length, strong, of, sure: strong >= 3 && win.near.length >= 4 };
}
