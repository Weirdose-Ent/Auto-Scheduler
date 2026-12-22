import { ALL_FORMATS, BlobSource, BufferTarget, CanvasSink, Conversion, Input, Mp4OutputFormat, Output, WavOutputFormat } from "mediabunny";
import { H, W, buildPhrases, loadFonts, renderFrame, steps } from "./captions.js";

const $ = (id) => document.getElementById(id);
const MAX_SECONDS = 180;
let data, clip, resultFile, resultUrl, busyNow = false;

const ready = fetch("styles.json").then((r) => r.json()).then((d) => {
  data = d;
  $("look").append(...d.styles.map((s, i) => new Option(s.name, i)));
});

function busy(text, value) {
  busyNow = Boolean(text);
  $("busy").hidden = !text;
  if (text) $("busyText").textContent = text;
  if (value === undefined) $("bar").removeAttribute("value");
  else $("bar").value = value;
  for (const id of ["make", "look", "fit", "censor", "file"]) $(id).disabled = busyNow;
}
function fail(e) {
  console.error(e);
  busy(null);
  $("error").textContent = e?.message || String(e);
  $("error").hidden = false;
}
const clearError = () => ($("error").hidden = true);
const openInput = (file) => new Input({ source: new BlobSource(file), formats: ALL_FORMATS });

/** Just the sound. Copied as it is when possible, so nothing has to be decoded;
 *  `plain` turns it into simple 16 kHz WAV, which any speech model can read. */
async function soundOf(file, plain) {
  const target = new BufferTarget();
  const format = plain ? new WavOutputFormat() : new Mp4OutputFormat({ fastStart: "in-memory" });
  const audio = plain ? { codec: "pcm-s16", numberOfChannels: 1, sampleRate: 16000 } : {};
  const conv = await Conversion.init({ input: openInput(file), output: new Output({ format, target }), tracks: "primary", video: { discard: true }, audio, showWarnings: false });
  if (!conv.isValid) throw new Error("This phone couldn't read the sound in that video.");
  await conv.execute();
  return new Blob([target.buffer], { type: plain ? "audio/wav" : "audio/mp4" });
}

async function wordsOf(file) {
  let last;
  for (const plain of [false, true]) {
    let sound;
    try {
      sound = await soundOf(file, plain);
    } catch (e) {
      last = e;
      continue;
    }
    const res = await fetch("transcribe", { method: "POST", headers: { "Content-Type": sound.type }, body: sound });
    const body = await res.json().catch(() => null);
    if (!body) throw new Error("Your sign-in may have expired. Reload the page and try again.");
    if (res.ok && body.words.length) return { words: body.words, kb: Math.round(sound.size / 1024), kind: plain ? "wav" : "copied" };
    last = new Error(res.ok ? "No talking was found in that video." : body.message || "The words didn't come back.");
    // Only worth a second go when the sound itself may have been the problem.
    if (!res.ok && res.status !== 502) break;
  }
  throw last;
}

async function open(file) {
  clearError();
  $("edit").hidden = $("done").hidden = true;
  busy("Opening the video…");
  await ready;
  if (!("VideoEncoder" in window)) throw new Error("This phone's browser is too old to make videos. It needs iOS 26 or an up-to-date Chrome.");
  const input = openInput(file);
  const video = await input.getPrimaryVideoTrack();
  const audio = await input.getPrimaryAudioTrack();
  if (!video) throw new Error("There's no video in that file.");
  if (!audio) throw new Error("That video has no sound, so there's nothing to caption.");
  const seconds = await input.computeDuration();
  if (seconds > MAX_SECONDS) throw new Error(`That video is ${Math.round(seconds / 60)} minutes long. This test takes up to 3 minutes.`);
  if (!(await video.canDecode())) throw new Error("This phone can't open that kind of video.");
  const next = { file, seconds, w: video.displayWidth, h: video.displayHeight, codec: video.codec, first: await video.getFirstTimestamp() };

  busy("Listening for the words…");
  const t0 = performance.now();
  Object.assign(next, await wordsOf(file));
  next.listenMs = performance.now() - t0;

  // A still from when the first words are said, to show the captions on.
  const sink = new CanvasSink(video, { width: Math.round(next.w * Math.min(1, 1280 / Math.max(next.w, next.h))), fit: "fill" });
  const still = await sink.getCanvas(Math.max(next.first, Math.min(next.words[0].start + 0.05, seconds - 0.1)));
  next.still = still.canvas;
  clip = next;
  $("fitRow").hidden = clip.h >= clip.w;
  $("pickText").textContent = "Choose a different video";
  $("pickLabel").classList.remove("main");
  busy(null);
  $("edit").hidden = false;
  await preview();
}

const small = Object.assign(document.createElement("canvas"), { width: 36, height: 64 });
const mid = Object.assign(document.createElement("canvas"), { width: 144, height: 256 });

/** Puts one picture on the 9:16 frame. draw(ctx, x, y, w, h) paints the source. */
function place(ctx, draw, w, h, fit) {
  const box = (cw, ch, mode) => {
    const s = (mode === "cover" ? Math.max : Math.min)(cw / w, ch / h);
    return [(cw - w * s) / 2, (ch - h * s) / 2, w * s, h * s];
  };
  if (w > h && fit === "wide") {
    // A tiny copy blown up twice is a soft blur that every phone can do.
    const s = small.getContext("2d"), m = mid.getContext("2d");
    draw(s, ...box(36, 64, "cover"));
    m.drawImage(small, 0, 0, 144, 256);
    ctx.drawImage(mid, 0, 0, W, H);
    ctx.fillStyle = "rgba(0,0,0,.25)";
    ctx.fillRect(0, 0, W, H);
    draw(ctx, ...box(W, H, "contain"));
  } else draw(ctx, ...box(W, H, "cover"));
}

const chosen = () => data.styles[$("look").value || 0];
const plan = (style) => steps(style, buildPhrases(clip.words, style, $("censor").checked ? data.words : null));

async function preview() {
  const style = chosen();
  await loadFonts(style);
  const ctx = $("shot").getContext("2d");
  place(ctx, (c, x, y, w, h) => c.drawImage(clip.still, x, y, w, h), clip.w, clip.h, $("fit").value);
  const all = plan(style);
  const st = all[Math.min(1, all.length - 1)];
  if (st) ctx.drawImage(renderFrame(style, st.words, st.active, st.seq), 0, 0);
}

async function make() {
  clearError();
  const style = chosen(), fit = $("fit").value;
  busy("Making the video. Keep this page open…", 0);
  const lock = await navigator.wakeLock?.request("screen").catch(() => null);
  const t0 = performance.now();
  try {
    await loadFonts(style);
    const all = plan(style);
    const frame = Object.assign(document.createElement("canvas"), { width: W, height: H });
    const ctx = frame.getContext("2d", { alpha: false });
    let at = 0, shown = null, picture = null, frames = 0;
    const target = new BufferTarget();
    const output = new Output({ format: new Mp4OutputFormat({ fastStart: "in-memory" }), target });
    const conv = await Conversion.init({
      input: openInput(clip.file), output, tracks: "primary", showWarnings: false,
      // Keep times from the start of the file, the same clock the words use.
      trim: { start: 0 },
      video: {
        codec: "avc", bitrate: 10_000_000, forceTranscode: true, processedWidth: W, processedHeight: H, allowTransformationMetadata: false,
        process: (sample) => {
          place(ctx, (c, x, y, w, h) => sample.draw(c, x, y, w, h), sample.displayWidth, sample.displayHeight, fit);
          const t = sample.timestamp + sample.duration / 2;
          while (at < all.length && all[at].end <= t) at++;
          const st = all[at];
          if (st && st.start <= t) {
            if (shown !== st) (picture = renderFrame(style, st.words, st.active, st.seq)), (shown = st);
            ctx.drawImage(picture, 0, 0);
          }
          frames++;
          return frame;
        },
      },
    });
    if (!conv.isValid || conv.discardedTracks.length) throw new Error(`This phone can't make that video (${conv.discardedTracks.map((d) => d.reason).join(", ") || "not supported"}).`);
    conv.onProgress = (p) => ($("bar").value = p);
    await conv.execute();
    const secs = (performance.now() - t0) / 1000;
    resultFile = new File([target.buffer], `${clip.file.name.replace(/\.[^.]+$/, "")} - captioned.mp4`, { type: "video/mp4" });
    if (resultUrl) URL.revokeObjectURL(resultUrl);
    $("result").src = resultUrl = URL.createObjectURL(resultFile);
    $("stats").textContent = [
      "For Claude (a screenshot of this helps):",
      `Clip ${clip.seconds.toFixed(1)} s, ${clip.w}×${clip.h}, ${clip.codec}, ${(clip.file.size / 1e6).toFixed(0)} MB`,
      `Words ${(clip.listenMs / 1000).toFixed(1)} s (${clip.words.length} words, ${clip.kb} KB sound, ${clip.kind})`,
      `Video made in ${secs.toFixed(1)} s, ${(clip.seconds / secs).toFixed(1)}× real time, ${frames} frames`,
      `Result ${(resultFile.size / 1e6).toFixed(0)} MB · ${style.name}`,
      navigator.userAgent,
    ].join("\n");
    $("edit").hidden = true;
    $("done").hidden = false;
    busy(null);
  } finally {
    lock?.release().catch(() => {});
  }
}

async function save() {
  if (navigator.canShare?.({ files: [resultFile] })) {
    try {
      await navigator.share({ files: [resultFile] });
    } catch (e) {
      if (e.name !== "AbortError") throw e;
    }
    return;
  }
  Object.assign(document.createElement("a"), { href: resultUrl, download: resultFile.name }).click();
}

$("file").addEventListener("change", (e) => {
  const file = e.target.files[0];
  e.target.value = "";
  if (file) open(file).catch(fail);
});
for (const id of ["look", "fit", "censor"]) $(id).addEventListener("change", () => preview().catch(fail));
$("make").addEventListener("click", () => make().catch(fail));
$("save").addEventListener("click", () => save().catch(fail));
$("again").addEventListener("click", () => { $("done").hidden = true; $("edit").hidden = false; });
